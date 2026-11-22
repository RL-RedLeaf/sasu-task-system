import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import { hashSync } from 'bcryptjs';
import type { Role } from '@sasu/shared';
import { AuthGuard, COOKIE_NAME } from '../src/common/guards/auth.guard';
import { SsoConfigService, type SsoSettings } from '../src/auth/sso.config';
import { AuditService } from '../src/common/audit/audit.service';
import { SsoAccessService } from '../src/sso-access/sso-access.service';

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
  adminBaseUrl: null,
  adminClientId: null,
  adminClientSecret: null,
};
const config = { settings: SETTINGS } as SsoConfigService;

const TEACHER_PERSON_ID = '0193f100-0000-7000-8000-000000000001';
const OTHER_PERSON_ID = '0193f100-0000-7000-8000-000000000002';
/** 与 TEACHER_PERSON_ID 共享后 6 位（000001），用于脱敏值歧义场景 */
const AMBIG_PERSON_ID = '2193f100-0000-7000-8000-000000000001';

type AccessRole = 'TEACHER' | 'ADMIN';
type ActiveStatus = 'ACTIVE' | 'DISABLED';

interface AccessRow {
  id: bigint;
  personId: string;
  role: AccessRole;
  status: ActiveStatus;
  note: string | null;
  createdBy: bigint | null;
  updatedBy: bigint | null;
  createdAt: Date;
  updatedAt: Date;
}

interface UserRow {
  id: bigint;
  username: string;
  name: string;
  role: Role;
  status: ActiveStatus;
  sasuPersonId: string | null;
  tokenVersion: number;
  disabledReason: string | null;
  passwordHash: string;
}

interface SessionRow {
  id: bigint;
  sid: string;
  userId: bigint;
  revokedAt: Date | null;
}

const ADMIN_OPERATOR = { id: 100n, role: 'ADMIN' as Role };
const META = { ip: '10.1.1.1', requestId: 'req-1' };

/** 进程内 MySQL 语义模拟：$transaction 出错时整体回滚，审计写失败会连带业务写入。 */
function makeDb() {
  const accesses: AccessRow[] = [];
  const users: UserRow[] = [];
  const sessions: SessionRow[] = [];
  const auditRows: Record<string, unknown>[] = [];
  let nextId = 1n;
  let auditShouldFail = false;

  const copy = <T>(row: T): T => ({ ...row });
  const snapshot = () => ({
    accesses: accesses.map(copy),
    users: users.map(copy),
    sessions: sessions.map(copy),
    auditCount: auditRows.length,
  });

  const prisma = {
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
      delete: jest.fn(async ({ where }: { where: { personId: string } }) => {
        const index = accesses.findIndex((a) => a.personId === where.personId);
        if (index < 0) throw new Error('record not found');
        const [row] = accesses.splice(index, 1);
        return copy(row);
      }),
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
        return null;
      }),
      findMany: jest.fn(async ({ where }: { where: { sasuPersonId?: { in: string[] } } }) =>
        users
          .filter((u) => where.sasuPersonId && u.sasuPersonId && where.sasuPersonId.in.includes(u.sasuPersonId))
          .map(copy),
      ),
      update: jest.fn(async ({ where, data }: { where: { id: bigint }; data: Record<string, unknown> }) => {
        const row = users.find((u) => u.id === where.id);
        if (!row) throw new Error('user not found');
        if (data.role) row.role = data.role as Role;
        if (data.status) row.status = data.status as ActiveStatus;
        if ('disabledReason' in data) row.disabledReason = data.disabledReason as string | null;
        if (data.tokenVersion && typeof data.tokenVersion === 'object') {
          row.tokenVersion += (data.tokenVersion as { increment?: number }).increment ?? 0;
        }
        return copy(row);
      }),
    },
    ssoSession: {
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
    },
    auditLog: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (auditShouldFail) throw new Error('audit unavailable');
        auditRows.push(data);
        return data;
      }),
    },
    $transaction: jest.fn(
      async (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
      const before = snapshot();
      try {
        return await callback(prisma);
      } catch (error) {
        // 回滚：恢复事务前的表状态
        accesses.length = 0;
        accesses.push(...before.accesses);
        users.length = 0;
        users.push(...before.users);
        sessions.length = 0;
        sessions.push(...before.sessions);
        auditRows.length = before.auditCount;
        throw error;
      }
    },
    ),
  };

  return {
    prisma,
    accesses,
    users,
    sessions,
    auditRows,
    failAudit: () => {
      auditShouldFail = true;
    },
  };
}

function makeService(db: ReturnType<typeof makeDb>): SsoAccessService {
  return new SsoAccessService(db.prisma as never, new AuditService(db.prisma as never));
}

function staffUser(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: 7n,
    username: 't1001',
    name: '测试教师',
    role: 'TEACHER',
    status: 'ACTIVE',
    sasuPersonId: TEACHER_PERSON_ID,
    tokenVersion: 2,
    disabledReason: null,
    passwordHash: hashSync('unusable-password', 4),
    ...overrides,
  };
}

function openSession(userId: bigint, sid = 'kc-sid-1'): SessionRow {
  return { id: 1n, sid, userId, revokedAt: null };
}

const upsertInput = (
  overrides: Partial<{ personId: string; role: AccessRole; status: ActiveStatus; note: string; reason: string }> = {},
) => ({
  personId: TEACHER_PERSON_ID,
  role: 'TEACHER' as AccessRole,
  status: 'ACTIVE' as ActiveStatus,
  reason: '试点教师开通',
  ...overrides,
});

describe('sso_access 管理 API', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ---------- upsert ----------

  it('新建名单：无本地用户时只写 access 表 + 审计，不碰 users', async () => {
    const db = makeDb();
    const service = makeService(db);

    const result = await service.upsert(ADMIN_OPERATOR, upsertInput(), META);

    expect(result.role).toBe('TEACHER');
    expect(db.accesses).toHaveLength(1);
    expect(db.prisma.user.update).not.toHaveBeenCalled();
    expect(db.prisma.ssoSession.updateMany).not.toHaveBeenCalled();
    expect(db.auditRows).toHaveLength(1);
    expect(db.auditRows[0]).toMatchObject({
      action: 'USER_SSO_ACCESS_CREATE',
      actorId: ADMIN_OPERATOR.id,
      targetType: 'SSO_ACCESS',
      reason: '试点教师开通',
      ip: META.ip,
      after: expect.objectContaining({ personId: TEACHER_PERSON_ID, role: 'TEACHER' }),
    });
  });

  it('本地已有同 person_id 教师且角色一致：不再动 users（不 bump tokenVersion）', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    const service = makeService(db);

    await service.upsert(ADMIN_OPERATOR, upsertInput(), META);

    expect(db.prisma.user.update).not.toHaveBeenCalled();
    expect(db.users[0].tokenVersion).toBe(2);
  });

  it('名单角色 TEACHER→ADMIN：同步 users.role、tokenVersion+1、撤销会话、审计 USER_SSO_ACCESS_ROLE', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.sessions.push(openSession(7n));
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    await service.upsert(ADMIN_OPERATOR, upsertInput({ role: 'ADMIN', reason: '兼任管理员' }), META);

    expect(db.users[0]).toMatchObject({ role: 'ADMIN', status: 'ACTIVE', tokenVersion: 3 });
    expect(db.sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(db.auditRows[0]).toMatchObject({
      action: 'USER_SSO_ACCESS_ROLE',
      reason: '兼任管理员',
      before: expect.objectContaining({ role: 'TEACHER' }),
      after: expect.objectContaining({ role: 'ADMIN', userRole: 'ADMIN', userSynced: true }),
    });
  });

  it('名单禁用：本地账号置 DISABLED + 撤销会话；恢复 ACTIVE：重新启用', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    await service.upsert(
      ADMIN_OPERATOR,
      upsertInput({ status: 'DISABLED', reason: '停课期间暂停访问' }),
      META,
    );

    expect(db.users[0]).toMatchObject({
      status: 'DISABLED',
      disabledReason: '停课期间暂停访问',
      tokenVersion: 3,
    });
    expect(db.auditRows[0]).toMatchObject({ action: 'USER_SSO_ACCESS_STATUS' });

    await service.upsert(ADMIN_OPERATOR, upsertInput({ status: 'ACTIVE', reason: '恢复访问' }), META);

    expect(db.users[0]).toMatchObject({ status: 'ACTIVE', disabledReason: null, tokenVersion: 4 });
    expect(db.auditRows[1]).toMatchObject({ action: 'USER_SSO_ACCESS_STATUS' });
  });

  it('本地 STUDENT 不自动提升：名单照写，users 不动', async () => {
    const db = makeDb();
    db.users.push(staffUser({ id: 8n, username: 's2001', name: '测试学生', role: 'STUDENT' }));
    const service = makeService(db);

    await service.upsert(ADMIN_OPERATOR, upsertInput(), META);

    expect(db.accesses).toHaveLength(1);
    expect(db.users[0]).toMatchObject({ role: 'STUDENT', status: 'ACTIVE', tokenVersion: 2 });
    expect(db.prisma.user.update).not.toHaveBeenCalled();
  });

  it('仅修改备注不触碰 users，审计记 USER_SSO_ACCESS_UPDATE', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    await service.upsert(ADMIN_OPERATOR, upsertInput({ note: '语文组' }), META);

    expect(db.prisma.user.update).not.toHaveBeenCalled();
    expect(db.auditRows[0]).toMatchObject({ action: 'USER_SSO_ACCESS_UPDATE' });
  });

  it('personId 非 UUID 直接拒绝，不写库不审计', async () => {
    const db = makeDb();
    const service = makeService(db);

    await expect(
      service.upsert(ADMIN_OPERATOR, upsertInput({ personId: 't1001' }), META),
    ).rejects.toMatchObject({ code: expect.any(Number) });
    expect(db.accesses).toHaveLength(0);
    expect(db.auditRows).toHaveLength(0);
  });

  // ---------- delete ----------

  it('删除名单：本地教师账号置 DISABLED + 撤销会话 + 审计 USER_SSO_ACCESS_DELETE', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.sessions.push(openSession(7n));
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    await service.remove(ADMIN_OPERATOR, TEACHER_PERSON_ID, { reason: '离职撤销' }, META);

    expect(db.accesses).toHaveLength(0);
    expect(db.users[0]).toMatchObject({ status: 'DISABLED', disabledReason: '离职撤销', tokenVersion: 3 });
    expect(db.sessions[0].revokedAt).toBeInstanceOf(Date);
    expect(db.auditRows[0]).toMatchObject({
      action: 'USER_SSO_ACCESS_DELETE',
      after: expect.objectContaining({ deleted: true, userStatus: 'DISABLED' }),
    });
  });

  it('删除不存在的名单返回校验错误，不审计', async () => {
    const db = makeDb();
    const service = makeService(db);

    await expect(
      service.remove(ADMIN_OPERATOR, TEACHER_PERSON_ID, { reason: '误操作' }, META),
    ).rejects.toMatchObject({ code: expect.any(Number) });
    expect(db.auditRows).toHaveLength(0);
  });

  // ---------- 审计事务 ----------

  it('upsert 审计失败时整体回滚：名单不写入', async () => {
    const db = makeDb();
    const service = makeService(db);
    db.failAudit();

    await expect(service.upsert(ADMIN_OPERATOR, upsertInput(), META)).rejects.toThrow(
      'audit unavailable',
    );
    expect(db.accesses).toHaveLength(0);
  });

  it('删除时审计失败整体回滚：名单保留、用户未被禁用', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);
    db.failAudit();

    await expect(
      service.remove(ADMIN_OPERATOR, TEACHER_PERSON_ID, { reason: '离职撤销' }, META),
    ).rejects.toThrow('audit unavailable');
    expect(db.accesses).toHaveLength(1);
    expect(db.users[0]).toMatchObject({ status: 'ACTIVE', tokenVersion: 2 });
  });

  // ---------- 列表 / 详情 ----------

  it('列表：person_id 只下发脱敏值（后 6 位），并带本地账号状态', async () => {
    const db = makeDb();
    db.users.push(staffUser());
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'ADMIN',
      status: 'ACTIVE',
      note: '试点',
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    const result = await service.list({ page: 1, pageSize: 20, skip: 0, take: 20 });

    expect(result.total).toBe(1);
    expect(result.items[0].personIdMasked).toBe(`******${TEACHER_PERSON_ID.slice(-6)}`);
    expect(JSON.stringify(result)).not.toContain(TEACHER_PERSON_ID);
    expect(result.items[0].localUser).toMatchObject({ username: 't1001', role: 'TEACHER', status: 'ACTIVE' });
  });

  it('详情：返回全量 person_id；不存在时报校验错误', async () => {
    const db = makeDb();
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    const detail = await service.detail(TEACHER_PERSON_ID);
    expect(detail.personId).toBe(TEACHER_PERSON_ID);

    await expect(service.detail(OTHER_PERSON_ID)).rejects.toMatchObject({
      code: expect.any(Number),
    });
  });

  it('详情接受列表下发的脱敏值并还原全量 person_id；歧义时拒绝', async () => {
    const db = makeDb();
    db.accesses.push({
      id: 9n,
      personId: TEACHER_PERSON_ID,
      role: 'TEACHER',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = makeService(db);

    const masked = `******${TEACHER_PERSON_ID.slice(-6)}`;
    const detail = await service.detail(masked);
    expect(detail.personId).toBe(TEACHER_PERSON_ID);

    // 两个 person_id 共享同一后缀：脱敏值定位有歧义，必须用全量查询
    db.accesses.push({
      id: 10n,
      personId: AMBIG_PERSON_ID,
      role: 'ADMIN',
      status: 'ACTIVE',
      note: null,
      createdBy: 100n,
      updatedBy: 100n,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await expect(service.detail(masked)).rejects.toMatchObject({ code: expect.any(Number) });
    // 全量 UUID 查询不受歧义影响
    expect((await service.detail(TEACHER_PERSON_ID)).personId).toBe(TEACHER_PERSON_ID);
    expect((await service.detail(AMBIG_PERSON_ID)).personId).toBe(AMBIG_PERSON_ID);
  });

  // ---------- 与会话失效联动 ----------

  it('名单变更 bump tokenVersion 后，旧 JWT 在 AuthGuard 处 401', async () => {
    const user = staffUser();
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
      user: { findUnique: jest.fn(async () => user) },
      ssoSession: {
        findUnique: jest.fn(async () => session),
        update: jest.fn(),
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
    } as unknown as Parameters<AuthGuard['canActivate']>[0];

    await expect(guard.canActivate(context)).resolves.toBe(true);

    // 管理动作把 tokenVersion +1 后，旧 token 立即失效（PRD AUTH-06）
    const bumped = { ...user, tokenVersion: user.tokenVersion + 1 };
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(bumped);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
