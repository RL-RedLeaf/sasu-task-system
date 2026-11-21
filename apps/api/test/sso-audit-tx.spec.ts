import { JwtService } from '@nestjs/jwt';
import { hashSync } from 'bcryptjs';
import type { Role } from '@sasu/shared';
import {
  SsoConfigService,
  type SsoSettings,
} from '../src/auth/sso.config';
import { SsoService } from '../src/auth/sso.service';
import { SsoTokenVerifierService } from '../src/auth/sso-token-verifier.service';
import { AuditService } from '../src/common/audit/audit.service';
import {
  createSign,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { SYSTEM_ACTOR_USERNAME } from '../src/common/system-actor';

const JWT_SECRET = 'test-jwt-secret-that-is-longer-than-32-bytes';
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
};
const config = { settings: SETTINGS } as SsoConfigService;
const jwt = new JwtService({ secret: JWT_SECRET });
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = keyPair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
const JWKS = { keys: [{ ...publicJwk, kid: 'kid-1', alg: 'RS256', use: 'sig' }] };
const originalFetch = global.fetch;

const SYSTEM_ACTOR = {
  id: 9n,
  username: SYSTEM_ACTOR_USERNAME,
  name: '系统',
  role: 'ADMIN' as Role,
  status: 'DISABLED' as const,
  sasuPersonId: null,
  tokenVersion: 0,
  mustChangePassword: false,
  passwordHash: hashSync('SystemActorPassword1', 4),
};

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

interface TestRow {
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

function jitPrisma(auditShouldFail: boolean) {
  let row: TestRow | null = null;
  let rowBeforeTransaction: TestRow | null = null;
  let successfulCreates = 0;
  const prisma: {
    user: {
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    auditLog: { create: jest.Mock };
    ssoSession: { upsert: jest.Mock };
    loginAttempt: { count: jest.Mock; create: jest.Mock };
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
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
          tokenVersion:
            row.tokenVersion +
            ((data.tokenVersion as { increment?: number } | undefined)?.increment ?? 0),
        };
        return row;
      }),
    },
    auditLog: {
      create: jest.fn(async () => {
        if (auditShouldFail) throw new Error('audit unavailable');
        return {};
      }),
    },
    ssoSession: { upsert: jest.fn().mockResolvedValue({}) },
    loginAttempt: {
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
    $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      rowBeforeTransaction = row;
      try {
        return await callback(prisma);
      } catch (error) {
        row = rowBeforeTransaction;
        throw error;
      }
    }),
  };
  return {
    prisma,
    row: () => row as TestUser | null,
    successfulCreates: () => successfulCreates,
  };
}

function makeService(
  prisma: ReturnType<typeof jitPrisma>['prisma'],
  verifier = new SsoTokenVerifierService(config),
): SsoService {
  const audit = new AuditService(prisma as never);
  return new SsoService(prisma as never, jwt, config, verifier, audit);
}

async function completeWithRoles(service: SsoService, roles: string[]): Promise<unknown> {
  const start = await service.beginLogin();
  const url = new URL(start.authorizeUrl);
  const state = url.searchParams.get('state')!;
  const nonce = url.searchParams.get('nonce')!;
  global.fetch = jest.fn(async (input: string | URL | Request) => {
    const target = String(input);
    if (target.endsWith('/protocol/openid-connect/certs')) return jsonResponse(JWKS);
    if (target.endsWith('/protocol/openid-connect/token')) {
      const now = Math.floor(Date.now() / 1000);
      return jsonResponse({
        id_token: signJwt({
          iss: SETTINGS.issuer,
          aud: SETTINGS.clientId,
          sub: SUB,
          sid: 'kc-sid-1',
          nonce,
          active_persona: 'staff',
          roles,
          name: '测试教师',
          iat: now,
          exp: now + 300,
        }),
      });
    }
    throw new Error('unexpected fetch');
  }) as unknown as typeof fetch;
  return service.completeLogin({
    code: 'code-1',
    state,
    transactionToken: start.transactionToken,
    ip: '10.20.30.40',
  });
}

describe('JIT 审计事务', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('JIT 审计失败时不创建用户', async () => {
    const jit = jitPrisma(true);
    const service = makeService(jit.prisma);

    await expect(
      completeWithRoles(service, ['task-system-teacher']),
    ).rejects.toThrow('audit unavailable');

    expect(jit.row()).toBeNull();
    expect(jit.successfulCreates()).toBe(1);
    expect(jit.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    expect(jit.prisma.user.update).not.toHaveBeenCalled();
  });

  it('角色同步审计失败时不更新角色', async () => {
    const jit = jitPrisma(false);
    const service = makeService(jit.prisma);

    await completeWithRoles(service, ['task-system-teacher']);
    jit.prisma.auditLog.create.mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(
      completeWithRoles(service, ['task-system-admin']),
    ).rejects.toThrow('audit unavailable');

    expect(jit.row()?.role).toBe('TEACHER');
    expect(jit.row()?.tokenVersion).toBe(0);
  });

  it('并发首登最终 token 使用数据库回读的 tokenVersion', async () => {
    const jit = jitPrisma(false);
    const service = makeService(jit.prisma);
    const originalFindUnique = jit.prisma.user.findUnique.getMockImplementation()!;
    jit.prisma.user.findUnique.mockImplementation(async (args: { where: { id?: bigint } }) => {
      const value = await originalFindUnique(args);
      if (value && args.where.id) return { ...value, tokenVersion: 7 };
      return value;
    });

    await completeWithRoles(service, ['task-system-teacher']);
    const result = await completeWithRoles(service, ['task-system-teacher']);
    expect(jwt.decode<{ tv: number }>((result as { token: string }).token)).toMatchObject({ tv: 7 });
  });

  it('禁用账号与未开通任务平台分别返回固定错误码', async () => {
    const jit = jitPrisma(false);
    const service = makeService(jit.prisma);

    await completeWithRoles(service, ['task-system-teacher']);
    jit.prisma.user.findUnique.mockResolvedValue({
      ...jit.row(),
      status: 'DISABLED',
    });

    await expect(
      completeWithRoles(service, ['task-system-teacher']),
    ).rejects.toMatchObject({ code: 'account_disabled', status: 403 });

    const studentPrisma = jitPrisma(false);
    studentPrisma.prisma.user.findUnique.mockResolvedValue({
      ...jit.row(),
      role: 'STUDENT',
    });
    const studentService = makeService(studentPrisma.prisma);
    await expect(
      completeWithRoles(studentService, ['task-system-teacher']),
    ).rejects.toMatchObject({ code: 'not_provisioned', status: 403 });
  });
});
