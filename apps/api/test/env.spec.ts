import { EnvValidationError, loadEnv } from '../src/config/env';

const VALID = {
  DATABASE_URL: 'mysql://user:pass@localhost:3306/sasu',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadEnv（启动期校验，PRD §11.5）', () => {
  it('缺少 DATABASE_URL 时直接失败', () => {
    expect(() => loadEnv({ JWT_SECRET: VALID.JWT_SECRET })).toThrow(EnvValidationError);
    try {
      loadEnv({ JWT_SECRET: VALID.JWT_SECRET });
    } catch (error) {
      expect((error as EnvValidationError).problems).toEqual(['缺少 DATABASE_URL']);
    }
  });

  it('缺少 JWT_SECRET 时直接失败', () => {
    expect(() => loadEnv({ DATABASE_URL: VALID.DATABASE_URL })).toThrow(EnvValidationError);
  });

  it('JWT_SECRET 不足 32 字节时失败', () => {
    expect(() => loadEnv({ ...VALID, JWT_SECRET: 'short-secret' })).toThrow(EnvValidationError);
  });

  it('合法配置返回带默认值的 Env', () => {
    const env = loadEnv({ ...VALID });
    expect(env.PORT).toBe(3000);
    expect(env.SESSION_DAYS).toBe(7);
    expect(env.UPLOAD_DIR).toBe('/data/uploads');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.NODE_ENV).toBe('development');
    expect(env.SASU_SSO_ENABLED).toBe(false);
    expect(env.SASU_SSO_ADMIN_LOCAL_FALLBACK).toBe(false);
    expect(env.SASU_SSO_ISSUER).toBeNull();
    expect(env.SASU_SSO_ID_TOKEN_KEY).toBeNull();
  });

  it('PORT/SESSION_DAYS 覆盖默认值，非整数报错', () => {
    expect(loadEnv({ ...VALID, PORT: '8080' }).PORT).toBe(8080);
    expect(() => loadEnv({ ...VALID, PORT: 'not-a-number' })).toThrow(EnvValidationError);
  });

  it('启用 SSO 时校验完整端点并规范化 issuer 末尾斜杠', () => {
    const env = loadEnv({
      ...VALID,
      SASU_SSO_ENABLED: 'true',
      SASU_SSO_ISSUER: 'https://sso.example.edu.cn/realms/sasu/',
      SASU_SSO_CLIENT_ID: 'sasu-task-system',
      SASU_SSO_CLIENT_SECRET: 'test-client-secret',
      SASU_SSO_ID_TOKEN_KEY: 'id-token-key-at-least-32-bytes-long',
      SASU_SSO_REDIRECT_URI: 'https://tasks.example.edu.cn/api/v1/auth/sso/callback',
      SASU_SSO_POST_LOGOUT_REDIRECT_URI: 'https://tasks.example.edu.cn/login',
      SASU_SSO_ADMIN_LOCAL_FALLBACK: 'true',
    });
    expect(env.SASU_SSO_ENABLED).toBe(true);
    expect(env.SASU_SSO_ISSUER).toBe('https://sso.example.edu.cn/realms/sasu');
    expect(env.SASU_SSO_ADMIN_LOCAL_FALLBACK).toBe(true);
  });

  it('启用 SSO 但缺少必填配置时 fail closed', () => {
    expect(() => loadEnv({ ...VALID, SASU_SSO_ENABLED: 'true' })).toThrow(EnvValidationError);
  });

  it('启用 SSO 时 ID token key 缺失或过短均 fail closed', () => {
    const enabled = {
      ...VALID,
      SASU_SSO_ENABLED: 'true',
      SASU_SSO_ISSUER: 'https://sso.example.edu.cn/realms/sasu',
      SASU_SSO_CLIENT_ID: 'sasu-task-system',
      SASU_SSO_CLIENT_SECRET: 'test-client-secret',
      SASU_SSO_REDIRECT_URI: 'https://tasks.example.edu.cn/api/v1/auth/sso/callback',
      SASU_SSO_POST_LOGOUT_REDIRECT_URI: 'https://tasks.example.edu.cn/login',
    };
    expect(() => loadEnv(enabled)).toThrow(EnvValidationError);
    expect(() =>
      loadEnv({ ...enabled, SASU_SSO_ID_TOKEN_KEY: 'too-short' }),
    ).toThrow(EnvValidationError);
  });

  it('SSO 开关与 URL 格式非法时拒绝启动', () => {
    expect(() =>
      loadEnv({ ...VALID, SASU_SSO_ADMIN_LOCAL_FALLBACK: 'sometimes' }),
    ).toThrow(EnvValidationError);
    expect(() =>
      loadEnv({
        ...VALID,
        SASU_SSO_ISSUER: 'https://sso.example.edu.cn/realms/sasu?x=1',
      }),
    ).toThrow(EnvValidationError);
  });
});
