import { describe, it, expect } from 'vitest';
import worker from '../src/worker/index';
import { getBearerToken } from '../src/worker/auth';
import type { Env } from '../src/worker/types';

/** Minimal in-memory KV namespace. */
function memoryKV(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key: string) { return store.get(key) ?? null; },
    async put(key: string, value: string) { store.set(key, value); },
    async delete(key: string) { store.delete(key); },
  };
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ASSETS: { fetch: async () => new Response('asset') } as unknown as Fetcher,
    ...overrides,
  } as Env;
}

const ctx = {} as ExecutionContext;

function createKeyRequest(headers: Record<string, string> = {}) {
  return new Request('https://studio.test/api/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: `key-${Math.random()}` }),
  });
}

/** A KV that already holds one key, `existing-key`. */
function kvWithExistingKey() {
  return memoryKV({
    'keys:list': JSON.stringify(['admin']),
    'name:admin': 'existing-key',
    'key:existing-key': JSON.stringify({ key: 'existing-key', name: 'admin', createdAt: '2026-01-01' }),
  });
}

describe('getBearerToken', () => {
  const req = (auth?: string) => new Request('https://x.test', { headers: auth ? { Authorization: auth } : {} });

  it('extracts a Bearer token', () => expect(getBearerToken(req('Bearer abc'))).toBe('abc'));
  it('is case-insensitive on the scheme', () => expect(getBearerToken(req('bearer abc'))).toBe('abc'));
  it('rejects a missing header', () => expect(getBearerToken(req())).toBeNull());
  it('rejects other schemes', () => expect(getBearerToken(req('Basic abc'))).toBeNull());
  it('rejects a bare token', () => expect(getBearerToken(req('abc'))).toBeNull());
  it('rejects an empty Bearer', () => expect(getBearerToken(req('Bearer '))).toBeNull());
});

describe('POST /api/keys', () => {
  it('allows creating the first key without credentials', async () => {
    const kv = memoryKV();
    const res = await worker.fetch(createKeyRequest(), makeEnv({ API_KEYS: kv as unknown as KVNamespace }), ctx);
    expect(res.status).toBe(200);
    expect(JSON.parse(kv.store.get('keys:list')!)).toHaveLength(1);
  });

  it('refuses a key without credentials once a key exists', async () => {
    const kv = kvWithExistingKey();
    const res = await worker.fetch(createKeyRequest(), makeEnv({ API_KEYS: kv as unknown as KVNamespace }), ctx);
    expect(res.status).toBe(401);
  });

  it('refuses a key with a bogus Authorization header once a key exists (regression)', async () => {
    const kv = kvWithExistingKey();
    const res = await worker.fetch(
      createKeyRequest({ Authorization: 'Bearer not-a-real-key' }),
      makeEnv({ API_KEYS: kv as unknown as KVNamespace }),
      ctx,
    );
    expect(res.status).toBe(401);
    expect(JSON.parse(kv.store.get('keys:list')!)).toEqual(['admin']);
  });

  it('allows a key with a valid Authorization header', async () => {
    const kv = kvWithExistingKey();
    const res = await worker.fetch(
      createKeyRequest({ Authorization: 'Bearer existing-key' }),
      makeEnv({ API_KEYS: kv as unknown as KVNamespace }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(kv.store.get('keys:list')!)).toHaveLength(2);
  });
});

describe('API_KEY fallback (no KV bound)', () => {
  const listTables = (auth?: string) =>
    new Request('https://studio.test/api/tables', { headers: auth ? { Authorization: auth } : {} });

  it('refuses everything when no API_KEY is configured (no default key)', async () => {
    const res = await worker.fetch(listTables('Bearer dev-api-key-change-in-production'), makeEnv(), ctx);
    expect(res.status).toBe(401);
  });

  it('refuses a wrong key', async () => {
    const res = await worker.fetch(listTables('Bearer wrong'), makeEnv({ API_KEY: 'secret' }), ctx);
    expect(res.status).toBe(401);
  });

  it('accepts the configured key', async () => {
    const db = { prepare: () => ({ all: async () => ({ results: [{ name: 't', type: 'table' }] }) }) };
    const res = await worker.fetch(
      listTables('Bearer secret'),
      makeEnv({ API_KEY: 'secret', DB: db as unknown as D1Database }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('error status codes', () => {
  const env = () => makeEnv({ API_KEY: 'secret' });
  const post = (path: string, body: string) =>
    new Request(`https://studio.test${path}`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      body,
    });

  it('returns 400 for a blocked query', async () => {
    const res = await worker.fetch(post('/api/query', JSON.stringify({ sql: 'DROP TABLE t' })), env(), ctx);
    expect(res.status).toBe(400);
  });

  it('returns 400 for a malformed JSON body', async () => {
    const res = await worker.fetch(post('/api/query', '{not json'), env(), ctx);
    expect(res.status).toBe(400);
  });
});
