import { JwtService } from '@nestjs/jwt';
import { createSign, generateKeyPairSync } from 'node:crypto';
import type { Role } from '@sasu/shared';
import { AuthService } from '../src/auth/auth.service';
import { SsoConfigService, type SsoSettings } from '../src/auth/sso.config';
import { SsoService } from '../src/auth/sso.service';
import { SsoTokenVerifierService } from '../src/auth/sso-token-verifier.service';
import { AuditService } from '../src/common/audit/audit.service';
import { SsoAccessService } from '../src/sso-access/sso-access.service';
import { UsersService } from '../src/users/users.service';

/**
 * 粘性禁用（真实调用路径）：
 * UsersService.setStatus（管理端 POST /admin/users/:id/disable 的业务实现）禁用 →
 * SsoService.completeLogin 拒绝且不自动恢复 → SsoAccessService.upsert(ACTIVE)
 * （唯一恢复入口）→ 下次登录成功。三个服务共用一套进程内 MySQL 语义模拟。
 */

const JWT_SECRET = 'test-jwt-secret-that-is-longer-than-32-bytes';
const jwt = new JwtService({ secret: JWT_SECRET });

const SUB = '0193f100-0000-7000-8000-000000000001';
const SETTINGS: SsoSettings = {
  enabled: true,
  issuer: 'https://sso.test/realms/sasu',
  clientId: 'sasu-task-system',
  clientSecret: 'test-client-secret',
  idTokenKey: 'test-id-token-key-that-is-longer-than-32-bytes',
  redirectUri: 'https://tasks.test/api/v1/auth/sso/callback',
  postLogoutRedirectUri: 'https://tasks.test/login',
  adminLocalFallback: false,
  adminBaseUrl: null,
  adminClientId: null,
  adminClientSecret: null,
};
const config = { settings: SETTINGS } as SsoConfigService;
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = keyPair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
const JWKS = { keys: [{ ...publicJwk, kid: 'kid-1', alg: 'RS256', use: 'sig' }] };
const originalFetch = global.fetch;

const ADMIN_OPERATOR = { id: 100n, role: 'ADMIN' as Role };
const META = { ip: '10.1.1.1', requestId: 'req-1' };

type ActiveStatus = 'ACTIVE' | 'DISABLED';

interface UserRow {
  id: bigint;
  username: string;
  name: string;
  role: Role;
  status: ActiveStatus;
  sasuPersonId: string | null;
  tokenVersion: number;
  disabledReason: string | null;
  mustChangePassword: boolean;
  passwordHash: string;
  lastLoginAt: Date | null;
}

interface AccessRow {
  id: bigint;
  personId: string;
  role: 'TEACHER' | 'ADMIN';
  status: ActiveStatus;
  note: string | null;
  createdBy: bigint | null;
  updatedBy: bigint | null;
  createdAt: Date;
  updatedAt: Date;
}

interface SessionRow {
  id: bigint;
  sid: string;
  userId: bigint;
  revokedAt: Date | null;
  expiresAt: Date;
  lastSeenAt: Date;
}

function makeDb() {
  const users: UserRow[] = [];
  const accesses: AccessRow[] = [];
  const sessions: SessionRow[] = [];
  const auditRows: Record<string, unknown>[] = [];
  let nextId = 1n;
  let auditShouldFail = false;

  const copy = <T>(row: T): T => ({ ...row });
  const snapshot = () => ({
    users: users.map(copy),
    accesses: accesses.map(copy),
    sessions: sessions.map(copy),
    auditCount: auditRows.length,
  });

  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ('id' in where) {
          const row = users.find((u) => u.id === where.id);
          return row ? copy(row) : null;
        }
        if ('sasuPersonId' in where) {
          const row = users.find((u) => u.sasuPersonId === where.sasuPersonId);
          return row ? copy(row) : null;
        }
        if ('username' in where) {
          const row = users.find((u) => u.username === where.username);
          return row ? copy(row) : null;
        }
        return null;
      }),
      findMany: jest.fn(
        async ({ where }: { where?: { sasuPersonId?: { in?: string[] } } } = {}) => {
          const list = where?.sasuPersonId?.in;
          return users
            .filter((u) => !list || (u.sasuPersonId !== null && list.includes(u.sasuPersonId)))
            .map(copy);
        },
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row: UserRow = {
          id: nextId++,
          username: String(data.username),
          name: String(data.name),
          role: data.role as Role,
          status: (data.status as ActiveStatus) ?? 'ACTIVE',
          sasuPersonId: (data.sasuPersonId as string | null) ?? null,
          tokenVersion: 0,
          disabledReason: null,
          mustChangePassword: Boolean(data.mustChangePassword),
          passwordHash: String(data.passwordHash),
          lastLoginAt: null,
        };
        users.push(row);
        return copy(row);
      }),
      update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: Record<string, unknown> }) => {
        const row = users.find((u) => u.id === where.id);
        if (!row) throw new Error('user not found');
        if (data.role) row.role = data.role as Role;
        if (data.status) row.status = data.status as ActiveStatus;
        if ('disabledReason' in data) row.disabledReason = data.disabledReason as string | null;
        if ('lastLoginAt' in data) row.lastLoginAt = data.lastLoginAt as Date | null;
        if (data.tokenVersion && typeof data.tokenVersion === 'object') {
          row.tokenVersion += (data.tokenVersion as { increment?: number }).increment ?? 0;
        }
        return copy(row);
      }),
    },
    ssoAccess: {
      findUnique: jest.fn(async ({ where }: { where: { personId: string } }) => {
        const row = accesses.find((a) => a.personId === where.personId);
        return row ? copy(row) : null;
      }),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { personId: string };
          create: Omit<AccessRow, 'id' | 'createdAt' | 'updatedAt'>;
          update: Partial<AccessRow>;
        }) => {
          const found = accesses.find((a) => a.personId === where.personId);
          if (found) {
            Object.assign(found, update, { updatedAt: new Date() });
            return copy(found);
          }
          const row: AccessRow = {
            ...create,
            id: nextId++,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AccessRow;
          accesses.push(row);
          return copy(row);
        },
      ),
      delete: jest.fn(),
      findMany: jest.fn(
        async ({
          where,
          skip = 0,
          take = 100,
        }: { where?: { personId?: { endsWith?: string } }; skip?: number; take?: number } = {}) => {
          let rows = accesses;
          const suffix = where?.personId?.endsWith;
          if (suffix) rows = rows.filter((a) => a.personId.endsWith(suffix));
          return rows.slice(skip, skip + take).map(copy);
        },
      ),
      count: jest.fn(async () => accesses.length),
    },
    ssoSession: {
      upsert: jest.fn(
        async ({
          where,
          create,
        }: {
          where: { sid: string };
          create: { sid: string; userId: bigint; expiresAt: Date };
          update: Record<string, unknown>;
        }) => {
          const found = sessions.find((s) => s.sid === where.sid);
          if (found) {
            found.userId = create.userId;
            found.expiresAt = create.expiresAt;
            found.revokedAt = null;
            found.lastSeenAt = new Date();
            return copy(found);
          }
          const row: SessionRow = {
            id: nextId++,
            sid: create.sid,
            userId: create.userId,
            revokedAt: null,
            expiresAt: create.expiresAt,
            lastSeenAt: new Date(),
          };
          sessions.push(row);
          return copy(row);
        },
      ),
      updateMany: jest.fn(
        async ({ where, data }: { where: { userId: bigint; revokedAt: null }; data: { revokedAt: Date } }) => {
          let count = 0;
          for (const s of sessions) {
            if (s.userId === where.userId && s.revokedAt === null) {
              s.revokedAt = data.revokedAt;
              count++;
            }
          }
          return { count };
        },
      ),
      findUnique: jest.fn(async () => null),
    },
    auditLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (auditShouldFail) throw new Error('audit unavailable');
        auditRows.push(data);
        return data;
      }),
    },
    loginAttempt: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn(
      async (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
        const before = snapshot();
        try {
          return await callback(prisma);
        } catch (error) {
          users.length = 0;
          users.push(...before.users);
          accesses.length = 0;
          accesses.push(...before.accesses);
          sessions.length = 0;
          sessions.push(...before.sessions);
          auditRows.length = before.auditCount;
          throw error;
        }
      },
    ),
  };

  return { prisma, users, accesses, sessions, auditRows, failAudit: () => { auditShouldFail = true; } };
}

function makeSsoService(db: ReturnType<typeof makeDb>): SsoService {
  const verifier = new SsoTokenVerifierService(config);
  const audit = new AuditService(db.prisma as never);
  return new SsoService(db.prisma as never, jwt, config, verifier, audit);
}

const keycloakAdmin = { isConfigured: () => true, deleteSession: jest.fn(async () => 'deleted') };

function makeUsersService(db: ReturnType<typeof makeDb>): UsersService {
  const auth = new AuthService(
    db.prisma as never,
    jwt,
    { getInt: jest.fn(async (_key: string, fallback: number) => fallback) } as never,
    config,
  );
  return new UsersService(db.prisma as never, auth, new AuditService(db.prisma as never), keycloakAdmin as never);
}

/** 完整 OIDC 登录：ID token 无 roles 声明，准入由 sso_access 行决定 */
async function teacherLogin(sso: SsoService): Promise<{ user: { id: string; role: string } }> {
  const start = await sso.beginLogin();
  const url = new URL(start.authorizeUrl);
  const state = url.searchParams.get('state')!;
  const nonce = url.searchParams.get('nonce')!;
  const now = Math.floor(Date.now() / 1000);
  const idTokenHeader = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'kid-1', typ: 'JWT' })).toString(
    'base64url',
  );
  const idTokenPayload = Buffer.from(
    JSON.stringify({
      iss: SETTINGS.issuer,
      aud: SETTINGS.clientId,
      sub: SUB,
      sid: `kc-sid-${now}-${Math.random().toString(36).slice(2, 8)}`,
      nonce,
      active_persona: 'staff',
      name: '测试教师',
      iat: now,
      exp: now + 300,
    }),
  ).toString('base64url');
  const signature = createSign('RSA-SHA256')
    .update(`${idTokenHeader}.${idTokenPayload}`)
    .sign(keyPair.privateKey)
    .toString('base64url');
  global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const target = String(input);
    if (target.endsWith('/protocol/openid-connect/certs')) {
      return new Response(JSON.stringify(JWKS), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (target.endsWith('/protocol/openid-connect/token')) {
      void init;
      return new Response(
        JSON.stringify({ id_token: `${idTokenHeader}.${idTokenPayload}.${signature}` }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`unexpected fetch: ${target}`);
  }) as unknown as typeof fetch;
  return (await sso.completeLogin({
    code: 'code-1',
    state,
    transactionToken: start.transactionToken,
    ip: META.ip,
  })) as { user: { id: string; role: string } };
}

describe('粘性禁用（真实调用路径）', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('管理员禁用 → SSO 403 account_disabled（不自动恢复）→ 名单改回 ACTIVE → 登录成功', async () => {
    const db = makeDb();
    const access = new SsoAccessService(db.prisma as never, new AuditService(db.prisma as never));
    const users = makeUsersService(db);
    const sso = makeSsoService(db);

    // 1) 名单开通 + 首登 JIT（TEACHER）
    await access.upsert(
      ADMIN_OPERATOR,
      { personId: SUB, role: 'TEACHER', status: 'ACTIVE', reason: '开通试点' },
      META,
    );
    const first = await teacherLogin(sso);
    expect(first.user.role).toBe('TEACHER');
    const teacherId = BigInt(first.user.id);
    const tvAfterProvision = db.users[0].tokenVersion;

    // 2) 管理员经用户管理禁用（POST /api/v1/admin/users/:id/disable 的业务实现）
    await users.setStatus(ADMIN_OPERATOR, teacherId, true, '违规操作', META);
    expect(db.users[0]).toMatchObject({ status: 'DISABLED', disabledReason: '违规操作' });

    // 3) SSO 登录被拒：不签发 token/Cookie、DB 仍 DISABLED、sso_sessions 不新增、不写同步审计
    await expect(teacherLogin(sso)).rejects.toMatchObject({
      code: 'account_disabled',
      status: 403,
    });
    expect(db.users[0]).toMatchObject({
      status: 'DISABLED',
      disabledReason: '违规操作',
      tokenVersion: tvAfterProvision + 1,
    });
    expect(db.sessions).toHaveLength(1);
    expect(
      db.auditRows.filter((r) => String(r.action).startsWith('USER_SSO_') && r.action !== 'USER_SSO_ACCESS_CREATE' && r.action !== 'USER_SSO_PROVISION'),
    ).toHaveLength(0);

    // 4) 唯一恢复入口：名单改回 ACTIVE（恢复账号 + tokenVersion+1 + 撤销旧会话）
    await access.upsert(
      ADMIN_OPERATOR,
      { personId: SUB, role: 'TEACHER', status: 'ACTIVE', reason: '恢复访问' },
      META,
    );
    expect(db.users[0]).toMatchObject({
      status: 'ACTIVE',
      disabledReason: null,
      tokenVersion: tvAfterProvision + 2,
    });
    expect(db.sessions.every((s) => s.revokedAt !== null)).toBe(true);

    // 5) 下一次 SSO 登录成功
    const restored = await teacherLogin(sso);
    expect(restored.user.role).toBe('TEACHER');
    expect(db.sessions.filter((s) => s.revokedAt === null)).toHaveLength(1);
  });
});
