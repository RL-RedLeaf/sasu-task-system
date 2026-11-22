import { Injectable, Logger } from '@nestjs/common';
import { SsoConfigService } from './sso.config';

/** access token 缓存提前 30 秒失效（避免边缘 401）。 */
const TOKEN_SAFETY_MARGIN_MS = 30_000;
/** 请求超时：10 秒（PRD §12.3 外部调用上限）。 */
const REQUEST_TIMEOUT_MS = 10_000;

interface CachedToken {
  token: string;
  expiresAt: number;
}

/** 动作 B 单个会话的撤销结果；404 = 会话在 Keycloak 已消失，按成功计。 */
export type DeleteSessionResult = 'deleted' | 'not-found' | 'failed';

/**
 * Keycloak Admin API 客户端（client_credentials），仅用于"管理员踢出该用户全部会话"：
 * 逐 sid 调动作 B（DELETE /admin/realms/{realm}/sessions/{sid}）。
 *
 * Keycloak 26.0.7 的动作 A（POST users/{id}/logout）在同一用户多会话时 backchannel
 * logout 只投 1 个、其余丢失且无重试（dev/H2 与 prod/MySQL 均复现，见 4A
 * Keycloak联调记录 §2.6），因此本客户端**不提供动作 A**。
 *
 * 与 OIDC 登录 client（SASU_SSO_CLIENT_*）严格分离：Admin client 不参与用户登录。
 */
@Injectable()
export class KeycloakAdminClient {
  private readonly logger = new Logger(KeycloakAdminClient.name);
  private cachedToken: CachedToken | null = null;

  constructor(private readonly ssoConfig: SsoConfigService) {}

  /** kick 依赖的三项 Admin 配置是否齐备；缺失时调用方必须 fail closed（不在启动期强制）。 */
  isConfigured(): boolean {
    const s = this.ssoConfig.settings;
    return Boolean(s.enabled && s.adminBaseUrl && s.adminClientId && s.adminClientSecret);
  }

  /** realm 名从 issuer（…/realms/{realm}）提取，不单独配置。 */
  private realm(): string | null {
    const issuer = this.ssoConfig.settings.issuer;
    if (!issuer) return null;
    const m = issuer.match(/\/realms\/([^/]+)$/);
    return m ? m[1]! : null;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    return fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  }

  private async adminToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAt) {
      return this.cachedToken.token;
    }
    const { adminBaseUrl, adminClientId, adminClientSecret } = this.ssoConfig.settings;
    const realm = this.realm();
    if (!adminBaseUrl || !adminClientId || !adminClientSecret || !realm) {
      // 不应该走到这里：调用方必须先 isConfigured() fail closed。
      throw new Error('Keycloak admin 未配置');
    }
    const r = await this.fetchWithTimeout(
      `${adminBaseUrl.replace(/\/+$/, '')}/realms/${realm}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: adminClientId,
          client_secret: adminClientSecret,
        }),
      },
    );
    if (!r.ok) {
      // 只记状态码，不回显 secret。
      throw new Error(`Keycloak admin token 获取失败: HTTP ${r.status}`);
    }
    const data = (await r.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) throw new Error('Keycloak admin token 响应缺少 access_token');
    const expiresInMs =
      typeof data.expires_in === 'number' ? data.expires_in * 1000 : 60_000;
    this.cachedToken = {
      token: data.access_token,
      expiresAt: Date.now() + Math.max(expiresInMs - TOKEN_SAFETY_MARGIN_MS, 5_000),
    };
    return this.cachedToken.token;
  }

  /**
   * 动作 B：`DELETE /admin/realms/{realm}/sessions/{sid}`。
   * 2xx → deleted；404 → not-found（会话已消失，视为成功）；其他/异常 → failed。
   * 401 时清 token 缓存重取并重试一次（Keycloak 重启/换实例后 realm 密钥变化，
   * 缓存的旧 token 会被新实例拒绝——自愈而不是把第一次 401 如实报成 failed）。
   */
  async deleteSession(sid: string): Promise<DeleteSessionResult> {
    try {
      const { adminBaseUrl } = this.ssoConfig.settings;
      const realm = this.realm();
      if (!adminBaseUrl || !realm) return 'failed';
      const token = await this.adminToken();
      const r = await this.fetchWithTimeout(
        `${adminBaseUrl.replace(/\/+$/, '')}/admin/realms/${realm}/sessions/${encodeURIComponent(sid)}`,
        { method: 'DELETE', headers: { authorization: `Bearer ${token}` } },
      );
      if (r.status === 401) {
        this.cachedToken = null;
        const fresh = await this.adminToken();
        const retried = await this.fetchWithTimeout(
          `${adminBaseUrl.replace(/\/+$/, '')}/admin/realms/${realm}/sessions/${encodeURIComponent(sid)}`,
          { method: 'DELETE', headers: { authorization: `Bearer ${fresh}` } },
        );
        if (retried.ok) return 'deleted';
        if (retried.status === 404) return 'not-found';
        this.logger.warn(`deleteSession 重试后仍非预期状态: HTTP ${retried.status}`);
        return 'failed';
      }
      if (r.ok) return 'deleted';
      if (r.status === 404) return 'not-found';
      this.logger.warn(`deleteSession 收到非预期状态: HTTP ${r.status}`);
      return 'failed';
    } catch (error) {
      // 不打印 token/secret；URL 里只有 sid（随机会话标识，非敏感）。
      this.logger.warn(`deleteSession 失败: ${String(error)}`);
      return 'failed';
    }
  }
}
