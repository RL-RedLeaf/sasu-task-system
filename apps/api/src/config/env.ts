/**
 * 启动期环境变量校验（PRD §11.5 / §12.1）：
 * 缺失 JWT_SECRET 或 DATABASE_URL 时启动失败而非降级运行；JWT_SECRET 至少 32 字节。
 */

export interface Env {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  DATABASE_URL: string;
  JWT_SECRET: string;
  SESSION_DAYS: number;
  UPLOAD_DIR: string;
  PUBLIC_ORIGIN: string | null;
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';
  BUILD_TIME: string | null;
  SASU_SSO_ENABLED: boolean;
  SASU_SSO_ISSUER: string | null;
  SASU_SSO_CLIENT_ID: string | null;
  SASU_SSO_CLIENT_SECRET: string | null;
  SASU_SSO_ID_TOKEN_KEY: string | null;
  SASU_SSO_REDIRECT_URI: string | null;
  SASU_SSO_POST_LOGOUT_REDIRECT_URI: string | null;
  SASU_SSO_ADMIN_LOCAL_FALLBACK: boolean;
  /** 管理员逐会话踢人（动作 B）的 Keycloak Admin 三元组；可选配置，kick 时缺失则 fail closed。 */
  SASU_SSO_ADMIN_BASE_URL: string | null;
  SASU_SSO_ADMIN_CLIENT_ID: string | null;
  SASU_SSO_ADMIN_CLIENT_SECRET: string | null;
}

export class EnvValidationError extends Error {
  constructor(public readonly problems: string[]) {
    super(`环境变量校验失败: ${problems.join('; ')}`);
    this.name = 'EnvValidationError';
  }
}

function required(source: NodeJS.ProcessEnv, key: string, problems: string[]): string {
  const value = source[key]?.trim();
  if (!value) problems.push(`缺少 ${key}`);
  return value ?? '';
}

function int(source: NodeJS.ProcessEnv, key: string, fallback: number, problems: string[]): number {
  const raw = source[key]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    problems.push(`${key} 不是整数: ${raw}`);
    return fallback;
  }
  return parsed;
}

function bool(
  source: NodeJS.ProcessEnv,
  key: string,
  fallback: boolean,
  problems: string[],
): boolean {
  const raw = source[key]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  problems.push(`${key} 必须是 true 或 false`);
  return fallback;
}

function text(source: NodeJS.ProcessEnv, key: string): string | null {
  const value = source[key]?.trim();
  return value ? value : null;
}

function httpUrl(
  source: NodeJS.ProcessEnv,
  key: string,
  problems: string[],
  stripTrailingSlash = false,
): string | null {
  const value = text(source, key);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      problems.push(`${key} 必须是 http(s) URL`);
      return null;
    }
    if (parsed.search || parsed.hash) {
      problems.push(`${key} 不得包含 query 或 fragment`);
      return null;
    }
    return stripTrailingSlash ? value.replace(/\/+$/, '') : value;
  } catch {
    problems.push(`${key} 不是合法 URL`);
    return null;
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const problems: string[] = [];

  const databaseUrl = required(source, 'DATABASE_URL', problems);
  const jwtSecret = required(source, 'JWT_SECRET', problems);
  if (jwtSecret && jwtSecret.length < 32) {
    problems.push(`JWT_SECRET 长度不足 32 字节（当前 ${jwtSecret.length}）`);
  }

  const port = int(source, 'PORT', 3000, problems);
  const sessionDays = int(source, 'SESSION_DAYS', 7, problems);

  const ssoEnabled = bool(source, 'SASU_SSO_ENABLED', false, problems);
  const ssoAdminLocalFallback = bool(
    source,
    'SASU_SSO_ADMIN_LOCAL_FALLBACK',
    false,
    problems,
  );
  const ssoIssuer = httpUrl(source, 'SASU_SSO_ISSUER', problems, true);
  const ssoClientId = text(source, 'SASU_SSO_CLIENT_ID');
  const ssoClientSecret = text(source, 'SASU_SSO_CLIENT_SECRET');
  const ssoIdTokenKey = text(source, 'SASU_SSO_ID_TOKEN_KEY');
  if (
    ssoIdTokenKey &&
    Buffer.byteLength(ssoIdTokenKey, 'utf8') < 32
  ) {
    problems.push('SASU_SSO_ID_TOKEN_KEY 长度不足 32 字节');
  }
  const ssoRedirectUri = httpUrl(source, 'SASU_SSO_REDIRECT_URI', problems);
  // 管理员逐会话踢人（动作 B）专用 Admin 三元组：可选；kick 时缺失则 fail closed。
  const ssoAdminBaseUrl = httpUrl(source, 'SASU_SSO_ADMIN_BASE_URL', problems);
  const ssoAdminClientId = text(source, 'SASU_SSO_ADMIN_CLIENT_ID');
  const ssoAdminClientSecret = text(source, 'SASU_SSO_ADMIN_CLIENT_SECRET');
  const ssoPostLogoutRedirectUri = httpUrl(
    source,
    'SASU_SSO_POST_LOGOUT_REDIRECT_URI',
    problems,
  );
  if (ssoEnabled) {
    if (!ssoIssuer) problems.push('启用统一认证时缺少 SASU_SSO_ISSUER');
    if (!ssoClientId) problems.push('启用统一认证时缺少 SASU_SSO_CLIENT_ID');
    if (!ssoClientSecret) problems.push('启用统一认证时缺少 SASU_SSO_CLIENT_SECRET');
    if (!ssoIdTokenKey) problems.push('启用统一认证时缺少 SASU_SSO_ID_TOKEN_KEY');
    if (!ssoRedirectUri) problems.push('启用统一认证时缺少 SASU_SSO_REDIRECT_URI');
    if (!ssoPostLogoutRedirectUri) {
      problems.push('启用统一认证时缺少 SASU_SSO_POST_LOGOUT_REDIRECT_URI');
    }
  }

  if (problems.length > 0) {
    throw new EnvValidationError(problems);
  }

  const nodeEnv = source.NODE_ENV ?? 'development';
  const logLevel = source.LOG_LEVEL ?? 'info';

  return {
    NODE_ENV: (['development', 'test', 'production'] as const).includes(nodeEnv as Env['NODE_ENV'])
      ? (nodeEnv as Env['NODE_ENV'])
      : 'development',
    PORT: port,
    DATABASE_URL: databaseUrl,
    JWT_SECRET: jwtSecret,
    SESSION_DAYS: sessionDays,
    UPLOAD_DIR: source.UPLOAD_DIR?.trim() || '/data/uploads',
    PUBLIC_ORIGIN: source.PUBLIC_ORIGIN?.trim() || null,
    LOG_LEVEL: (['debug', 'info', 'warn', 'error'] as const).includes(logLevel as Env['LOG_LEVEL'])
      ? (logLevel as Env['LOG_LEVEL'])
      : 'info',
    BUILD_TIME: source.BUILD_TIME?.trim() || null,
    SASU_SSO_ENABLED: ssoEnabled,
    SASU_SSO_ISSUER: ssoIssuer,
    SASU_SSO_CLIENT_ID: ssoClientId,
    SASU_SSO_CLIENT_SECRET: ssoClientSecret,
    SASU_SSO_ID_TOKEN_KEY: ssoIdTokenKey,
    SASU_SSO_REDIRECT_URI: ssoRedirectUri,
    SASU_SSO_POST_LOGOUT_REDIRECT_URI: ssoPostLogoutRedirectUri,
    SASU_SSO_ADMIN_LOCAL_FALLBACK: ssoAdminLocalFallback,
    SASU_SSO_ADMIN_BASE_URL: ssoAdminBaseUrl,
    SASU_SSO_ADMIN_CLIENT_ID: ssoAdminClientId,
    SASU_SSO_ADMIN_CLIENT_SECRET: ssoAdminClientSecret,
  };
}
