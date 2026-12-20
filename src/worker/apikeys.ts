import { Env, ApiKeyData, ApiKeyRole, AuthContext } from './types';
import { normalizePermissions, ForbiddenError } from './permissions';
import { ValidationError } from './security';

interface CachedApiKey {
  ctx: AuthContext | null;
  timestamp: number;
}

const apiKeyCache = new Map<string, CachedApiKey>();
// Kept short: the cache lives per isolate, so a key revoked through one isolate
// stays usable on others until their entry expires
const CACHE_TTL = 60 * 1000; // 1 minute

/** Name reported for the single API_KEY secret used when KV is not bound */
export const ENV_KEY_NAME = 'API_KEY (environment)';

/** Public view of a key: everything except the secret */
export type ApiKeyInfo = Omit<ApiKeyData, 'key'> & { role: ApiKeyRole; tables: string[] | null };

// Constant-time string comparison, so response timing does not leak the key
function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < Math.max(ab.length, bb.length); i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function toAuthContext(data: ApiKeyData): AuthContext {
  return { name: data.name, role: data.role ?? 'admin', tables: data.tables ?? null };
}

function toInfo(data: ApiKeyData): ApiKeyInfo {
  return {
    name: data.name,
    description: data.description,
    createdAt: data.createdAt,
    role: data.role ?? 'admin',
    tables: data.tables ?? null,
  };
}

// Generate a random API key
export function generateApiKey(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Store a new API key in KV.
 * @param role, tables - permissions; see permissions.ts. Role defaults to admin.
 */
export async function createApiKey(
  env: Env,
  name: string,
  description?: string,
  role?: unknown,
  tables?: unknown,
): Promise<ApiKeyData> {
  if (!env.API_KEYS) {
    throw new Error('API_KEYS KV namespace not bound');
  }

  const permissions = normalizePermissions(role, tables);

  // Check if name already exists
  const existingKey = await env.API_KEYS.get(`name:${name}`);
  if (existingKey) {
    throw new ValidationError('An API key with this name already exists');
  }

  const key = generateApiKey();
  const keyData: ApiKeyData = {
    key,
    name,
    description,
    createdAt: new Date().toISOString(),
    role: permissions.role,
    tables: permissions.tables,
  };

  // Store the key data with the key as the KV key
  await env.API_KEYS.put(`key:${key}`, JSON.stringify(keyData));

  // Store name to key mapping
  await env.API_KEYS.put(`name:${name}`, key);

  // Also maintain a list of all key names for listing purposes
  const keysList = await getAllKeysList(env);
  keysList.push(name);
  await env.API_KEYS.put('keys:list', JSON.stringify(keysList));

  // Clear cache for new key (precautionary)
  apiKeyCache.delete(key);

  return keyData;
}

/**
 * Looks up an API key (cached, read-only: no KV writes).
 * @returns the caller's identity and permissions, or null when the key is invalid
 */
export async function validateApiKey(env: Env, key: string): Promise<AuthContext | null> {
  if (!env.API_KEYS) {
    // Fallback to the API_KEY secret when KV is not bound. No secret, no access.
    return env.API_KEY && timingSafeEqual(key, env.API_KEY)
      ? { name: ENV_KEY_NAME, role: 'admin', tables: null }
      : null;
  }

  const now = Date.now();

  // Check cache first
  const cached = apiKeyCache.get(key);
  if (cached && (now - cached.timestamp) < CACHE_TTL) {
    return cached.ctx;
  }

  // Cache miss - fetch from KV
  const raw = await env.API_KEYS.get(`key:${key}`);
  const ctx = raw ? toAuthContext(JSON.parse(raw) as ApiKeyData) : null;

  // Cache the result (both positive and negative)
  apiKeyCache.set(key, { ctx, timestamp: now });

  return ctx;
}

async function getKeyDataByName(env: Env, name: string): Promise<ApiKeyData | null> {
  const keyValue = await env.API_KEYS!.get(`name:${name}`);
  if (!keyValue) return null;
  const raw = await env.API_KEYS!.get(`key:${keyValue}`);
  return raw ? (JSON.parse(raw) as ApiKeyData) : null;
}

// Get all API keys (without exposing full key values)
export async function listApiKeys(env: Env): Promise<ApiKeyInfo[]> {
  if (!env.API_KEYS) {
    throw new Error('API_KEYS KV namespace not bound');
  }

  const namesList = await getAllKeysList(env);
  const all = await Promise.all(namesList.map(name => getKeyDataByName(env, name)));
  return all.filter((d): d is ApiKeyData => d !== null).map(toInfo);
}

/**
 * Delete an API key by name. The last admin key cannot be deleted: without one
 * nobody could manage keys or change the schema any more.
 */
export async function deleteApiKey(env: Env, name: string): Promise<boolean> {
  if (!env.API_KEYS) {
    throw new Error('API_KEYS KV namespace not bound');
  }

  const target = await getKeyDataByName(env, name);
  if (!target) {
    throw new ValidationError('API key not found');
  }

  if ((target.role ?? 'admin') === 'admin') {
    const others = (await listApiKeys(env)).filter(k => k.name !== name && k.role === 'admin');
    if (others.length === 0) {
      throw new ForbiddenError('Cannot delete the last admin API key');
    }
  }

  // Remove both the key and name mappings
  await env.API_KEYS.delete(`key:${target.key}`);
  await env.API_KEYS.delete(`name:${name}`);

  // Update the list
  const keysList = await getAllKeysList(env);
  const updatedList = keysList.filter(k => k !== name);
  await env.API_KEYS.put('keys:list', JSON.stringify(updatedList));

  // Clear cache for deleted key
  apiKeyCache.delete(target.key);

  return true;
}

// Check if any API keys exist
export async function hasAnyApiKeys(env: Env): Promise<boolean> {
  if (!env.API_KEYS) {
    return false;
  }

  const keysList = await getAllKeysList(env);
  return keysList.length > 0;
}

// Helper function to get the list of all keys
async function getAllKeysList(env: Env): Promise<string[]> {
  if (!env.API_KEYS) {
    return [];
  }

  const listData = await env.API_KEYS.get('keys:list');
  return listData ? JSON.parse(listData) : [];
}
