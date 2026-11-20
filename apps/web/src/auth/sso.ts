export interface SsoStatus {
  enabled: boolean;
}

const SSO_ERROR_MESSAGES: Record<string, string> = {
  access_denied: '已取消统一身份认证登录。',
  login_required: '请重新完成统一身份认证登录。',
  invalid_scope: '统一身份认证应用权限配置不完整，请联系管理员。',
  server_error: '统一身份认证服务暂时不可用，请稍后重试。',
  temporarily_unavailable: '统一身份认证服务暂时不可用，请稍后重试。',
  invalid_state: '登录请求已过期，请重新发起统一身份认证。',
  missing_code: '统一身份认证未返回授权码，请重试。',
  token_exchange_failed: '统一身份认证服务暂时不可用，请稍后重试。',
  invalid_id_token: '统一身份认证返回的身份信息无效，请联系管理员。',
  invalid_logout_token: '统一身份认证登出请求无效。',
  persona_required: '请先在统一身份认证中选择教职工身份，再重新登录。',
  missing_sid: '统一身份认证会话缺少会话标识，请联系管理员。',
  not_provisioned: '账号尚未开通任务平台，请联系管理员在统一身份认证中分配平台角色。',
  account_disabled: '账号已被禁用，请联系管理员。',
  sso_failed: '统一身份认证登录失败，请重试。',
};

export function ssoButtonVisible(status: SsoStatus | null | undefined): boolean {
  return status?.enabled === true;
}

export function ssoErrorMessage(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  return SSO_ERROR_MESSAGES[raw] ?? SSO_ERROR_MESSAGES.sso_failed;
}

export function safeEndSessionUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export type LogoutNavigation =
  | { kind: 'replace'; url: string }
  | { kind: 'router'; path: '/login' };

/** 登出后优先跳 Keycloak end_session；地址异常或纯本地会话回登录页。 */
export function logoutNavigation(raw: unknown): LogoutNavigation {
  const url = safeEndSessionUrl(raw);
  return url ? { kind: 'replace', url } : { kind: 'router', path: '/login' };
}
