import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from './auth';
import { authApi } from '@/api/auth';

describe('useAuthStore（前端会话状态）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('初始未登录', () => {
    const auth = useAuthStore();
    expect(auth.isLoggedIn).toBe(false);
    expect(auth.role).toBeNull();
    expect(auth.mustChangePassword).toBe(false);
  });

  it('reset 清空会话', async () => {
    const auth = useAuthStore();
    // 直接触发内部状态（绕过 API）
    auth.$patch({ user: { id: '1', username: 't1', name: 'T', role: 'TEACHER', mustChangePassword: false }, loaded: true } as never);
    expect(auth.isLoggedIn).toBe(true);
    auth.reset();
    expect(auth.isLoggedIn).toBe(false);
    expect(auth.loaded).toBe(false);
  });

  it('登出返回 Keycloak end_session 地址供页面跳转', async () => {
    vi.spyOn(authApi, 'logout').mockResolvedValue({
      endSessionUrl:
        'https://sso.example.edu.cn/realms/sasu/protocol/openid-connect/logout?id_token_hint=%3Credacted%3E',
    });
    const auth = useAuthStore();
    auth.$patch({
      user: {
        id: '1',
        username: 't1',
        name: 'T',
        role: 'TEACHER',
        mustChangePassword: false,
      },
      loaded: true,
    } as never);

    await expect(auth.logout()).resolves.toBe(
      'https://sso.example.edu.cn/realms/sasu/protocol/openid-connect/logout?id_token_hint=%3Credacted%3E',
    );
    expect(auth.isLoggedIn).toBe(false);
  });

  it('登出 API 失败时保留登录态并抛错，避免假登出', async () => {
    vi.spyOn(authApi, 'logout').mockRejectedValue(new Error('network'));
    const auth = useAuthStore();
    auth.$patch({
      user: {
        id: '1',
        username: 't1',
        name: 'T',
        role: 'TEACHER',
        mustChangePassword: false,
      },
      loaded: true,
    } as never);

    await expect(auth.logout()).rejects.toThrow('network');
    expect(auth.isLoggedIn).toBe(true);
  });
});
