import { Logger } from '@nestjs/common';
import { JobsService, ssoCleanupCronConfig } from '../src/jobs/jobs.service';

interface SessionRow {
  id: number;
  expiresAt: Date;
  revokedAt: Date | null;
}

interface JtiRow {
  id: number;
  expiresAt: Date;
}

function makeService(prisma: unknown): JobsService {
  return new JobsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('SSO 过期数据清理', () => {
  const now = new Date('2026-11-20T12:00:00.000Z');

  it('删除到期或撤销超过 7 天的会话，保留活跃会话', async () => {
    const sessions: SessionRow[] = [
      { id: 1, expiresAt: new Date('2026-11-11T11:59:59.999Z'), revokedAt: null },
      { id: 2, expiresAt: new Date('2026-11-30T12:00:00.000Z'), revokedAt: new Date('2026-11-01T12:00:00.000Z') },
      { id: 3, expiresAt: new Date('2026-11-20T12:30:00.000Z'), revokedAt: null },
      { id: 4, expiresAt: new Date('2026-11-30T12:00:00.000Z'), revokedAt: new Date('2026-11-18T12:00:00.000Z') },
    ];
    const prisma = {
      ssoSession: {
        deleteMany: jest.fn(async ({ where }: { where: { OR: Array<Record<string, { lt: Date }>> } }) => {
          const expiresBefore = where.OR[0].expiresAt.lt;
          const revokedBefore = where.OR[1].revokedAt.lt;
          const before = sessions.length;
          for (let i = sessions.length - 1; i >= 0; i -= 1) {
            const row = sessions[i];
            if (
              row.expiresAt < expiresBefore ||
              (row.revokedAt !== null && row.revokedAt < revokedBefore)
            ) {
              sessions.splice(i, 1);
            }
          }
          return { count: before - sessions.length };
        }),
      },
      ssoLogoutJti: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };

    await makeService(prisma).cleanupSsoState(now);

    expect(sessions.map((row) => row.id)).toEqual([3, 4]);
  });

  it('只删除已到期的 jti，不删除仍在幂等窗口内的 jti', async () => {
    const jtis: JtiRow[] = [
      { id: 1, expiresAt: new Date('2026-11-20T11:59:59.999Z') },
      { id: 2, expiresAt: new Date('2026-11-20T12:00:00.001Z') },
    ];
    const prisma = {
      ssoSession: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      ssoLogoutJti: {
        deleteMany: jest.fn(async ({ where }: { where: { expiresAt: { lt: Date } } }) => {
          const before = jtis.length;
          for (let i = jtis.length - 1; i >= 0; i -= 1) {
            if (jtis[i].expiresAt < where.expiresAt.lt) jtis.splice(i, 1);
          }
          return { count: before - jtis.length };
        }),
      },
    };

    await makeService(prisma).cleanupSsoState(now);

    expect(jtis.map((row) => row.id)).toEqual([2]);
  });

  it('清理失败只记录 warn，不向调用方抛错', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const prisma = {
      ssoSession: { deleteMany: jest.fn().mockRejectedValue(new Error('db unavailable')) },
      ssoLogoutJti: { deleteMany: jest.fn().mockRejectedValue(new Error('db unavailable')) },
    };

    await expect(makeService(prisma).cleanupSsoState(now)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SSO sessions cleanup failed'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SSO logout jti cleanup failed'));
    warn.mockRestore();
  });
});

describe('SSO 清理任务调度', () => {
  it('测试环境强制不注册，生产默认每日 04:00', () => {
    expect(
      ssoCleanupCronConfig({
        NODE_ENV: 'test',
        SASU_SSO_CLEANUP_ENABLED: 'true',
      } as NodeJS.ProcessEnv),
    ).toEqual({ enabled: false, expression: '0 4 * * *' });

    expect(
      ssoCleanupCronConfig({
        NODE_ENV: 'production',
      } as NodeJS.ProcessEnv),
    ).toEqual({ enabled: true, expression: '0 4 * * *' });
  });

  it('生产可显式关闭或改执行时间', () => {
    expect(
      ssoCleanupCronConfig({
        NODE_ENV: 'production',
        SASU_SSO_CLEANUP_ENABLED: 'false',
        SASU_SSO_CLEANUP_CRON: '30 2 * * *',
      } as NodeJS.ProcessEnv),
    ).toEqual({ enabled: false, expression: '30 2 * * *' });
  });
});
