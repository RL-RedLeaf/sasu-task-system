import { JwtService } from '@nestjs/jwt';
import { ForbiddenException } from '@nestjs/common';
import { ApiError } from '../src/common/errors/api.error';
import { ErrorCode } from '@sasu/shared';
import { KeycloakAdminClient } from '../src/auth/keycloak-admin.service';
import { UsersService } from '../src/users/users.service';
import { AuditService } from '../src/common/audit/audit.service';
import { AuthGuard, COOKIE_NAME } from '../src/common/guards/auth.guard';
import { SsoConfigService, type SsoSettings } from '../src/auth/sso.config';

const JWT_SECRET = 'test-jwt-secret-that-is-longer-than-32-bytes';
const jwt = new JwtService({ secret: JWT_SECRET });

const SETTINGS: SsoSettings = {
  enabled: true,
  issuer: 'https://sso.test/realms/sasu',
  clientId: 'sasu-task-system',
  clientSecret: 'test-client-secret',
  idTokenKey: 'test-id-token-key-that-is-longer-than-32-bytes',
  redirectUri: 'https://tasks.test/api/v1/auth/sso/callback',
  postLogoutRedirectUri: 'https://tasks.test/login',
  adminLocalFallback: false,
  adminBaseUrl: 'https://sso.test',
  adminClientId: 'sasu-task-system-admin',
  adminClientSecret: 'test-admin-secret',
};

const UNCONFIGURED_SETTINGS: SsoSettings = { ...SETTINGS, adminBaseUrl: null, adminClientId: null, adminClientSecret: null };
const config = { settings: SETTINGS } as SsoConfigService;
const unconfigured = { settings: UNCONFIGURED_SETTINGS } as SsoConfigService;

const ADMIN_OPERATOR = { id: 100n, role: 'ADMIN' as const };
const META = { ip: '10.1.1.1', requestId: 'req-1' };
const TARGET_ID = 5n;
const SIDS = ['aaaa1111-1111-1111-1111-111111111111', 'bbbb2222-2222-2222-2222-222222222222', 'cccc3333-3333-3333-3333-333333333333', 'dddd4444-4444-4444-4444-444444444444'];

/** 进程内 MySQL 语义模拟：$transaction 出错即回滚（审计失败连带业务失败）。 */
function makeDb(activeSessions: { sid: string }[]) {
  const sessions = activeSessions.map((s, i) => ({
    id: BigInt(i + 1),
    sid: s.sid,
    userId: TARGET_ID,
    revokedAt: null as Date | null,
  }));
  let tokenVersion = 0;
  const auditRows: Record<string, unknown>[] = [];
  const prisma: {
    user: Record<string, jest.Mock>;
    ssoSession: Record<string, jest.Mock>;
    auditLog: Record<string, jest.Mock>;
    $transaction: jest.Mock;
  } = {
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: bigint } }) =>
        where.id === TARGET_ID ? { id: TARGET_ID, username: 't1001', tokenVersion } : null,
      ),
      update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: { tokenVersion?: { increment: number } } }) => {
        tokenVersion += data.tokenVersion?.increment ?? 0;
        return { id: where.id, tokenVersion };
      }),
    },
    ssoSession: {
      findMany: jest.fn(async ({ where }: { where: { userId: bigint; revokedAt: null } }) =>
        sessions.filter((s) => s.userId === where.userId && s.revokedAt === null).map((s) => ({ ...s })),
      ),
      updateMany: jest.fn(async ({ where }: { where: { userId: bigint; revokedAt: null } }) => {
        let n = 0;
        for (const s of sessions) {
          if (s.userId === where.userId && s.revokedAt === null) {
            s.revokedAt = new Date();
            n += 1;
          }
        }
        return { count: n };
      }),
    },
    auditLog: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => auditRows.push(data)) },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma, sessions, auditRows, tokenVersion: () => tokenVersion };
}

/** Keycloak Admin 端点 mock：token 端点 + 按 sid 配置的 DELETE 响应。 */
function mockKeycloak(deletePlan: Record<string, number>) {
  return jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/protocol/openid-connect/token')) {
      return new Response(JSON.stringify({ access_token: 'admin-token-x', expires_in: 300 }), { status: 200 });
    }
    const m = u.pathname.match(/\/admin\/realms\/sasu\/sessions\/([^/]+)$/);
    if (!m || !(init?.method === 'DELETE')) return new Response(null, { status: 400 });
    const status = deletePlan[decodeURIComponent(m[1]!)];
    // 204/404 等 null-body 状态码不允许带 body（undici 会抛 TypeError）
    return new Response(null, { status: status ?? 500 });
  });
}

function makeClient(settings = config): KeycloakAdminClient {
  return new KeycloakAdminClient(settings);
}

function makeUsers(db: ReturnType<typeof makeDb>, client: KeycloakAdminClient): UsersService {
  return new UsersService(db.prisma as never, {} as never, new AuditService(db.prisma as never), client);
}

beforeEach(() => {
  jest.restoreAllMocks();
});

describe('KeycloakAdminClient（动作 B）', () => {
  it('isConfigured：三项齐备才 true', () => {
    expect(makeClient().isConfigured()).toBe(true);
    expect(makeClient(unconfigured).isConfigured()).toBe(false);
  });

  it('204 → deleted；404 → not-found；500 → failed；token 只取一次（缓存到 exp-30s）', async () => {
    const fetchMock = mockKeycloak({ [SIDS[0]!]: 204, [SIDS[1]!]: 404, [SIDS[2]!]: 500 });
    jest.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);
    const client = makeClient();
    expect(await client.deleteSession(SIDS[0]!)).toBe('deleted');
    expect(await client.deleteSession(SIDS[1]!)).toBe('not-found');
    expect(await client.deleteSession(SIDS[2]!)).toBe('failed');
    const tokenCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/protocol/openid-connect/token'));
    expect(tokenCalls).toHaveLength(1);
    // 不打印 token/secret：三次调用 URL 均不含 admin secret
    for (const [u] of fetchMock.mock.calls) expect(String(u)).not.toContain('test-admin-secret');
  });
});

describe('UsersService.revokeSessions（站点动作 B 编排器）', () => {
  function activeSessionRows(): { sid: string }[] {
    return SIDS.map((sid) => ({ sid }));
  }

  it('4 sid 全 204：revoked=4、partial=false，本地会话全撤销 + tokenVersion+1 + 审计（sid 脱敏）', async () => {
    const db = makeDb(activeSessionRows());
    jest.spyOn(global, 'fetch').mockImplementation(mockKeycloak(Object.fromEntries(SIDS.map((s) => [s, 204]))) as unknown as typeof fetch);
    const service = makeUsers(db, makeClient());
    const result = await service.revokeSessions(ADMIN_OPERATOR, TARGET_ID, '违规账号处置', META);
    expect(result).toMatchObject({ revoked: 4, failed: 0, partial: false });
    expect(result.tResSeconds).toBeLessThan(10);
    expect(db.sessions.every((s) => s.revokedAt !== null)).toBe(true);
    expect(db.tokenVersion()).toBe(1);
    expect(db.auditRows).toHaveLength(1);
    const audit = db.auditRows[0] as { action: string; after: { revoked: number; failed: number; sids: string[] }; reason: string };
    expect(audit.action).toBe('USER_REVOKE_SESSIONS');
    expect(audit.after.revoked).toBe(4);
    expect(audit.after.sids).toEqual(SIDS.map((s) => `${s.slice(0, 8)}…`));
    // 审计不落完整 sid（审计行含 bigint，序列化时转字符串）
    const auditJson = JSON.stringify(db.auditRows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    for (const sid of SIDS) expect(auditJson).not.toContain(sid);
  });

  it('其中 1 个 404：视为已消失，revoked=4、partial=false', async () => {
    const db = makeDb(activeSessionRows());
    jest.spyOn(global, 'fetch').mockImplementation(
      mockKeycloak({ ...Object.fromEntries(SIDS.map((s) => [s, 204])), [SIDS[1]!]: 404 }) as unknown as typeof fetch,
    );
    const service = makeUsers(db, makeClient());
    const result = await service.revokeSessions(ADMIN_OPERATOR, TARGET_ID, '例行清退', META);
    expect(result).toMatchObject({ revoked: 4, failed: 0, partial: false });
    expect(db.tokenVersion()).toBe(1);
  });

  it('其中 1 个 500：partial=true，本地仍全部撤销 + tokenVersion+1，审计如实记 failed', async () => {
    const db = makeDb(activeSessionRows());
    jest.spyOn(global, 'fetch').mockImplementation(
      mockKeycloak({ ...Object.fromEntries(SIDS.map((s) => [s, 204])), [SIDS[2]!]: 500 }) as unknown as typeof fetch,
    );
    const service = makeUsers(db, makeClient());
    const result = await service.revokeSessions(ADMIN_OPERATOR, TARGET_ID, '违规账号处置', META);
    expect(result).toMatchObject({ revoked: 3, failed: 1, partial: true });
    expect(db.sessions.every((s) => s.revokedAt !== null)).toBe(true);
    expect(db.tokenVersion()).toBe(1);
    const audit = db.auditRows[0] as { after: { revoked: number; failed: number } };
    expect(audit.after).toMatchObject({ revoked: 3, failed: 1 });
  });

  it('fail closed：Admin 未配置时拒绝执行，本地不做任何撤销', async () => {
    const db = makeDb(activeSessionRows());
    const service = makeUsers(db, makeClient(unconfigured));
    await expect(service.revokeSessions(ADMIN_OPERATOR, TARGET_ID, '原因', META)).rejects.toThrow(
      new ApiError(ErrorCode.FORBIDDEN, '会话终止服务未配置（SASU_SSO_ADMIN_* 三项必填），已拒绝执行').message,
    );
    expect(db.sessions.every((s) => s.revokedAt === null)).toBe(true);
    expect(db.tokenVersion()).toBe(0);
    expect(db.auditRows).toHaveLength(0);
  });

  it('reason 必填；用户不存在报 VALIDATION_FAILED', async () => {
    const db = makeDb(activeSessionRows());
    const service = makeUsers(db, makeClient());
    await expect(service.revokeSessions(ADMIN_OPERATOR, TARGET_ID, undefined, META)).rejects.toThrow('必须填写原因');
    await expect(service.revokeSessions(ADMIN_OPERATOR, 999n, 'x', META)).rejects.toThrow('用户不存在');
  });
});

describe('非 ADMIN 调用踢人路由 → 403', () => {
  it('AuthGuard 在 required=[ADMIN] 且用户为 TEACHER 时抛 Forbidden', async () => {
    const teacher = { id: 5n, role: 'TEACHER', status: 'ACTIVE', tokenVersion: 0, mustChangePassword: false, sasuPersonId: 'x' };
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: 5n,
      revokedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(Date.now() - 60_000),
    };
    const prisma = {
      user: { findUnique: jest.fn(async () => teacher) },
      ssoSession: { findUnique: jest.fn(async () => session) },
    };
    const reflector = {
      getAllAndOverride: jest.fn((key: string) =>
        key === 'sasu:roles' ? ['ADMIN'] : undefined,
      ),
    };
    const guard = new AuthGuard(jwt, prisma as never, reflector as never, config);
    const token = await jwt.signAsync({ sub: '5', tv: 0, sid: 'kc-sid-1' }, { expiresIn: 300 });
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ headers: { cookie: `${COOKIE_NAME}=${encodeURIComponent(token)}` }, url: '/api/v1/admin/users/5/revoke-sessions' }) }),
      getHandler: () => function handler() {},
      getClass: () => class Controller {},
    };
    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(ForbiddenException);
  });
});
