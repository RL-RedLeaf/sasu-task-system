import { Injectable } from '@nestjs/common';
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import { oidcEndpoint, SsoConfigService } from './sso.config';
import { SsoFlowError } from './sso.errors';

const BACKCHANNEL_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const JWKS_TTL_MS = 10 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 60;

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

interface ClaimSet {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nbf?: unknown;
  iat?: unknown;
  sub?: unknown;
  sid?: unknown;
  nonce?: unknown;
  jti?: unknown;
  active_persona?: unknown;
  events?: unknown;
  [key: string]: unknown;
}

export interface IdTokenClaims extends ClaimSet {
  iss: string;
  aud: string | string[];
  exp: number;
  sub: string;
  sid: string;
  nonce: string;
}

export interface LogoutTokenClaims extends ClaimSet {
  iss: string;
  aud: string | string[];
  exp: number;
  jti: string;
  sid?: string;
  sub?: string;
  events: Record<string, unknown>;
}

@Injectable()
export class SsoTokenVerifierService {
  private keys = new Map<string, KeyObject>();
  private keysLoadedAt = 0;

  constructor(private readonly config: SsoConfigService) {}

  async verifyIdToken(token: string, expectedNonce: string): Promise<IdTokenClaims> {
    const claims = await this.verifyJwt(token, 'invalid_id_token');
    this.assertIssuerAndAudience(claims, 'invalid_id_token');
    this.assertTimes(claims, 'invalid_id_token');

    if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 64) {
      throw new SsoFlowError('invalid_id_token');
    }
    if (typeof claims.sid !== 'string' || !claims.sid) {
      throw new SsoFlowError('missing_sid');
    }
    if (typeof claims.nonce !== 'string' || claims.nonce !== expectedNonce) {
      throw new SsoFlowError('invalid_id_token');
    }
    return claims as unknown as IdTokenClaims;
  }

  async verifyLogoutToken(token: string): Promise<LogoutTokenClaims> {
    const claims = await this.verifyJwt(token, 'invalid_logout_token');
    this.assertIssuerAndAudience(claims, 'invalid_logout_token');
    this.assertTimes(claims, 'invalid_logout_token');

    if (Object.prototype.hasOwnProperty.call(claims, 'nonce')) {
      throw new SsoFlowError('invalid_logout_token');
    }
    if (typeof claims.jti !== 'string' || !claims.jti || claims.jti.length > 255) {
      throw new SsoFlowError('invalid_logout_token');
    }
    if (!isRecord(claims.events) || !isRecord(claims.events[BACKCHANNEL_EVENT])) {
      throw new SsoFlowError('invalid_logout_token');
    }
    const sid = typeof claims.sid === 'string' ? claims.sid : undefined;
    const sub = typeof claims.sub === 'string' ? claims.sub : undefined;
    if (!sid && !sub) {
      throw new SsoFlowError('invalid_logout_token');
    }
    return claims as unknown as LogoutTokenClaims;
  }

  private async verifyJwt(
    token: string,
    errorCode: 'invalid_id_token' | 'invalid_logout_token',
  ): Promise<ClaimSet> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new SsoFlowError(errorCode);
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    if (!encodedHeader || !encodedPayload || !encodedSignature) {
      throw new SsoFlowError(errorCode);
    }

    let header: JwtHeader;
    let claims: ClaimSet;
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as JwtHeader;
      claims = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as ClaimSet;
    } catch {
      throw new SsoFlowError(errorCode);
    }
    if (
      header.alg !== 'RS256' ||
      typeof header.kid !== 'string' ||
      !header.kid ||
      !isRecord(claims)
    ) {
      throw new SsoFlowError(errorCode);
    }

    const key = await this.keyFor(header.kid, errorCode);
    let valid: boolean;
    try {
      valid = verify(
        'RSA-SHA256',
        Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8'),
        key,
        Buffer.from(encodedSignature, 'base64url'),
      );
    } catch {
      valid = false;
    }
    if (!valid) throw new SsoFlowError(errorCode);
    return claims;
  }

  private assertIssuerAndAudience(
    claims: ClaimSet,
    errorCode: 'invalid_id_token' | 'invalid_logout_token',
  ): void {
    const { issuer, clientId } = this.config.settings;
    if (!issuer || !clientId || claims.iss !== issuer) {
      throw new SsoFlowError(errorCode);
    }
    const audiences =
      typeof claims.aud === 'string'
        ? [claims.aud]
        : Array.isArray(claims.aud) && claims.aud.every((value) => typeof value === 'string')
          ? claims.aud
          : [];
    if (!audiences.includes(clientId)) throw new SsoFlowError(errorCode);
  }

  private assertTimes(
    claims: ClaimSet,
    errorCode: 'invalid_id_token' | 'invalid_logout_token',
  ): void {
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now) {
      throw new SsoFlowError(errorCode);
    }
    // OIDC Core / Back-Channel Logout 均要求 iat；类型错误同样 fail closed。
    if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) {
      throw new SsoFlowError(errorCode);
    }
    if (claims.iat > now + CLOCK_SKEW_SECONDS) {
      throw new SsoFlowError(errorCode);
    }
    if (
      claims.nbf !== undefined &&
      (typeof claims.nbf !== 'number' ||
        !Number.isFinite(claims.nbf) ||
        claims.nbf > now + CLOCK_SKEW_SECONDS)
    ) {
      throw new SsoFlowError(errorCode);
    }
  }

  private async keyFor(
    kid: string,
    errorCode: 'invalid_id_token' | 'invalid_logout_token',
  ): Promise<KeyObject> {
    if (this.keys.has(kid) && Date.now() - this.keysLoadedAt < JWKS_TTL_MS) {
      return this.keys.get(kid)!;
    }

    await this.loadJwks(false, errorCode);
    if (this.keys.has(kid)) return this.keys.get(kid)!;

    // Keycloak 轮换密钥后遇到未知 kid：强制刷新一次，仍未知则 fail closed。
    await this.loadJwks(true, errorCode);
    const key = this.keys.get(kid);
    if (!key) throw new SsoFlowError(errorCode);
    return key;
  }

  private async loadJwks(
    force: boolean,
    errorCode: 'invalid_id_token' | 'invalid_logout_token',
  ): Promise<void> {
    if (!force && this.keys.size > 0 && Date.now() - this.keysLoadedAt < JWKS_TTL_MS) return;
    const { issuer } = this.config.settings;
    if (!issuer) throw new SsoFlowError(errorCode);

    let response: Response;
    try {
      response = await fetch(oidcEndpoint(issuer, 'certs'), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new SsoFlowError(errorCode);
    }
    if (!response.ok) throw new SsoFlowError(errorCode);

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new SsoFlowError(errorCode);
    }
    if (!isRecord(body) || !Array.isArray(body.keys)) {
      throw new SsoFlowError(errorCode);
    }

    const next = new Map<string, KeyObject>();
    for (const value of body.keys) {
      if (!isRecord(value)) continue;
      if (value.kty !== 'RSA' || typeof value.kid !== 'string' || !value.kid) continue;
      if (value.alg !== undefined && value.alg !== 'RS256') continue;
      try {
        next.set(
          value.kid,
          createPublicKey({ key: value as unknown as JsonWebKey, format: 'jwk' }),
        );
      } catch {
        continue;
      }
    }
    if (next.size === 0) throw new SsoFlowError(errorCode);
    this.keys = next;
    this.keysLoadedAt = Date.now();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
