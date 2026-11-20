import { describe, expect, it, vi } from 'vitest';
import {
  canManageSsoBinding,
  createSsoBindingActions,
  ssoBindingErrorMessage,
  ssoBindingLabel,
  validatePersonId,
} from './users-sso';

const SUB = '0193f100-0000-7000-8000-000000000001';

describe('用户管理 · 统一认证绑定展示', () => {
  it('显示已绑定（脱敏尾号）与未绑定', () => {
    expect(ssoBindingLabel({ ssoBound: true, sasuPersonIdMasked: '******000001' })).toBe(
      '已绑定 ******000001',
    );
    expect(ssoBindingLabel({ ssoBound: false, sasuPersonIdMasked: null })).toBe('未绑定');
  });

  it('仅 ADMIN 渲染绑定入口', () => {
    expect(canManageSsoBinding('ADMIN')).toBe(true);
    expect(canManageSsoBinding('TEACHER')).toBe(false);
    expect(canManageSsoBinding('STUDENT')).toBe(false);
    expect(canManageSsoBinding(null)).toBe(false);
  });
});

describe('用户管理 · 绑定/解绑动作', () => {
  it('绑定成功调用 API、trim 输入并刷新列表', async () => {
    const bindSso = vi.fn().mockResolvedValue({});
    const unbindSso = vi.fn().mockResolvedValue({});
    const refresh = vi.fn();
    const actions = createSsoBindingActions({ bindSso, unbindSso, refresh });

    const result = await actions.bind('5', `  ${SUB}  `, ' 账号清单核准 ');

    expect(result).toEqual({ ok: true });
    expect(bindSso).toHaveBeenCalledWith('5', SUB, '账号清单核准');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('绑定 409 返回明确冲突提示且不刷新', async () => {
    const bindSso = vi.fn().mockRejectedValue({
      httpStatus: 409,
      friendlyMessage: '该统一身份已绑定其他账号',
    });
    const refresh = vi.fn();
    const actions = createSsoBindingActions({ bindSso, unbindSso: vi.fn(), refresh });

    const result = await actions.bind('5', SUB, '原因');

    expect(result).toEqual({
      ok: false,
      error: '绑定冲突：该统一身份已绑定其他账号',
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('绑定前校验 UUID 与原因，不发请求', async () => {
    const bindSso = vi.fn();
    const actions = createSsoBindingActions({ bindSso, unbindSso: vi.fn(), refresh: vi.fn() });

    expect(await actions.bind('5', 'not-a-uuid', '原因')).toEqual({
      ok: false,
      error: 'person_id 必须是 UUID 格式',
    });
    expect(await actions.bind('5', SUB, '   ')).toEqual({
      ok: false,
      error: '请填写绑定原因',
    });
    expect(bindSso).not.toHaveBeenCalled();
    expect(validatePersonId(SUB)).toBeNull();
  });

  it('解绑成功调用 API 并刷新；403 明确提示', async () => {
    const unbindSso = vi.fn().mockResolvedValue({});
    const refresh = vi.fn();
    const actions = createSsoBindingActions({ bindSso: vi.fn(), unbindSso, refresh });

    expect(await actions.unbind('5', '账号交接')).toEqual({ ok: true });
    expect(unbindSso).toHaveBeenCalledWith('5', '账号交接');
    expect(refresh).toHaveBeenCalledTimes(1);

    unbindSso.mockRejectedValueOnce({
      httpStatus: 403,
      friendlyMessage: '没有权限执行该操作',
    });
    expect(await actions.unbind('5', '账号交接')).toEqual({
      ok: false,
      error: '没有权限：没有权限执行该操作',
    });
  });

  it('错误映射对未知异常保留兜底文案', () => {
    expect(ssoBindingErrorMessage(undefined)).toBe('操作失败');
    expect(ssoBindingErrorMessage({ friendlyMessage: '网络异常' })).toBe('网络异常');
  });
});
