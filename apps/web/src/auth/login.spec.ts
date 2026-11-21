import { describe, expect, it } from 'vitest';
import { loginPageMode, passwordChangeVisible, studentFormDefaultOpen } from './login';

describe('登录页模式', () => {
  it('默认页不展示管理员应急入口', () => {
    expect(loginPageMode(undefined)).toBe('default');
    expect(loginPageMode('student')).toBe('default');
    expect(loginPageMode('admin')).toBe('admin');
  });

  it('SSO 启用时学生表单默认折叠，未启用时展开', () => {
    expect(studentFormDefaultOpen(true)).toBe(false);
    expect(studentFormDefaultOpen(false)).toBe(true);
  });

  it('教师与 SSO 账号没有改密入口，本地学生/兜底管理员保留', () => {
    expect(passwordChangeVisible({ role: 'STUDENT', sso: false })).toBe(true);
    expect(passwordChangeVisible({ role: 'STUDENT' })).toBe(true);
    expect(passwordChangeVisible({ role: 'TEACHER', sso: true })).toBe(false);
    expect(passwordChangeVisible({ role: 'TEACHER', sso: false })).toBe(false);
    expect(passwordChangeVisible({ role: 'ADMIN', sso: false })).toBe(true);
    expect(passwordChangeVisible({ role: 'ADMIN', sso: true })).toBe(false);
    expect(passwordChangeVisible(null)).toBe(false);
  });
});
