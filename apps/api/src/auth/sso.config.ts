import { Injectable } from '@nestjs/common';
import { loadEnv, type Env } from '../config/env';

/** 站点 SSO 应用会话硬上限：30 分钟。 */
export const SSO_SESSION_TTL_SECONDS = 30 * 60;
/** 授权请求 state/nonce/PKCE 临时 Cookie 有效期：5 分钟。 */
export const SSO_TX_TTL_SECONDS = 5 * 60;
export const SSO_TX_COOKIE = 'sasu_sso_tx';
export const SSO_TX_AUDIENCE = 'sasu-sso-tx';

export interface SsoSettings {
  enabled: boolean;
  issuer: string | null;
  clientId: string | null;
  clientSecret: string | null;
  /** 独立于 JWT_SECRET；仅用于 id_token 的 AES-256-GCM 加密。 */
  idTokenKey: string | null;
  redirectUri: string | null;
  postLogoutRedirectUri: string | null;
  adminLocalFallback: boolean;
  /** 管理员逐会话踢人（动作 B）专用 Admin client 三元组；与 OIDC 登录 client 分离。 */
  adminBaseUrl: string | null;
  adminClientId: string | null;
  adminClientSecret: string | null;
}

export function ssoSettingsFromEnv(env: Env): SsoSettings {
  return {
    enabled: env.SASU_SSO_ENABLED,
    issuer: env.SASU_SSO_ISSUER,
    clientId: env.SASU_SSO_CLIENT_ID,
    clientSecret: env.SASU_SSO_CLIENT_SECRET,
    idTokenKey: env.SASU_SSO_ID_TOKEN_KEY,
    redirectUri: env.SASU_SSO_REDIRECT_URI,
    postLogoutRedirectUri: env.SASU_SSO_POST_LOGOUT_REDIRECT_URI,
    adminLocalFallback: env.SASU_SSO_ADMIN_LOCAL_FALLBACK,
    adminBaseUrl: env.SASU_SSO_ADMIN_BASE_URL,
    adminClientId: env.SASU_SSO_ADMIN_CLIENT_ID,
    adminClientSecret: env.SASU_SSO_ADMIN_CLIENT_SECRET,
  };
}

@Injectable()
export class SsoConfigService {
  readonly settings: SsoSettings;

  constructor() {
    this.settings = ssoSettingsFromEnv(loadEnv());
  }
}

export function oidcEndpoint(issuer: string, endpoint: string): string {
  return `${issuer.replace(/\/+$/, '')}/protocol/openid-connect/${endpoint}`;
}
