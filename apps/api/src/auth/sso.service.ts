import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { genSaltSync, hashSync } from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import type { Role as RoleType } from '@sasu/shared';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { SYSTEM_ACTOR_USERNAME } from '../common/system-actor';
import {
  oidcEndpoint,
  SSO_SESSION_TTL_SECONDS,
  SSO_TX_AUDIENCE,
  SSO_TX_TTL_SECONDS,
  SsoConfigService,
} from './sso.config';
import { SsoFlowError, type SsoAccessErrorCode } from './sso.errors';
import { decryptIdToken, encryptIdToken } from './sso-token-crypto';
import {
  SsoTokenVerifierService,
  type IdTokenClaims,
} from './sso-token-verifier.service';

const LOGOUT_JTI_TTL_MS = 7 * 24 * 3600 * 1000;
const CLIENT_ROLE_ADMIN = 'task-system-admin';
const CLIENT_ROLE_TEACHER = 'task-system-teacher';

interface SsoTransaction {
  purpose?: unknown;
  state?: unknown;
  nonce?: unknown;
  codeVerifier?: unknown;
}

interface TokenResponse {
  id_token?: unknown;
}

export interface SsoStarted {
  authorizeUrl: string;
  transactionToken: string;
  secure: boolean;
}

export interface SsoLoginResult {
  token: string;
  expiresInSeconds: number;
  sid: string;
  user: {
    id: string;
    username: string;
    name: string;
    role: RoleType;
    mustChangePassword: boolean;
  };
}

@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: SsoConfigService,
    private readonly verifier: SsoTokenVerifierService,
    private readonly audit: AuditService,
  ) {}

  private systemActorIdCache: bigint | null = null;

  get isEnabled(): boolean {
    return this.config.settings.enabled;
  }

  async beginLogin(): Promise<SsoStarted> {
    this.assertEnabled();
    const issuer = this.requireSetting(this.config.settings.issuer);
    const clientId = this.requireSetting(this.config.settings.clientId);
    const redirectUri = this.requireSetting(this.config.settings.redirectUri);
    const secure = redirectUri.startsWith('https://');

    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');

    const url = new URL(oidcEndpoint(issuer, 'auth'));
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'openid sasu-claims');
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    const transactionToken = await this.jwt.signAsync(
      { purpose: 'sso_tx', state, nonce, codeVerifier },
      { audience: SSO_TX_AUDIENCE, expiresIn: SSO_TX_TTL_SECONDS },
    );
    return { authorizeUrl: url.toString(), transactionToken, secure };
  }

  async completeLogin(input: {
    code?: string;
    state?: string;
    transactionToken?: string;
    ip?: string;
  }): Promise<SsoLoginResult> {
    this.assertEnabled();

    const transaction = await this.verifyTransaction(input.transactionToken);
    if (
      transaction.purpose !== 'sso_tx' ||
      typeof transaction.state !== 'string' ||
      !input.state ||
      transaction.state !== input.state ||
      typeof transaction.nonce !== 'string' ||
      typeof transaction.codeVerifier !== 'string'
    ) {
      throw new SsoFlowError('invalid_state');
    }
    if (!input.code) throw new SsoFlowError('missing_code');

    const tokenResponse = await this.exchangeCode(input.code, transaction.codeVerifier);
    const idToken = tokenResponse.id_token;
    if (typeof idToken !== 'string' || !idToken) {
      throw new SsoFlowError('token_exchange_failed');
    }

    const claims = await this.verifier.verifyIdToken(idToken, transaction.nonce);
    if (claims.active_persona !== 'staff') {
      throw new SsoFlowError('persona_required');
    }
    const desiredRole = this.roleFromClaims(claims);
    if (!desiredRole) {
      throw new SsoAccessError(
        'not_provisioned',
        403,
        '未开通任务平台',
      );
    }
    let user = await this.resolveStaffUser(claims, desiredRole, input.ip);

    const now = new Date();
    const finalUser = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!finalUser || finalUser.status !== 'ACTIVE') {
      throw new SsoAccessError('account_disabled', 403, '账号已被禁用，请联系管理员');
    }
    user = finalUser;
    const expiresAt = new Date(now.getTime() + SSO_SESSION_TTL_SECONDS * 1000);
    const idTokenKey = this.requireSetting(this.config.settings.idTokenKey);
    const idTokenEncrypted = encryptIdToken(
      idToken,
      idTokenKey,
    );

    await this.prisma.ssoSession.upsert({
      where: { sid: claims.sid },
      create: {
        sid: claims.sid,
        userId: user.id,
        idTokenEncrypted,
        expiresAt,
        lastSeenAt: now,
      },
      update: {
        userId: user.id,
        idTokenEncrypted,
        expiresAt,
        revokedAt: null,
        lastSeenAt: now,
      },
    });
    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: now },
    });

    const token = await this.jwt.signAsync(
      {
        sub: user.id.toString(),
        role: user.role,
        tv: user.tokenVersion,
        sid: claims.sid,
      },
      { expiresIn: SSO_SESSION_TTL_SECONDS },
    );

    return {
      token,
      expiresInSeconds: SSO_SESSION_TTL_SECONDS,
      sid: claims.sid,
      user: {
        id: user.id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        mustChangePassword: false,
      },
    };
  }

  /** 只从本 client 的 client roles 判定准入；admin 优先于 teacher。 */
  private roleFromClaims(claims: IdTokenClaims): 'TEACHER' | 'ADMIN' | null {
    const clientId = this.requireSetting(this.config.settings.clientId);
    const roles = new Set<string>();

    if (Array.isArray(claims.roles)) {
      for (const value of claims.roles) {
        if (typeof value === 'string') roles.add(value);
      }
    }
    const resourceAccess = claims.resource_access;
    if (isRecord(resourceAccess)) {
      const client = resourceAccess[clientId];
      if (isRecord(client) && Array.isArray(client.roles)) {
        for (const value of client.roles) {
          if (typeof value === 'string') roles.add(value);
        }
      }
    }

    if (roles.has(CLIENT_ROLE_ADMIN)) return 'ADMIN';
    if (roles.has(CLIENT_ROLE_TEACHER)) return 'TEACHER';
    return null;
  }

  /**
   * 首次 SSO 登录自动建号（JIT）；并发冲突时按唯一约束重查复用。
   * 已存在 STUDENT 账号即使 sub 命中也不提升为教师/管理员。
   */
  private async resolveStaffUser(
    claims: IdTokenClaims,
    desiredRole: 'TEACHER' | 'ADMIN',
    ip?: string,
  ) {
    let user = await this.prisma.user.findUnique({
      where: { sasuPersonId: claims.sub },
    });

    if (!user) {
      try {
        user = await this.prisma.$transaction(async (tx) => {
          const created = await tx.user.create({
            data: {
              sasuPersonId: claims.sub,
              username: claims.sub,
              name: displayName(claims),
              role: desiredRole,
              status: 'ACTIVE',
              mustChangePassword: false,
              // 教师/管理员不走本地密码；写入随机不可用哈希，禁止空密码。
              passwordHash: hashSync(randomBytes(32).toString('base64url'), genSaltSync(10)),
            },
          });
          await this.audit.logTx(tx, {
            actorId: await this.systemActorId(),
            actorRole: 'ADMIN',
            action: 'USER_SSO_PROVISION',
            targetType: 'USER',
            targetId: created.id,
            reason: '首次统一认证登录自动建号（JIT）',
            after: {
              sasuPersonId: claims.sub,
              username: claims.sub,
              role: desiredRole,
              source: 'keycloak-jit',
            },
            ip,
          });
          return created;
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // 并发首登：另一个请求已建号，重查复用，不返回 500、不建第二条。
        user = await this.prisma.user.findUnique({
          where: { sasuPersonId: claims.sub },
        });
        if (!user) throw new SsoAccessError('not_provisioned', 403, '未开通任务平台');
      }
    }

    if (user.status !== 'ACTIVE') {
      throw new SsoAccessError('account_disabled', 403, '账号已被禁用，请联系管理员');
    }
    if (user.role === 'STUDENT') {
      throw new SsoAccessError('not_provisioned', 403, '未开通任务平台');
    }

    if (user.role !== desiredRole) {
      const beforeRole = user.role;
      const userId = user.id;
      user = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.user.update({
          where: { id: userId },
          data: { role: desiredRole, tokenVersion: { increment: 1 } },
        });
        await this.audit.logTx(tx, {
          actorId: await this.systemActorId(),
          actorRole: 'ADMIN',
          action: 'USER_SSO_ROLE_SYNC',
          targetType: 'USER',
          targetId: userId,
          reason: '统一认证 client role 变化，按 Keycloak 同步本地角色',
          before: { role: beforeRole },
          after: { role: desiredRole, source: 'keycloak' },
          ip,
        });
        return updated;
      });
      // 事务后按最终状态重新读取，签发时使用数据库中的最终 tokenVersion。
      const reread = await this.prisma.user.findUnique({
        where: { id: userId },
      });
      if (!reread) throw new SsoAccessError('account_disabled', 403, '账号已被禁用，请联系管理员');
      user = reread;
    } else {
      const reread = await this.prisma.user.findUnique({
        where: { id: user.id },
      });
      if (!reread) throw new SsoAccessError('account_disabled', 403, '账号已被禁用，请联系管理员');
      user = reread;
    }
    return user;
  }

  /** 保留的系统审计账号：DISABLED，不能登录；仅用于 JIT/角色同步审计的 actorId。 */
  private async systemActorId(): Promise<bigint> {
    if (this.systemActorIdCache) return this.systemActorIdCache;
    const existing = await this.prisma.user.findUnique({
      where: { username: SYSTEM_ACTOR_USERNAME },
    });
    if (existing) {
      this.systemActorIdCache = existing.id;
      return existing.id;
    }
    try {
      const created = await this.prisma.user.create({
        data: {
          username: SYSTEM_ACTOR_USERNAME,
          name: '系统',
          role: 'ADMIN',
          status: 'DISABLED',
          mustChangePassword: false,
          passwordHash: hashSync(randomBytes(32).toString('base64url'), genSaltSync(10)),
        },
      });
      this.systemActorIdCache = created.id;
      return created.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const again = await this.prisma.user.findUnique({
        where: { username: SYSTEM_ACTOR_USERNAME },
      });
      if (!again) throw error;
      this.systemActorIdCache = again.id;
      return again.id;
    }
  }

  async backchannelLogout(logoutToken: string): Promise<void> {
    this.assertEnabled();
    let claims;
    try {
      claims = await this.verifier.verifyLogoutToken(logoutToken);
    } catch (error) {
      const reason = error instanceof SsoFlowError ? error.code : 'invalid_logout_token';
      this.logger.warn(`backchannel logout rejected: ${reason}`);
      throw new BadRequestException('logout_token 无效');
    }

    const now = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.ssoLogoutJti.create({
          data: {
            jti: claims.jti,
            expiresAt: new Date(now.getTime() + LOGOUT_JTI_TTL_MS),
          },
        });

        if (claims.sid) {
          await tx.ssoSession.updateMany({
            where: { sid: claims.sid, revokedAt: null },
            data: { revokedAt: now },
          });
          return;
        }

        const user = await tx.user.findUnique({
          where: { sasuPersonId: claims.sub },
        });
        if (user) {
          await tx.ssoSession.updateMany({
            where: { userId: user.id, revokedAt: null },
            data: { revokedAt: now },
          });
        }
      });
    } catch (error) {
      // 同 jti 重试直接 200；首次事务已完整提交。
      if ((error as { code?: unknown }).code === 'P2002') return;
      throw error;
    }
  }

  async logout(
    userId: bigint,
    sid: string,
  ): Promise<{ endSessionUrl: string | null }> {
    const session = await this.prisma.ssoSession.findUnique({ where: { sid } });
    if (!session || session.userId !== userId) {
      return { endSessionUrl: null };
    }

    await this.prisma.ssoSession.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    let idToken: string | null = null;
    const idTokenKey = this.config.settings.idTokenKey;
    if (session.idTokenEncrypted && idTokenKey) {
      try {
        idToken = decryptIdToken(
          session.idTokenEncrypted,
          idTokenKey,
        );
      } catch {
        // 无法解密时仍完成本地撤销；end_session 退化为 client_id + 回跳地址。
        idToken = null;
      }
    }
    return { endSessionUrl: this.buildEndSessionUrl(idToken) };
  }

  private async exchangeCode(code: string, codeVerifier: string): Promise<TokenResponse> {
    const issuer = this.requireSetting(this.config.settings.issuer);
    const clientId = this.requireSetting(this.config.settings.clientId);
    const clientSecret = this.requireSetting(this.config.settings.clientSecret);
    const redirectUri = this.requireSetting(this.config.settings.redirectUri);

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: codeVerifier,
    });

    let response: Response;
    try {
      response = await fetch(oidcEndpoint(issuer, 'token'), {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new SsoFlowError('token_exchange_failed');
    }
    if (!response.ok) throw new SsoFlowError('token_exchange_failed');

    try {
      return (await response.json()) as TokenResponse;
    } catch {
      throw new SsoFlowError('token_exchange_failed');
    }
  }

  private async verifyTransaction(token: string | undefined): Promise<SsoTransaction> {
    if (!token) throw new SsoFlowError('invalid_state');
    try {
      return await this.jwt.verifyAsync<SsoTransaction>(token, {
        audience: SSO_TX_AUDIENCE,
        algorithms: ['HS256'],
      });
    } catch {
      throw new SsoFlowError('invalid_state');
    }
  }

  private buildEndSessionUrl(idToken: string | null): string | null {
    const { issuer, clientId, postLogoutRedirectUri } = this.config.settings;
    if (!issuer || !postLogoutRedirectUri) return null;

    const url = new URL(oidcEndpoint(issuer, 'logout'));
    if (idToken) url.searchParams.set('id_token_hint', idToken);
    if (clientId) url.searchParams.set('client_id', clientId);
    url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
    return url.toString();
  }

  private assertEnabled(): void {
    if (!this.config.settings.enabled) {
      throw new NotFoundException('统一认证未启用');
    }
  }

  private requireSetting(value: string | null): string {
    if (!value) throw new NotFoundException('统一认证未配置');
    return value;
  }
}

export class SsoAccessError extends Error {
  constructor(
    public readonly code: SsoAccessErrorCode,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SsoAccessError';
  }
}

function displayName(claims: IdTokenClaims): string {
  const raw = typeof claims.name === 'string' ? claims.name.trim() : '';
  if (raw) return raw.slice(0, 32);
  return claims.sub.slice(0, 8);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}
