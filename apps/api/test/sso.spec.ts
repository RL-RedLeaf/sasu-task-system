import {
  createSign,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hashSync } from 'bcryptjs';
import type { Role } from '@sasu/shared';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import {
  SsoConfigService,
  type SsoSettings,
} from '../src/auth/sso.config';
import { SsoFlowError } from '../src/auth/sso.errors';
import { SsoService } from '../src/auth/sso.service';
import { decryptIdToken, encryptIdToken } from '../src/auth/sso-token-crypto';
import { SsoTokenVerifierService } from '../src/auth/sso-token-verifier.service';
import { AuthGuard, COOKIE_NAME } from '../src/common/guards/auth.guard';

const JWT_SECRET = 'test-jwt-secret-that-is-longer-than-32-bytes';
const ID_TOKEN_KEY = 'test-id-token-key-that-is-longer-than-32-bytes';
const OTHER_ID_TOKEN_KEY = 'other-id-token-key-that-is-longer-than-32-bytes';
const SUB = '0193f100-0000-7000-8000-000000000001';
const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

const SETTINGS: SsoSettings = {
  enabled: true,
  issuer: 'https://sso.test/realms/sasu',
  clientId: 'sasu-task-system',
  clientSecret: 'test-client-secret',
  idTokenKey: ID_TOKEN_KEY,
  redirectUri: 'https://tasks.test/api/v1/auth/sso/callback',
  postLogoutRedirectUri: 'https://tasks.test/login',
  adminLocalFallback: false,
};

const config = { settings: SETTINGS } as SsoConfigService;
const jwt = new JwtService({ secret: JWT_SECRET });
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKeyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = keyPair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
const JWKS = { keys: [{ ...publicJwk, kid: 'kid-1', alg: 'RS256', use: 'sig' }] };
const originalFetch = global.fetch;

interface TestUser {
  id: bigint;
  username: string;
  name: string;
  role: Role;
  status: 'ACTIVE' | 'DISABLED';
  sasuPersonId: string | null;
  tokenVersion: number;
  mustChangePassword: boolean;
  passwordHash: string;
}

function teacherUser(): TestUser {
  return {
    id: 7n,
    username: 't1001',
    name: '测试教师',
    role: 'TEACHER',
    status: 'ACTIVE',
    sasuPersonId: SUB,
    tokenVersion: 2,
    mustChangePassword: false,
    passwordHash: hashSync('TeacherPass1', 4),
  };
}

function signJwt(
  claims: Record<string, unknown>,
  privateKey: KeyObject = keyPair.privateKey,
  kid = 'kid-1',
): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(privateKey)
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function installOidcFetch(tokenResponse: () => unknown): jest.Mock {
  const mock = jest.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/protocol/openid-connect/certs')) return jsonResponse(JWKS);
    if (url.endsWith('/protocol/openid-connect/token')) {
      return jsonResponse(tokenResponse());
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

function mockPrisma(user: TestUser | null) {
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (!user) return null;
        if ('sasuPersonId' in where) return where.sasuPersonId === user.sasuPersonId ? user : null;
        if ('username' in where) return where.username === user.username ? user : null;
        if ('id' in where) return where.id === user.id ? user : null;
        return null;
      }),
      update: jest.fn().mockResolvedValue(user),
    },
    ssoSession: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    loginAttempt: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  return prisma;
}

function makeService(prisma: ReturnType<typeof mockPrisma>): SsoService {
  const verifier = new SsoTokenVerifierService(config);
  return new SsoService(prisma as never, jwt, config, verifier);
}

function idTokenFor(nonce: string, overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    iss: SETTINGS.issuer,
    aud: SETTINGS.clientId,
    sub: SUB,
    sid: 'kc-sid-1',
    nonce,
    active_persona: 'staff',
    iat: now,
    exp: now + 300,
    ...overrides,
  });
}

function logoutToken(overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    iss: SETTINGS.issuer,
    aud: SETTINGS.clientId,
    sub: SUB,
    sid: 'kc-sid-1',
    jti: randomUUID(),
    events: { [BACKCHANNEL_EVENT]: {} },
    iat: now,
    exp: now + 120,
    ...overrides,
  });
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('OIDC 登录', () => {
  it('成功按 sub 映射 TEACHER，创建 sid 会话并签发 30 分钟站点 JWT', async () => {
    const user = teacherUser();
    const prisma = mockPrisma(user);
    const service = makeService(prisma);

    const start = await service.beginLogin();
    const authorizeUrl = new URL(start.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state');
    const nonce = authorizeUrl.searchParams.get('nonce');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('scope')).toContain('sasu-claims');
    expect(state).toBeTruthy();
    expect(nonce).toBeTruthy();

    const idToken = idTokenFor(nonce!);
    const fetchMock = installOidcFetch(() => ({ id_token: idToken }));
    const result = await service.completeLogin({
      code: 'code-1',
      state: state!,
      transactionToken: start.transactionToken,
    });

    expect(result.user.id).toBe(user.id.toString());
    expect(result.user.role).toBe('TEACHER');
    expect(result.expiresInSeconds).toBe(30 * 60);
    const payload = await jwt.verifyAsync<{ sid?: string }>(result.token);
    expect(payload.sid).toBe('kc-sid-1');

    const upsertArgs = (prisma.ssoSession.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertArgs.create.idTokenEncrypted).not.toContain(idToken);
    expect(decryptIdToken(upsertArgs.create.idTokenEncrypted, ID_TOKEN_KEY)).toBe(idToken);
    const tokenRequest = String((fetchMock.mock.calls[0][1] as RequestInit).body);
    expect(tokenRequest).toContain('code_verifier=');
    expect(tokenRequest).not.toContain(JWT_SECRET);
  });

  it('state 不匹配时拒绝，不触发 token 交换', async () => {
    const service = makeService(mockPrisma(teacherUser()));
    const start = await service.beginLogin();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      service.completeLogin({
        code: 'code-1',
        state: 'wrong-state',
        transactionToken: start.transactionToken,
      }),
    ).rejects.toMatchObject({ code: 'invalid_state' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('nonce 不匹配时拒绝 id_token', async () => {
    const service = makeService(mockPrisma(teacherUser()));
    const start = await service.beginLogin();
    const authorizeUrl = new URL(start.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state')!;
    installOidcFetch(() => ({ id_token: idTokenFor('wrong-nonce') }));

    await expect(
      service.completeLogin({
        code: 'code-1',
        state,
        transactionToken: start.transactionToken,
      }),
    ).rejects.toMatchObject({ code: 'invalid_id_token' });
  });

  it('未知 sub 返回 403，不自动建号', async () => {
    const prisma = mockPrisma(null);
    const service = makeService(prisma);
    const start = await service.beginLogin();
    const authorizeUrl = new URL(start.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state')!;
    const nonce = authorizeUrl.searchParams.get('nonce')!;
    installOidcFetch(() => ({ id_token: idTokenFor(nonce) }));

    await expect(
      service.completeLogin({
        code: 'code-1',
        state,
        transactionToken: start.transactionToken,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.ssoSession.upsert).not.toHaveBeenCalled();
  });

  it('非 staff persona 拒绝进入教师端', async () => {
    const prisma = mockPrisma(teacherUser());
    const service = makeService(prisma);
    const start = await service.beginLogin();
    const authorizeUrl = new URL(start.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state')!;
    const nonce = authorizeUrl.searchParams.get('nonce')!;
    installOidcFetch(() => ({
      id_token: idTokenFor(nonce, { active_persona: 'guardian' }),
    }));

    await expect(
      service.completeLogin({
        code: 'code-1',
        state,
        transactionToken: start.transactionToken,
      }),
    ).rejects.toMatchObject({ code: 'persona_required' });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('登录与验签失败日志不含 id_token', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    const service = makeService(mockPrisma(teacherUser()));
    const start = await service.beginLogin();
    const authorizeUrl = new URL(start.authorizeUrl);
    const state = authorizeUrl.searchParams.get('state')!;
    const nonce = authorizeUrl.searchParams.get('nonce')!;
    const idToken = idTokenFor(nonce);
    installOidcFetch(() => ({ id_token: idToken }));

    await service.completeLogin({
      code: 'code-1',
      state,
      transactionToken: start.transactionToken,
    });

    const allLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .flat()
      .map(String)
      .join('\n');
    expect(allLogs).not.toContain(idToken);
  });
});

describe('本地登录会话 TTL', () => {
  function localUser(role: Role): TestUser {
    return {
      ...teacherUser(),
      id: 11n,
      username: role === 'ADMIN' ? 'admin01' : 'student01',
      name: role === 'ADMIN' ? '测试管理员' : '测试学生',
      role,
      sasuPersonId: null,
      passwordHash: hashSync('LocalPass1', 4),
    };
  }

  function mockLocalPrisma(user: TestUser) {
    return {
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          'username' in where && where.username === user.username ? user : null,
        ),
        update: jest.fn().mockResolvedValue(user),
      },
    };
  }

  async function loginCookie(role: Role, sessionDays = 7) {
    const user = localUser(role);
    const prisma = mockLocalPrisma(user);
    const auth = new AuthService(
      prisma as never,
      jwt,
      { getInt: jest.fn().mockResolvedValue(sessionDays) } as never,
      config,
    );
    const controller = new AuthController(auth, {} as never);
    const req = { ip: '127.0.0.1', headers: {} } as never;
    const res = { cookie: jest.fn() } as never;

    const body = await controller.login(
      { username: user.username, password: 'LocalPass1' },
      req,
      res,
    );

    const cookieCall = (res as unknown as { cookie: jest.Mock }).cookie.mock.calls[0];
    return {
      body,
      token: cookieCall[1] as string,
      options: cookieCall[2] as { maxAge: number },
    };
  }

  it('管理员本地 break-glass 会话 Cookie 为 1800 秒，JWT 同步 30 分钟', async () => {
    const result = await loginCookie('ADMIN', 30);

    expect(result.options.maxAge).toBe(1800 * 1000);
    const payload = jwt.decode<{ iat: number; exp: number }>(result.token);
    expect(payload.exp - payload.iat).toBe(1800);
  });

  it('学生本地登录仍按 SESSION_DAYS，不受管理员 TTL 影响', async () => {
    const result = await loginCookie('STUDENT', 7);

    expect(result.options.maxAge).toBe(7 * 24 * 3600 * 1000);
    const payload = jwt.decode<{ iat: number; exp: number }>(result.token);
    expect(payload.exp - payload.iat).toBe(7 * 24 * 3600);
  });
});

describe('后端通道登出', () => {
  function backchannelPrisma(user: { id: bigint } | null = null) {
    const seenJtis = new Set<string>();
    const create = jest.fn(async ({ data }: { data: { jti: string } }) => {
      if (seenJtis.has(data.jti)) {
        const error = Object.assign(new Error('duplicate'), { code: 'P2002' });
        throw error;
      }
      seenJtis.add(data.jti);
      return data;
    });
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const findUnique = jest.fn().mockResolvedValue(user);
    const prisma = {
      $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          ssoLogoutJti: { create },
          ssoSession: { updateMany },
          user: { findUnique },
        }),
      ),
    };
    return { prisma, create, updateMany, findUnique };
  }

  it('正确 logout_token 按 sid 精确撤销，同 jti 重复请求幂等', async () => {
    const { prisma, updateMany } = backchannelPrisma();
    const service = makeService(prisma as never);
    installOidcFetch(() => ({}));
    const token = logoutToken();

    await service.backchannelLogout(token);
    await expect(service.backchannelLogout(token)).resolves.toBeUndefined();
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ sid: 'kc-sid-1' }),
        data: expect.objectContaining({ revokedAt: expect.any(Date) }),
      }),
    );
  });

  it('无 sid 时按 sub 撤销该用户全部 SSO 会话', async () => {
    const { prisma, updateMany, findUnique } = backchannelPrisma({ id: 7n });
    const service = makeService(prisma as never);
    installOidcFetch(() => ({}));

    await service.backchannelLogout(logoutToken({ sid: undefined }));
    expect(findUnique).toHaveBeenCalledWith({ where: { sasuPersonId: SUB } });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 7n }),
      }),
    );
  });

  it('签名错误时返回 400', async () => {
    const { prisma } = backchannelPrisma();
    const service = makeService(prisma as never);
    installOidcFetch(() => ({}));
    const token = signJwt(
      {
        iss: SETTINGS.issuer,
        aud: SETTINGS.clientId,
        sub: SUB,
        sid: 'kc-sid-1',
        jti: randomUUID(),
        events: { [BACKCHANNEL_EVENT]: {} },
        exp: Math.floor(Date.now() / 1000) + 120,
      },
      otherKeyPair.privateKey,
    );
    await expect(service.backchannelLogout(token)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    ['aud 不匹配', { aud: 'another-client' }],
    ['iss 不匹配', { iss: 'https://other-issuer.test/realms/sasu' }],
    ['缺 events', { events: undefined }],
    ['缺 iat', { iat: undefined }],
    ['带 nonce', { nonce: 'not-allowed' }],
    ['sid/sub 都缺失', { sid: undefined, sub: undefined }],
  ])('%s 时返回 400', async (_name, overrides) => {
    const { prisma } = backchannelPrisma();
    const service = makeService(prisma as never);
    installOidcFetch(() => ({}));
    await expect(
      service.backchannelLogout(logoutToken(overrides)),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('拒绝日志只记录固定原因，不含 logout_token', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { prisma } = backchannelPrisma();
    const service = makeService(prisma as never);
    const invalid = 'not-a-jwt';

    await expect(service.backchannelLogout(invalid)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(warnSpy.mock.calls.flat().map(String).join(' ')).not.toContain(invalid);
  });
});

describe('站点主动登出', () => {
  it('登出响应禁止缓存，end_session URL 只随响应返回', async () => {
    const endSessionUrl =
      'https://sso.test/realms/sasu/protocol/openid-connect/logout?id_token_hint=%3Credacted%3E';
    const sso = { logout: jest.fn().mockResolvedValue({ endSessionUrl }) };
    const controller = new AuthController({} as never, sso as never);
    const res = {
      setHeader: jest.fn(),
      clearCookie: jest.fn(),
    };

    await expect(
      controller.logout(
        {
          id: 7n,
          role: 'TEACHER',
          name: '测试教师',
          mustChangePassword: false,
          sid: 'kc-sid-1',
        },
        res as never,
      ),
    ).resolves.toEqual({ endSessionUrl });
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.clearCookie).toHaveBeenCalled();
  });

  it('按 sid 撤销当前 SSO 会话，并返回 Keycloak end_session URL', async () => {
    const idToken = idTokenFor('nonce-for-logout');
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: 7n,
      idTokenEncrypted: encryptIdToken(idToken, ID_TOKEN_KEY),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
    };
    const prisma = {
      ssoSession: {
        findUnique: jest.fn().mockResolvedValue(session),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = makeService(prisma as never);

    const result = await service.logout(7n, 'kc-sid-1');
    expect(prisma.ssoSession.updateMany).toHaveBeenCalledWith({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });

    const logoutUrl = new URL(result.endSessionUrl!);
    expect(logoutUrl.searchParams.get('id_token_hint')).toBe(idToken);
    expect(logoutUrl.searchParams.get('post_logout_redirect_uri')).toBe(
      SETTINGS.postLogoutRedirectUri,
    );
  });

  it('ID token key 轮换后解密失败仍撤销本地会话并降级登出', async () => {
    const idToken = idTokenFor('nonce-before-key-rotation');
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: 7n,
      idTokenEncrypted: encryptIdToken(idToken, OTHER_ID_TOKEN_KEY),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
    };
    const prisma = {
      ssoSession: {
        findUnique: jest.fn().mockResolvedValue(session),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = makeService(prisma as never);

    const result = await service.logout(7n, 'kc-sid-1');
    expect(prisma.ssoSession.updateMany).toHaveBeenCalledWith({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    const logoutUrl = new URL(result.endSessionUrl!);
    expect(logoutUrl.searchParams.has('id_token_hint')).toBe(false);
    expect(logoutUrl.searchParams.get('client_id')).toBe(SETTINGS.clientId);
    expect(logoutUrl.searchParams.get('post_logout_redirect_uri')).toBe(
      SETTINGS.postLogoutRedirectUri,
    );
  });

  it('sid 不属于当前用户时不撤销他人会话', async () => {
    const prisma = {
      ssoSession: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1n,
          sid: 'kc-sid-1',
          userId: 8n,
          idTokenEncrypted: null,
        }),
        updateMany: jest.fn(),
      },
    };
    const service = makeService(prisma as never);

    await expect(service.logout(7n, 'kc-sid-1')).resolves.toEqual({
      endSessionUrl: null,
    });
    expect(prisma.ssoSession.updateMany).not.toHaveBeenCalled();
  });
});

describe('ID token 加密', () => {
  it('独立 key 可完成 AES-256-GCM 加解密往返', () => {
    const token = idTokenFor('nonce-for-crypto');
    const encrypted = encryptIdToken(token, ID_TOKEN_KEY);
    expect(encrypted.startsWith('v1.')).toBe(true);
    expect(encrypted).not.toContain(token);
    expect(decryptIdToken(encrypted, ID_TOKEN_KEY)).toBe(token);
  });

  it('错误 key 无法解密', () => {
    const encrypted = encryptIdToken('id-token-value', ID_TOKEN_KEY);
    expect(() => decryptIdToken(encrypted, OTHER_ID_TOKEN_KEY)).toThrow();
  });
});

describe('本地密码与 sid 守卫', () => {
  function authService(prisma: ReturnType<typeof mockPrisma>) {
    const dbConfig = {
      getInt: jest.fn(async (_key: string, fallback: number) => fallback),
    };
    return new AuthService(prisma as never, jwt, dbConfig as never, config);
  }

  it('已绑定 SSO 的教师拒绝本地密码登录', async () => {
    const prisma = mockPrisma(teacherUser());
    const service = authService(prisma);
    await expect(service.login('t1001', 'TeacherPass1', '10.0.0.1')).rejects.toThrow(
      '统一身份认证',
    );
  });

  it('未绑定 SSO 的学生仍可本地登录', async () => {
    const student: TestUser = {
      id: 9n,
      username: 's2001',
      name: '测试学生',
      role: 'STUDENT',
      status: 'ACTIVE',
      sasuPersonId: null,
      tokenVersion: 0,
      mustChangePassword: false,
      passwordHash: hashSync('StudentPass1', 4),
    };
    const prisma = mockPrisma(student);
    const service = authService(prisma);

    const result = await service.login('s2001', 'StudentPass1', '10.0.0.2');
    expect(result.user.role).toBe('STUDENT');
    expect(result.token).toBeTruthy();
  });

  it('已绑定 SSO 的 ADMIN 仅在 fallback 开启时允许本地密码登录', async () => {
    const admin: TestUser = {
      ...teacherUser(),
      username: 'admin1',
      role: 'ADMIN',
      passwordHash: hashSync('AdminPass1', 4),
    };
    const prisma = mockPrisma(admin);
    const dbConfig = {
      getInt: jest.fn(async (_key: string, fallback: number) => fallback),
    };
    const fallbackConfig = {
      settings: { ...SETTINGS, adminLocalFallback: true },
    } as SsoConfigService;
    const service = new AuthService(
      prisma as never,
      jwt,
      dbConfig as never,
      fallbackConfig,
    );

    const result = await service.login('admin1', 'AdminPass1', '10.0.0.3');
    expect(result.user.role).toBe('ADMIN');
  });

  it('sid 对应的 SSO 会话被撤销后，下一次请求由 AuthGuard 返回 401', async () => {
    const user = teacherUser();
    const token = await jwt.signAsync(
      { sub: user.id.toString(), role: user.role, tv: user.tokenVersion, sid: 'kc-sid-1' },
      { expiresIn: 300 },
    );
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: user.id,
      revokedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      ssoSession: {
        findUnique: jest.fn().mockResolvedValue(session),
        update: jest.fn().mockResolvedValue(session),
      },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };
    const guard = new AuthGuard(jwt, prisma as never, reflector as never, config);
    const req = {
      headers: { cookie: `${COOKIE_NAME}=${encodeURIComponent(token)}` },
      originalUrl: '/api/v1/tasks',
      url: '/api/v1/tasks',
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    prisma.ssoSession.findUnique.mockResolvedValue({ ...session, revokedAt: new Date() });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('lastSeenAt 每 5 分钟最多写一次', async () => {
    const user = teacherUser();
    const token = await jwt.signAsync(
      { sub: user.id.toString(), role: user.role, tv: user.tokenVersion, sid: 'kc-sid-1' },
      { expiresIn: 300 },
    );
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: user.id,
      revokedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      ssoSession: {
        findUnique: jest.fn().mockResolvedValue(session),
        update: jest.fn().mockResolvedValue(session),
      },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };
    const guard = new AuthGuard(jwt, prisma as never, reflector as never, config);
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { cookie: `${COOKIE_NAME}=${encodeURIComponent(token)}` },
          originalUrl: '/api/v1/tasks',
          url: '/api/v1/tasks',
        }),
      }),
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(prisma.ssoSession.update).not.toHaveBeenCalled();

    session.lastSeenAt = new Date(Date.now() - 6 * 60_000);
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(prisma.ssoSession.update).toHaveBeenCalledTimes(1);
  });
});
