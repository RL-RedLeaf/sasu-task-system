import type { AuthUser } from '@/api/auth';

export type LoginPageMode = 'default' | 'admin';

/** 管理员 break-glass 只走独立地址，不在默认登录页露出入口。 */
export const ADMIN_LOGIN_PATH = '/login?mode=admin';

export function loginPageMode(raw: unknown): LoginPageMode {
  return raw === 'admin' ? 'admin' : 'default';
}

/** SSO 启用时主入口是通行证；学生表单默认折叠。SSO 未启用时只剩学生本地登录。 */
export function studentFormDefaultOpen(ssoEnabled: boolean): boolean {
  return !ssoEnabled;
}

/** 教师与 SSO 账号不显示改密入口；本地学生与本地兜底管理员保留。 */
export function passwordChangeVisible(
  user: Pick<AuthUser, 'role' | 'sso'> | null | undefined,
): boolean {
  if (!user) return false;
  return user.sso !== true && user.role !== 'TEACHER';
}
