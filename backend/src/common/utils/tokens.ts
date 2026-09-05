import { createHash, randomBytes } from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../../config/env';
import { AppError, ErrorCode } from '../errors/app-error';

/**
 * Two distinct token audiences keep the internal application and the customer
 * portal apart. An internal token is rejected by the portal guard and a portal
 * token is rejected by the internal guard, so a stolen or misused token cannot
 * cross the boundary even if the signing key is shared.
 */
export const TokenAudience = {
  INTERNAL: 'dealflow360:internal',
  PORTAL: 'dealflow360:portal',
} as const;

export interface InternalTokenPayload {
  sub: string;
  email: string;
  role: string;
  aud: typeof TokenAudience.INTERNAL;
}

export interface PortalTokenPayload {
  sub: string;
  email: string;
  aud: typeof TokenAudience.PORTAL;
}

export function signInternalToken(payload: Omit<InternalTokenPayload, 'aud'>): string {
  return jwt.sign({ ...payload, aud: TokenAudience.INTERNAL }, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN,
    issuer: 'dealflow360',
  } as SignOptions);
}

export function signPortalToken(payload: Omit<PortalTokenPayload, 'aud'>): string {
  return jwt.sign({ ...payload, aud: TokenAudience.PORTAL }, env.JWT_SECRET, {
    expiresIn: `${env.PORTAL_TOKEN_TTL_MINUTES}m`,
    issuer: 'dealflow360',
  } as SignOptions);
}

export function verifyToken<T>(token: string, audience: string): T {
  try {
    return jwt.verify(token, env.JWT_SECRET, { audience, issuer: 'dealflow360' }) as T;
  } catch {
    throw new AppError(401, ErrorCode.UNAUTHENTICATED, 'The provided token is invalid or has expired.');
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token.trim() || null;
}

/**
 * One-time portal access tokens. The raw value is returned to the caller once
 * and only its SHA-256 hash is persisted, so a database disclosure cannot be
 * replayed against the portal.
 */
export function generatePortalAccessToken() {
  const raw = randomBytes(32).toString('base64url');
  return { raw, hash: hashToken(raw) };
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}
