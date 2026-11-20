import { describe, expect, it } from 'vitest';
import {
  logoutNavigation,
  safeEndSessionUrl,
  ssoButtonVisible,
  ssoErrorMessage,
} from './sso';

describe('统一认证登录提示', () => {
  it('仅在服务端明确启用时显示统一认证按钮', () => {
    expect(ssoButtonVisible({ enabled: true })).toBe(true);
    expect(ssoButtonVisible({ enabled: false })).toBe(false);
    expect(ssoButtonVisible(null)).toBe(false);
  });

  it('把 sso_error 映射成可读提示', () => {
    expect(ssoErrorMessage('persona_required')).toContain('教职工身份');
    expect(ssoErrorMessage('invalid_state')).toContain('已过期');
    expect(ssoErrorMessage('not_provisioned')).toContain('分配平台角色');
    expect(ssoErrorMessage('account_disabled')).toContain('禁用');
    expect(ssoErrorMessage(undefined)).toBeNull();
    expect(ssoErrorMessage('unknown-code')).toContain('登录失败');
  });

  it('只允许 http(s) end_session 跳转地址', () => {
    expect(safeEndSessionUrl('javascript:alert(1)')).toBeNull();
    expect(safeEndSessionUrl('https://sso.example.edu.cn/logout')).toBe(
      'https://sso.example.edu.cn/logout',
    );
  });

  it('登出优先跳 end_session，无地址或地址非法时回登录页', () => {
    expect(logoutNavigation('https://sso.example.edu.cn/logout')).toEqual({
      kind: 'replace',
      url: 'https://sso.example.edu.cn/logout',
    });
    expect(logoutNavigation(null)).toEqual({ kind: 'router', path: '/login' });
    expect(logoutNavigation('javascript:alert(1)')).toEqual({
      kind: 'router',
      path: '/login',
    });
  });
});
