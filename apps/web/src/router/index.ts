import { createRouter, createWebHistory } from 'vue-router';
import type { Role } from '@sasu/shared';
import { useAuthStore } from '@/stores/auth';
import { routes } from './routes';

/**
 * 全量路由（PRD §8）。路由表本体在 ./routes（纯数据，可单测权限元信息）。
 * 首登强制改密由 /change-password 页 + 守卫处理。
 * 布局壳：学生/公共页挂 TopNavShell（顶部导航），管理/教师页挂 AdminShell（侧边栏），
 * 登录与 404/403 独立成页；meta.title 供 AdminShell 顶栏显示。
 */
const router = createRouter({
  history: createWebHistory(),
  // 浏览器前进/后退保留滚动位置；新导航回到顶部
  scrollBehavior: (_to, _from, savedPosition) => savedPosition ?? { top: 0 },
  routes,
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.fetchMe();

  if (to.meta.public) {
    if (to.name === 'login' && auth.isLoggedIn && !auth.mustChangePassword) return { name: 'home' };
    return true;
  }
  if (!auth.isLoggedIn) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }
  // 统一认证账号没有站点本地密码，不允许进入改密页
  if (to.name === 'change-password' && auth.user?.sso) {
    return { name: 'profile' };
  }
  // 首登强制改密：仅放行改密页（后端同样拦截，PRD AUTH-02）
  if (auth.mustChangePassword && to.name !== 'change-password' && to.name !== 'profile') {
    return { name: 'change-password' };
  }
  // 管理员的"首页"即管理控制台（公共首页仅学生/游客视角，避免管理员被落在无侧边栏的通用页）
  if (to.name === 'home' && auth.role === 'ADMIN') {
    return { name: 'admin-dashboard' };
  }
  const roles = to.meta.roles as Role[] | undefined;
  if (roles && auth.role && !roles.includes(auth.role)) {
    return { name: 'forbidden' };
  }
  return true;
});

export default router;
