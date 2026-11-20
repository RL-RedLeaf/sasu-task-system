import { request } from './http';
import type { Role } from '@sasu/shared';
import type { SsoStatus } from '@/auth/sso';

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  /** 已绑定统一认证（sasu_person_id 非空），不提供站点本地改密。 */
  sso?: boolean;
}

export const authApi = {
  async login(username: string, password: string): Promise<AuthUser> {
    return request<{ user: AuthUser }>({
      method: 'POST',
      url: '/auth/login',
      data: { username, password },
    }).then((r) => r.user);
  },
  async logout(): Promise<{ endSessionUrl: string | null }> {
    const result = await request<{ endSessionUrl?: string | null }>({
      method: 'POST',
      url: '/auth/logout',
    });
    return { endSessionUrl: result.endSessionUrl ?? null };
  },
  me(): Promise<AuthUser> {
    return request<AuthUser>({ method: 'GET', url: '/auth/me' });
  },
  ssoStatus(): Promise<SsoStatus> {
    return request<SsoStatus>({ method: 'GET', url: '/auth/sso/status' });
  },
  changePassword(oldPassword: string, newPassword: string): Promise<void> {
    return request({ method: 'POST', url: '/auth/change-password', data: { oldPassword, newPassword } });
  },
};
