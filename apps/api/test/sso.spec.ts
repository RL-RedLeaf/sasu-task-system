import {
  createSign,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import {
  BadRequestException,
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
import { SsoAccessError, SsoService } from '../src/auth/sso.service';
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
  adminBaseUrl: null,
  adminClientId: null,
  adminClientSecret: null,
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

interface TestAccess {
  personId: string;
  role: 'TEACHER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
}

/** 站点本地授权名单默认值：测试教师开通 TEACHER。 */
function teacherAccess(): TestAccess {
  return { personId: SUB, role: 'TEACHER', status: 'ACTIVE' };
}

const SYSTEM_ACTOR: TestUser = {
  id: 1n,
  username: '__system__',
  name: '系统',
  role: 'ADMIN',
  status: 'DISABLED',
  sasuPersonId: null,
  tokenVersion: 0,
  mustChangePassword: false,
  passwordHash: hashSync('unusable-system-password', 4),
};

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

function mockPrisma(user: TestUser | null, access: TestAccess | null = teacherAccess()) {
  const prisma = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ('username' in where && where.username === SYSTEM_ACTOR.username) {
          return SYSTEM_ACTOR;
        }
        if (!user) return null;
        if ('sasuPersonId' in where) return where.sasuPersonId === user.sasuPersonId ? user : null;
        if ('username' in where) return where.username === user.username ? user : null;
        if ('id' in where) return where.id === user.id ? user : null;
        return null;
      }),
      create: jest.fn(),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...(user as TestUser),
        ...(data.role ? { role: data.role } : {}),
        ...(data.status ? { status: data.status } : {}),
        tokenVersion:
          (user?.tokenVersion ?? 0) +
          ((data.tokenVersion as { increment?: number } | undefined)?.increment ?? 0),
      })),
    },
    ssoAccess: {
      findUnique: jest.fn(async ({ where }: { where: { personId?: string } }) =>
        access && (!where.personId || where.personId === access.personId) ? access : null,
      ),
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

function makeService(
  prisma: ReturnType<typeof mockPrisma>,
  audit: { log: jest.Mock; logTx: jest.Mock } = {
    log: jest.fn(),
    logTx: jest.fn(),
  },
): SsoService {
  const verifier = new SsoTokenVerifierService(config);
  return new SsoService(prisma as never, jwt, config, verifier, audit as never);
}

function idTokenFor(nonce: string, overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  // 站点授权已改为本地 sso_access；ID token 不再需要任何 roles 声明。
  return signJwt({
    iss: SETTINGS.issuer,
    aud: SETTINGS.clientId,
    sub: SUB,
    sid: 'kc-sid-1',
    nonce,
    active_persona: 'staff',
    name: '测试教师',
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

  it('站点 sso_access 无记录时返回 403，不建号', async () => {
    const prisma = mockPrisma(null, null);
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
    ).rejects.toMatchObject({ code: 'not_provisioned', status: 403 });
    expect(prisma.ssoSession.upsert).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('sso_access 状态为 DISABLED 时返回 403', async () => {
    const prisma = mockPrisma(teacherUser(), { ...teacherAccess(), status: 'DISABLED' });
    const service = makeService(prisma);
    const start = await service.beginLogin();
    const url = new URL(start.authorizeUrl);
    installOidcFetch(() => ({ id_token: idTokenFor(url.searchParams.get('nonce')!) }));

    await expect(
      service.completeLogin({
        code: 'code-1',
        state: url.searchParams.get('state')!,
        transactionToken: start.transactionToken,
      }),
    ).rejects.toMatchObject({ code: 'not_provisioned', status: 403 });
    expect(prisma.user.update).not.toHaveBeenCalled();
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

function jitPrisma(accessRole: 'TEACHER' | 'ADMIN' = 'TEACHER') {
  let row: TestUser | null = null;
  let successfulCreates = 0;
  const access: TestAccess = { personId: SUB, role: accessRole, status: 'ACTIVE' };
  const prisma: {
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
    [key: string]: Record<string, unknown> | unknown;
  } = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if ('username' in where && where.username === SYSTEM_ACTOR.username) {
          return SYSTEM_ACTOR;
        }
        if (!row) return null;
        if ('sasuPersonId' in where) return where.sasuPersonId === row.sasuPersonId ? row : null;
        if ('username' in where) return where.username === row.username ? row : null;
        if ('id' in where) return where.id === row.id ? row : null;
        return null;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (row) {
          throw Object.assign(new Error('duplicate'), { code: 'P2002' });
        }
        successfulCreates += 1;
        row = {
          id: 42n,
          username: String(data.username),
          name: String(data.name),
          role: data.role as Role,
          status: data.status as 'ACTIVE' | 'DISABLED',
          sasuPersonId: (data.sasuPersonId as string | null) ?? null,
          tokenVersion: 0,
          mustChangePassword: Boolean(data.mustChangePassword),
          passwordHash: String(data.passwordHash),
        };
        return row;
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (!row) throw new Error('no row');
        row = {
          ...row,
          ...(data.role ? { role: data.role as Role } : {}),
          ...(data.status ? { status: data.status as 'ACTIVE' | 'DISABLED' } : {}),
          tokenVersion:
            row.tokenVersion +
            ((data.tokenVersion as { increment?: number } | undefined)?.increment ?? 0),
        };
        return row;
      }),
    },
    ssoAccess: {
      findUnique: jest.fn(async ({ where }: { where: { personId?: string } }) =>
        access && (!where.personId || where.personId === access.personId) ? access : null,
      ),
    },
    ssoSession: {
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma)),
    loginAttempt: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
  };
  return {
    prisma: prisma as typeof prisma & {
      user: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock };
      ssoAccess: { findUnique: jest.Mock };
      ssoSession: { upsert: jest.Mock; updateMany: jest.Mock };
      auditLog: { create: jest.Mock };
    },
    row: () => row,
    /** 模拟站点数据库中的行被外部（如管理员禁用）直接修改 */
    setRow: (next: TestUser | null) => {
      row = next;
    },
    successfulCreates: () => successfulCreates,
  };
}

describe('JIT 首次登录与角色准入（按 sso_access 名单）', () => {
  async function completeWithAccess(
    service: SsoService,
    role: 'TEACHER' | 'ADMIN',
    overrides: Record<string, unknown> = {},
  ) {
    const start = await service.beginLogin();
    const url = new URL(start.authorizeUrl);
    const state = url.searchParams.get('state')!;
    const nonce = url.searchParams.get('nonce')!;
    installOidcFetch(() => ({
      id_token: idTokenFor(nonce, overrides),
    }));
    return service.completeLogin({
      code: 'code-1',
      state,
      transactionToken: start.transactionToken,
      ip: '10.20.30.40',
    });
  }

  it('首次 SSO 登录按 sub 建 TEACHER，username=person_id，写 JIT 审计', async () => {
    const jit = jitPrisma('TEACHER');
    const audit = { log: jest.fn(), logTx: jest.fn() };
    const service = makeService(jit.prisma as never, audit);

    const result = await completeWithAccess(service, 'TEACHER');

    const created = jit.row()!;
    expect(created).toMatchObject({
      username: SUB,
      name: '测试教师',
      role: 'TEACHER',
      status: 'ACTIVE',
      sasuPersonId: SUB,
      mustChangePassword: false,
    });
    expect(created.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(result.user.role).toBe('TEACHER');
    expect(result.expiresInSeconds).toBe(1800);
    expect(audit.logTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        actorId: SYSTEM_ACTOR.id,
        actorRole: 'ADMIN',
        action: 'USER_SSO_PROVISION',
        targetType: 'USER',
        targetId: created.id,
        ip: '10.20.30.40',
        after: expect.objectContaining({ sasuPersonId: SUB, role: 'TEACHER', source: 'sso-access' }),
      }),
    );
  });

  it('第二次登录复用已有用户，不重复建号', async () => {
    const jit = jitPrisma('TEACHER');
    const service = makeService(jit.prisma as never);

    const first = await completeWithAccess(service, 'TEACHER');
    const second = await completeWithAccess(service, 'TEACHER');

    expect(second.user.id).toBe(first.user.id);
    expect(jit.successfulCreates()).toBe(1);
  });

  it('并发首登只落一条用户，唯一约束冲突时重查复用', async () => {
    const jit = jitPrisma();
    const service = makeService(jit.prisma as never);
    const first = await service.beginLogin();
    const second = await service.beginLogin();
    const nonceByCode = new Map([
      ['code-a', new URL(first.authorizeUrl).searchParams.get('nonce')!],
      ['code-b', new URL(second.authorizeUrl).searchParams.get('nonce')!],
    ]);
    global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/protocol/openid-connect/certs')) return jsonResponse(JWKS);
      const code = new URLSearchParams(String(init?.body)).get('code')!;
      return jsonResponse({ id_token: idTokenFor(nonceByCode.get(code)!) });
    }) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      service.completeLogin({
        code: 'code-a',
        state: new URL(first.authorizeUrl).searchParams.get('state')!,
        transactionToken: first.transactionToken,
      }),
      service.completeLogin({
        code: 'code-b',
        state: new URL(second.authorizeUrl).searchParams.get('state')!,
        transactionToken: second.transactionToken,
      }),
    ]);

    expect(a.user.id).toBe(b.user.id);
    expect(jit.successfulCreates()).toBe(1);
    expect(jit.prisma.user.create).toHaveBeenCalled();
  });

  it('并发首登（不同 person 各自 access）互不串号，tokenVersion 与库一致', async () => {
    const SUB_B = '0193f100-0000-7000-8000-000000000002';
    const accessBySub = new Map<string, 'TEACHER' | 'ADMIN'>([
      [SUB, 'TEACHER'],
      [SUB_B, 'ADMIN'],
    ]);
    const rows = new Map<string, TestUser & { id: bigint }>();
    let createCount = 0;
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if ('username' in where && where.username === SYSTEM_ACTOR.username) {
            return SYSTEM_ACTOR;
          }
          if ('sasuPersonId' in where) return rows.get(where.sasuPersonId as string) ?? null;
          if ('id' in where) {
            for (const row of rows.values()) if (row.id === where.id) return row;
            return null;
          }
          return null;
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const sub = data.sasuPersonId as string;
          if (rows.has(sub)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
          createCount += 1;
          const row: TestUser & { id: bigint } = {
            id: sub === SUB ? 42n : 43n,
            username: String(data.username),
            name: String(data.name),
            role: data.role as Role,
            status: data.status as 'ACTIVE' | 'DISABLED',
            sasuPersonId: sub,
            tokenVersion: 0,
            mustChangePassword: Boolean(data.mustChangePassword),
            passwordHash: String(data.passwordHash),
          };
          rows.set(sub, row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: Record<string, unknown> }) => {
          for (const row of rows.values()) {
            if (row.id === where.id) {
              if (data.role) row.role = data.role as Role;
              if (data.status) row.status = data.status as 'ACTIVE' | 'DISABLED';
              if (data.tokenVersion && typeof data.tokenVersion === 'object') {
                row.tokenVersion += (data.tokenVersion as { increment?: number }).increment ?? 0;
              }
              return row;
            }
          }
          throw new Error('no row');
        }),
      },
      ssoAccess: {
        findUnique: jest.fn(async ({ where }: { where: { personId: string } }) => {
          const role = accessBySub.get(where.personId);
          return role ? { personId: where.personId, role, status: 'ACTIVE' as const } : null;
        }),
      },
      ssoSession: { upsert: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(
        async (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> => callback(prisma),
      ),
      loginAttempt: { count: jest.fn().mockResolvedValue(0), create: jest.fn().mockResolvedValue({}) },
    };
    const service = makeService(prisma as never);
    const first = await service.beginLogin();
    const second = await service.beginLogin();
    const nonceByCode = new Map([
      ['code-a', new URL(first.authorizeUrl).searchParams.get('nonce')!],
      ['code-b', new URL(second.authorizeUrl).searchParams.get('nonce')!],
    ]);
    global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/protocol/openid-connect/certs')) return jsonResponse(JWKS);
      const code = new URLSearchParams(String(init?.body)).get('code')!;
      const nonce = nonceByCode.get(code)!;
      const sub = code === 'code-b' ? SUB_B : SUB;
      const now = Math.floor(Date.now() / 1000);
      return jsonResponse({
        id_token: signJwt({
          iss: SETTINGS.issuer,
          aud: SETTINGS.clientId,
          sub,
          sid: code === 'code-b' ? 'kc-sid-2' : 'kc-sid-1',
          nonce,
          active_persona: 'staff',
          name: '并发用户',
          iat: now,
          exp: now + 300,
        }),
      });
    }) as unknown as typeof fetch;

    const [a, b] = await Promise.all([
      service.completeLogin({
        code: 'code-a',
        state: new URL(first.authorizeUrl).searchParams.get('state')!,
        transactionToken: first.transactionToken,
      }),
      service.completeLogin({
        code: 'code-b',
        state: new URL(second.authorizeUrl).searchParams.get('state')!,
        transactionToken: second.transactionToken,
      }),
    ]);

    // 不同 person 各自建号、角色取各自名单；并发下无串号
    expect(a.user.id).not.toBe(b.user.id);
    expect(a.user.role).toBe('TEACHER');
    expect(b.user.role).toBe('ADMIN');
    expect(createCount).toBe(2);
    expect(rows.size).toBe(2);
    for (const row of rows.values()) {
      const tokenRole = a.user.id === row.id.toString() ? a.user.role : b.user.role;
      expect(row.role).toBe(tokenRole);
      expect(row.tokenVersion).toBe(0);
    }
    expect(jwt.decode<{ tv: number }>(a.token)).toMatchObject({ tv: 0 });
    expect(jwt.decode<{ tv: number }>(b.token)).toMatchObject({ tv: 0 });
  });

  it('sso_access 改为 ADMIN 后，下次登录同步本地角色并撤销旧会话', async () => {
    const jit = jitPrisma('TEACHER');
    const audit = { log: jest.fn(), logTx: jest.fn() };
    const service = makeService(jit.prisma as never, audit);

    const teacherLogin = await completeWithAccess(service, 'TEACHER');
    expect(teacherLogin.user.role).toBe('TEACHER');

    // 管理员把名单改成 ADMIN：下一次登录同步角色、tokenVersion+1、撤销旧站点会话
    (jit.prisma.ssoAccess as { findUnique: jest.Mock }).findUnique = jest.fn(async () => ({
      personId: SUB,
      role: 'ADMIN' as const,
      status: 'ACTIVE' as const,
    }));

    const adminLogin = await completeWithAccess(service, 'ADMIN');

    expect(adminLogin.user.role).toBe('ADMIN');
    expect(jit.row()?.role).toBe('ADMIN');
    expect(jit.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ role: 'ADMIN', tokenVersion: { increment: 1 } }),
      }),
    );
    expect(jit.prisma.ssoSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: expect.anything(), revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      }),
    );
    expect(audit.logTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'USER_SSO_ROLE_SYNC',
        before: { role: 'TEACHER' },
        after: expect.objectContaining({ role: 'ADMIN', source: 'sso-access' }),
      }),
    );
  });

  it('本地禁用账号（名单仍 ACTIVE）登录被拒且不自动恢复', async () => {
    const jit = jitPrisma('TEACHER');
    const audit = { log: jest.fn(), logTx: jest.fn() };
    const service = makeService(jit.prisma as never, audit);

    await completeWithAccess(service, 'TEACHER');
    // 管理员在用户管理里禁用了本地账号（名单仍 ACTIVE）：禁用是粘性的
    const row = jit.row()!;
    jit.setRow({ ...row, status: 'DISABLED' });
    const sessionsBefore = (jit.prisma.ssoSession.upsert as jest.Mock).mock.calls.length;
    jit.prisma.user.update.mockClear(); // 首登写过 lastLoginAt，这里只看禁用后的登录

    await expect(completeWithAccess(service, 'TEACHER')).rejects.toMatchObject({
      code: 'account_disabled',
      status: 403,
    });

    // 不改 users（不恢复 ACTIVE、不清 disabledReason、不 bump tokenVersion）、
    // 不建新会话、不写任何登录期同步审计
    expect(jit.prisma.user.update).not.toHaveBeenCalled();
    expect(jit.row()).toMatchObject({ status: 'DISABLED', tokenVersion: row.tokenVersion });
    expect((jit.prisma.ssoSession.upsert as jest.Mock).mock.calls.length).toBe(sessionsBefore);
    expect(audit.logTx).toHaveBeenCalledTimes(1); // 仅首登 USER_SSO_PROVISION
  });

  it('已存在的 STUDENT 账号即使 sub 命中也不提升为教师', async () => {
    const student = { ...teacherUser(), role: 'STUDENT' as Role };
    const prisma = mockPrisma(student);
    const service = makeService(prisma);

    await expect(
      completeWithAccess(service, 'TEACHER'),
    ).rejects.toMatchObject({ code: 'not_provisioned', status: 403 });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('token 中的 roles 声明不再被信任：名单为 TEACHER 时即使 token 带管理员角色也是教师', async () => {
    const jit = jitPrisma('TEACHER');
    const service = makeService(jit.prisma as never);
    const start = await service.beginLogin();
    const url = new URL(start.authorizeUrl);
    installOidcFetch(() => ({
      id_token: idTokenFor(url.searchParams.get('nonce')!, {
        roles: ['task-system-admin'],
        resource_access: { 'sasu-task-system': { roles: ['task-system-admin'] } },
      }),
    }));

    const result = await service.completeLogin({
      code: 'code-1',
      state: url.searchParams.get('state')!,
      transactionToken: start.transactionToken,
    });

    expect(result.user.role).toBe('TEACHER');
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

  async function loginCookie(role: Role, sessionDays = 7, adminFallback = false) {
    const user = localUser(role);
    const prisma = mockLocalPrisma(user);
    const loginConfig = {
      settings: { ...SETTINGS, adminLocalFallback: adminFallback },
    } as SsoConfigService;
    const auth = new AuthService(
      prisma as never,
      jwt,
      { getInt: jest.fn().mockResolvedValue(sessionDays) } as never,
      loginConfig,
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
    const result = await loginCookie('ADMIN', 30, true);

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

  it('管理员本地登录在 fallback=false 时一律拒绝', async () => {
    await expect(loginCookie('ADMIN', 30, false)).rejects.toThrow(
      '管理员本地登录未开启',
    );
  });

  it('教师即使未绑定 person_id 也不能走本地密码', async () => {
    await expect(loginCookie('TEACHER', 7)).rejects.toThrow(
      '教师账号已启用统一身份认证',
    );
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
  it('/auth/me 返回统一认证标记，供前端隐藏本地改密入口', () => {
    const controller = new AuthController({} as never, {} as never);
    expect(
      controller.me({
        id: 7n,
        role: 'TEACHER',
        name: '测试教师',
        username: SUB,
        mustChangePassword: false,
        sso: true,
      }),
    ).toEqual({
      id: '7',
      username: SUB,
      name: '测试教师',
      role: 'TEACHER',
      mustChangePassword: false,
      sso: true,
    });
  });

  it('未分配 client role 时回到登录页并带 not_provisioned，不暴露 403 JSON', async () => {
    const sso = {
      completeLogin: jest
        .fn()
        .mockRejectedValue(new SsoAccessError('not_provisioned', 403, '未开通任务平台')),
    };
    const controller = new AuthController({} as never, sso as never);
    const res = {
      setHeader: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
    };

    await controller.ssoCallback(
      { code: 'code-1', state: 'state-1' },
      { headers: {}, cookies: {} } as never,
      res as never,
    );

    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.redirect).toHaveBeenCalledWith(302, '/login?sso_error=not_provisioned');
  });

  it('禁用账号回登录页并带 account_disabled', async () => {
    const sso = {
      completeLogin: jest
        .fn()
        .mockRejectedValue(
          new SsoAccessError('account_disabled', 403, '账号已被禁用，请联系管理员'),
        ),
    };
    const controller = new AuthController({} as never, sso as never);
    const res = {
      setHeader: jest.fn(),
      clearCookie: jest.fn(),
      redirect: jest.fn(),
    };

    await controller.ssoCallback(
      { code: 'code-1', state: 'state-1' },
      { headers: {}, cookies: {} } as never,
      res as never,
    );

    expect(res.redirect).toHaveBeenCalledWith(302, '/login?sso_error=account_disabled');
  });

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

  it('教师没有 sid 的旧本地 JWT 也被 AuthGuard 拒绝', async () => {
    const user = teacherUser();
    const token = await jwt.signAsync(
      { sub: user.id.toString(), role: user.role, tv: user.tokenVersion },
      { expiresIn: 300 },
    );
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      ssoSession: { findUnique: jest.fn() },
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

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.ssoSession.findUnique).not.toHaveBeenCalled();
  });

  it('管理员没有 sid 且 fallback=false 时 AuthGuard 拒绝旧本地 JWT', async () => {
    const admin = {
      ...teacherUser(),
      id: 12n,
      username: 'admin01',
      name: '测试管理员',
      role: 'ADMIN' as const,
      sasuPersonId: null,
      passwordHash: hashSync('LocalPass1', 4),
    };
    const token = await jwt.signAsync(
      { sub: admin.id.toString(), role: admin.role, tv: admin.tokenVersion },
      { expiresIn: 300 },
    );
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(admin) },
      ssoSession: { findUnique: jest.fn() },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };
    const guard = new AuthGuard(jwt, prisma as never, reflector as never, config);
    const req = {
      headers: { cookie: `${COOKIE_NAME}=${encodeURIComponent(token)}` },
      originalUrl: '/api/v1/admin/users',
      url: '/api/v1/admin/users',
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
    } as unknown as ExecutionContext;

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
