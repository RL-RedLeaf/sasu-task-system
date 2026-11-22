import { UsersService, maskSasuPersonId } from '../src/users/users.service';

const SUB = '0193f100-0000-7000-8000-000000000001';

describe('用户列表 · 统一认证只读展示', () => {
  it('只返回脱敏 person_id 与绑定状态，不返回原始 person_id', async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 5n, username: 't1001', name: '教师', role: 'TEACHER', sasuPersonId: SUB },
          { id: 6n, username: 's2001', name: '学生', role: 'STUDENT', sasuPersonId: null },
        ]),
        count: jest.fn().mockResolvedValue(2),
      },
    };
    const service = new UsersService(prisma as never, {} as never, { log: jest.fn() } as never, {} as never);

    const { items } = await service.list({
      page: 1,
      pageSize: 20,
      skip: 0,
      take: 20,
    } as never);

    expect(items[0]).toMatchObject({
      ssoBound: true,
      sasuPersonIdMasked: maskSasuPersonId(SUB),
    });
    expect(items[0]).not.toHaveProperty('sasuPersonId');
    expect(items[1]).toMatchObject({ ssoBound: false, sasuPersonIdMasked: null });
  });

  it('人工绑定/解绑入口已下线', () => {
    const service = new UsersService({} as never, {} as never, {} as never, {} as never);
    expect(
      (service as unknown as Record<string, unknown>).bindSsoPersonId,
    ).toBeUndefined();
    expect(
      (service as unknown as Record<string, unknown>).unbindSsoPersonId,
    ).toBeUndefined();
  });
});
