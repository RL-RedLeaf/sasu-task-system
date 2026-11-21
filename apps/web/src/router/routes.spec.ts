import { describe, expect, it } from 'vitest';
import { routes } from './routes';

/** 在嵌套路由表里按 name 找记录 */
function findByName(name: string): { path: string; meta?: Record<string, unknown> } | undefined {
  for (const parent of routes) {
    if (parent.name === name) return parent as never;
    for (const child of (parent.children ?? []) as { name?: string; path: string; meta?: Record<string, unknown> }[]) {
      if (child.name === name) return child;
    }
  }
  return undefined;
}

describe('路由级权限（sso_access 管理页仅 ADMIN）', () => {
  it('/admin/sso-access 已注册且限定 ADMIN', () => {
    const route = findByName('admin-sso-access');
    expect(route?.path).toBe('/admin/sso-access');
    expect(route?.meta?.roles).toEqual(['ADMIN']);
    expect(route?.meta?.title).toBe('统一认证准入名单');
  });

  it('准入名单入口不暴露给学生 / 教师角色', () => {
    const route = findByName('admin-sso-access');
    const roles = (route?.meta?.roles as string[]) ?? [];
    expect(roles).not.toContain('STUDENT');
    expect(roles).not.toContain('TEACHER');
  });

  it('学生顶部导航壳下没有 sso-access 相关路由（学生/教师端不显示入口）', () => {
    const shell = routes.find((r) => Array.isArray(r.children) && r.children.some((c) => c.path === '/tasks'));
    expect(shell).toBeTruthy();
    const paths = (shell!.children as { path: string }[]).map((c) => c.path);
    expect(paths.every((p) => !p.includes('sso-access'))).toBe(true);
  });

  it('全部 /admin/* 路由都仅限 ADMIN，防止新页面漏配', () => {
    const shell = routes.find((r) => Array.isArray(r.children) && r.children.some((c) => c.path === '/admin'));
    for (const child of (shell!.children as { path: string; meta?: Record<string, unknown> }[]).filter((c) =>
      c.path.startsWith('/admin'),
    )) {
      expect(child.meta?.roles, child.path).toEqual(['ADMIN']);
    }
  });
});
