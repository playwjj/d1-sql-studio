import { Env, AuthContext } from './types';
import { validateApiKey } from './apikeys';

/**
 * Extracts the token from an `Authorization: Bearer <token>` header.
 * Returns null when the header is missing or not a Bearer token.
 */
export function getBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : null;
}

/**
 * Checks the request's API key: against KV when API_KEYS is bound, otherwise
 * against the API_KEY secret. With neither configured every request is refused;
 * there is no built-in default key.
 * @returns the caller's identity and permissions, or null when unauthenticated
 */
export async function authenticate(request: Request, env: Env): Promise<AuthContext | null> {
  const token = getBearerToken(request);
  if (!token) return null;
  return validateApiKey(env, token);
}

export function corsHeaders(request?: Request) {
  const origin = request?.headers.get('Origin');
  const requestUrl = request ? new URL(request.url) : null;

  // 只允许同源请求（UI和API在同一域名）
  // 如果Origin和请求的host相同，或者没有Origin（同源请求通常不带Origin）
  const allowedOrigin = origin && requestUrl && origin === `${requestUrl.protocol}//${requestUrl.host}`
    ? origin
    : 'null'; // 'null'表示不允许跨域

  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}
