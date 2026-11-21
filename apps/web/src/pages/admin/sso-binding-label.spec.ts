import { describe, expect, it } from 'vitest';
import { ssoBindingLabel } from './sso-binding-label';

describe('统一认证只读状态', () => {
  it('未绑定', () => {
    expect(ssoBindingLabel({ ssoBound: false, sasuPersonIdMasked: null })).toBe('未绑定');
  });

  it('已绑定只展示脱敏值', () => {
    expect(ssoBindingLabel({ ssoBound: true, sasuPersonIdMasked: '******abc123' })).toBe(
      '已绑定 ******abc123',
    );
  });

  it('旧数据无脱敏值时仍显示已绑定', () => {
    expect(ssoBindingLabel({ ssoBound: true, sasuPersonIdMasked: null })).toBe('已绑定');
  });
});
