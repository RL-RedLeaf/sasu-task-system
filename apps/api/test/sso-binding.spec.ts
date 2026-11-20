import 'reflect-metadata';
import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { hashSync } from 'bcryptjs';
import { ErrorCode, type Role } from '@sasu/shared';
import { AuthService } from '../src/auth/auth.service';
import type { SsoConfigService } from '../src/auth/sso.config';
import { COOKIE_NAME, AuthGuard, ROLES_KEY } from '../src/common/guards/auth.guard';
import { AdminUsersController } from '../src/users/admin-users.controller';
import { UsersService, maskSasuPersonId } from '../src/users/users.service';

const JWT_SECRET = 'test-jwt-secret-that-is-longer-than-32-bytes';
const SUB = '0193f100-0000-7000-8000-000000000001';
const OTHER_SUB = '0193f100-0000-7000-8000-000000000002';
const jwt = new JwtService({ secret: JWT_SECRET });

interface UserRecord {
  id: bigint;
  username: string;
  name: string;
  role: Role;
  status: string;
  sasuPersonId: string | null;
  tokenVersion: number;
  mustChangePassword: boolean;
  passwordHash: string;
}

function targetUser(overrides: Partial<UserRecord> = {}): UserRecord {
  return {
    id: 5n,
    username: 't1001',
    name: '测试教师',
    role: 'TEACHER',
    status: 'ACTIVE',
    sasuPersonId: null,
    tokenVersion: 3,
    mustChangePassword: false,
    passwordHash: hashSync('TeacherPass1', 4),
    ...overrides,
  };
}

function auditMock() {
  return {
    log: jest.fn().mockResolvedValue(undefined),
    logTx: jest.fn().mockResolvedValue(undefined),
  };
}

function transactionMock(tx: unknown) {
  return jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx));
}

describe('sasu_person_id 管理端绑定', () => {
  it('控制器受 Roles(ADMIN) 保护，非 ADMIN 请求被 403 拒绝', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminUsersController)).toContain('ADMIN');

    const user = targetUser();
    const token = await jwt.signAsync(
      { sub: user.id.toString(), role: user.role, tv: user.tokenVersion },
      { expiresIn: 300 },
    );
    const prisma = { user: { findUnique: jest.fn().mockResolvedValue(user) } };
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => (key === ROLES_KEY ? ['ADMIN'] : undefined)),
    };
    const guard = new AuthGuard(
      jwt,
      prisma as never,
      reflector as never,
      { settings: {} } as SsoConfigService,
    );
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

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('绑定成功：写入 person_id、撤销旧会话并记录审计', async () => {
    const target = targetUser();
    const tx = {
      user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      ssoSession: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          'id' in where ? target : null,
        ),
      },
      $transaction: transactionMock(tx),
    };
    const audit = auditMock();
    const service = new UsersService(prisma as never, {} as never, audit as never);

    const result = await service.bindSsoPersonId(
      { id: 1n, role: 'ADMIN' },
      target.id,
      `  ${SUB}  `,
      ' 依据 2026-11 账号清单 ',
      { ip: '10.0.0.9', userAgent: 'jest', requestId: 'req-1' },
    );

    const updateArgs = (tx.user.updateMany as jest.Mock).mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: target.id, status: 'ACTIVE', sasuPersonId: null });
    expect(updateArgs.data.sasuPersonId).toBe(SUB);
    expect(updateArgs.data.tokenVersion).toEqual({ increment: 1 });
    expect(tx.ssoSession.updateMany).toHaveBeenCalledWith({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.logTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorId: 1n,
        actorRole: 'ADMIN',
        action: 'USER_SSO_BIND',
        targetType: 'USER',
        targetId: target.id,
        reason: '依据 2026-11 账号清单',
        ip: '10.0.0.9',
        userAgent: 'jest',
        requestId: 'req-1',
        after: expect.objectContaining({ sasuPersonId: SUB, revokedSessions: 2 }),
      }),
    );
    expect(result).toEqual({
      id: target.id.toString(),
      ssoBound: true,
      sasuPersonIdMasked: maskSasuPersonId(SUB),
      revokedSessions: 2,
    });
  });

  it('用户已绑定其他 person_id 时返回 409，不覆盖', async () => {
    const tx = { user: { updateMany: jest.fn() }, ssoSession: { updateMany: jest.fn() } };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(targetUser({ sasuPersonId: OTHER_SUB })) },
      $transaction: transactionMock(tx),
    };
    const service = new UsersService(prisma as never, {} as never, auditMock() as never);

    await expect(
      service.bindSsoPersonId({ id: 1n, role: 'ADMIN' }, 5n, SUB, '重复绑定'),
    ).rejects.toMatchObject({ code: ErrorCode.SSO_BINDING_CONFLICT, httpStatus: 409 });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('person_id 已绑定其他用户时返回 409，不静默改绑', async () => {
    const tx = { user: { updateMany: jest.fn() }, ssoSession: { updateMany: jest.fn() } };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          'id' in where ? targetUser() : targetUser({ id: 99n }),
        ),
      },
      $transaction: transactionMock(tx),
    };
    const service = new UsersService(prisma as never, {} as never, auditMock() as never);

    await expect(
      service.bindSsoPersonId({ id: 1n, role: 'ADMIN' }, 5n, SUB, '交叉绑定'),
    ).rejects.toMatchObject({ code: ErrorCode.SSO_BINDING_CONFLICT, httpStatus: 409 });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('person_id 非 UUID 或目标非 ACTIVE 时拒绝', async () => {
    const prisma = { user: { findUnique: jest.fn() } };
    const service = new UsersService(prisma as never, {} as never, auditMock() as never);

    await expect(
      service.bindSsoPersonId({ id: 1n, role: 'ADMIN' }, 5n, 'not-a-uuid', '原因'),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    prisma.user.findUnique.mockResolvedValue(targetUser({ status: 'DISABLED' }));
    await expect(
      service.bindSsoPersonId({ id: 1n, role: 'ADMIN' }, 5n, SUB, '原因'),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('绑定后旧 sid 的下一次 API 请求返回 401', async () => {
    const target = targetUser();
    const session = {
      id: 1n,
      sid: 'kc-sid-1',
      userId: target.id,
      revokedAt: null as Date | null,
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    };
    const tx = {
      user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      ssoSession: {
        updateMany: jest.fn(async () => {
          session.revokedAt = new Date();
          return { count: 1 };
        }),
      },
    };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if ('id' in where) return target;
          return null;
        }),
      },
      $transaction: transactionMock(tx),
    };
    const service = new UsersService(prisma as never, {} as never, auditMock() as never);
    await service.bindSsoPersonId({ id: 1n, role: 'ADMIN' }, target.id, SUB, '首次绑定');
    target.sasuPersonId = SUB;

    const token = await jwt.signAsync(
      { sub: target.id.toString(), role: target.role, tv: target.tokenVersion, sid: session.sid },
      { expiresIn: 300 },
    );
    const guardPrisma = {
      user: { findUnique: jest.fn().mockResolvedValue(target) },
      ssoSession: { findUnique: jest.fn().mockResolvedValue(session) },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };
    const guard = new AuthGuard(
      jwt,
      guardPrisma as never,
      reflector as never,
      { settings: {} } as SsoConfigService,
    );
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
  });

  it('解绑撤销全部 SSO 会话，之后本地密码登录恢复', async () => {
    const target = targetUser({ sasuPersonId: SUB });
    const state = { sasuPersonId: target.sasuPersonId as string | null };
    const tx = {
      user: {
        updateMany: jest.fn(async () => {
          state.sasuPersonId = null;
          return { count: 1 };
        }),
      },
      ssoSession: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      user: {
        findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          const snapshot = { ...target, sasuPersonId: state.sasuPersonId };
          if ('id' in where) return snapshot;
          return where.username === target.username ? snapshot : null;
        }),
        update: jest.fn().mockResolvedValue(target),
      },
      loginAttempt: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({}),
      },
      $transaction: transactionMock(tx),
    };
    const audit = auditMock();
    const authService = new AuthService(
      prisma as never,
      jwt,
      { getInt: jest.fn(async (_key: string, fallback: number) => fallback) } as never,
      { settings: { adminLocalFallback: false } } as SsoConfigService,
    );
    const service = new UsersService(
      prisma as never,
      authService,
      audit as never,
    );

    const result = await service.unbindSsoPersonId(
      { id: 1n, role: 'ADMIN' },
      target.id,
      '账号交接',
      { ip: '10.0.0.10' },
    );

    expect(tx.ssoSession.updateMany).toHaveBeenCalledWith({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(audit.logTx).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'USER_SSO_UNBIND',
        before: { sasuPersonId: SUB },
        after: expect.objectContaining({ sasuPersonId: null, revokedSessions: 1 }),
        reason: '账号交接',
        ip: '10.0.0.10',
      }),
    );
    expect(result.ssoBound).toBe(false);
    expect(state.sasuPersonId).toBeNull();

    const login = await authService.login(
      target.username,
      'TeacherPass1',
      '10.0.0.11',
    );
    expect(login.user.role).toBe('TEACHER');
  });

  it('管理员不能给自己绑定或解绑统一认证', async () => {
    const prisma = {
      user: { findUnique: jest.fn() },
      $transaction: jest.fn(),
    };
    const audit = auditMock();
    const service = new UsersService(prisma as never, {} as never, audit as never);

    await expect(
      service.bindSsoPersonId({ id: 5n, role: 'ADMIN' }, 5n, SUB, '自绑定'),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN, httpStatus: 403 });

    await expect(
      service.unbindSsoPersonId({ id: 5n, role: 'ADMIN' }, 5n, '自解绑'),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN, httpStatus: 403 });

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.logTx).not.toHaveBeenCalled();
  });

  it('列表只返回脱敏 person_id 与绑定状态', async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 5n, username: 't1001', name: '教师', role: 'TEACHER', sasuPersonId: SUB },
          { id: 6n, username: 's2001', name: '学生', role: 'STUDENT', sasuPersonId: null },
        ]),
        count: jest.fn().mockResolvedValue(2),
      },
    };
    const service = new UsersService(prisma as never, {} as never, auditMock() as never);

    const { items } = await service.list({
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
    } as never);

    expect(items[0]).toMatchObject({
      ssoBound: true,
      sasuPersonIdMasked: '******000001',
    });
    expect(items[0]).not.toHaveProperty('sasuPersonId');
    expect(items[1]).toMatchObject({ ssoBound: false, sasuPersonIdMasked: null });
  });
});
