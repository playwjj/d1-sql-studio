import { describe, it, expect } from 'vitest';
import worker from '../src/worker/index';
import {
  normalizePermissions,
  isReadOnlyStatement,
  requireQueryPermission,
  requireSafeJoinSql,
  ForbiddenError,
} from '../src/worker/permissions';
import { ValidationError } from '../src/worker/security';
import type { AuthContext, Env, ApiKeyData } from '../src/worker/types';

const admin: AuthContext = { name: 'a', role: 'admin', tables: null };
const rwAll: AuthContext = { name: 'rw', role: 'readwrite', tables: null };
const roAll: AuthContext = { name: 'ro', role: 'readonly', tables: null };
const roUsers: AuthContext = { name: 'rou', role: 'readonly', tables: ['users'] };

describe('normalizePermissions', () => {
  it('defaults to admin with all tables', () => {
    expect(normalizePermissions(undefined, undefined)).toEqual({ role: 'admin', tables: null });
  });
  it('ignores tables for admin', () => {
    expect(normalizePermissions('admin', ['users'])).toEqual({ role: 'admin', tables: null });
  });
  it('de-duplicates tables case-insensitively', () => {
    expect(normalizePermissions('readonly', ['users', 'Users', 'posts'])).toEqual({ role: 'readonly', tables: ['users', 'posts'] });
  });
  it.each([
    ['owner', null],
    ['readonly', []],
    ['readonly', 'users'],
    ['readonly', ['bad name']],
  ])('rejects role=%s tables=%j', (role, tables) => {
    expect(() => normalizePermissions(role, tables)).toThrow(ValidationError);
  });
});

describe('isReadOnlyStatement', () => {
  it.each([
    'SELECT * FROM t',
    "SELECT replace(name, 'a', 'b') FROM t",
    'WITH x AS (SELECT 1) SELECT * FROM x',
    "SELECT 'DELETE' AS word",
    'SELECT "update" FROM t',
    'EXPLAIN QUERY PLAN SELECT 1',
  ])('read-only: %s', (sql) => expect(isReadOnlyStatement(sql)).toBe(true));

  it.each([
    'DELETE FROM t',
    'WITH x AS (SELECT 1) DELETE FROM t',
    'REPLACE INTO t VALUES (1)',
    'INSERT OR REPLACE INTO t VALUES (1)',
    'PRAGMA table_info(t)',
  ])('not read-only: %s', (sql) => expect(isReadOnlyStatement(sql)).toBe(false));
});

describe('requireQueryPermission', () => {
  const allowed: Array<[AuthContext, string]> = [
    [admin, 'DROP INDEX i'],
    [admin, 'PRAGMA foreign_keys = ON'],
    [rwAll, 'UPDATE t SET a = 1'],
    [rwAll, 'WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)'],
    [rwAll, 'SELECT 1'],
    [roAll, 'SELECT * FROM t'],
    [roAll, 'PRAGMA table_info(t)'],
    [roAll, 'PRAGMA main.index_list(t)'],
  ];
  it.each(allowed)('allows %o: %s', (ctx, sql) => {
    expect(() => requireQueryPermission(ctx, sql)).not.toThrow();
  });

  const refused: Array<[AuthContext, string]> = [
    [roAll, 'DELETE FROM t'],
    [roAll, 'WITH x AS (SELECT 1) UPDATE t SET a = 1'],
    [roAll, 'PRAGMA foreign_keys = OFF'],
    [roAll, 'PRAGMA foreign_keys'],
    [rwAll, 'CREATE INDEX i ON t(a)'],
    [rwAll, 'DROP INDEX i'],
    [rwAll, 'PRAGMA foreign_keys = OFF'],
    [roUsers, 'SELECT * FROM users'],
    [{ ...rwAll, tables: ['users'] }, 'SELECT * FROM users'],
  ];
  it.each(refused)('refuses %o: %s', (ctx, sql) => {
    expect(() => requireQueryPermission(ctx, sql)).toThrow(ForbiddenError);
  });
});

describe('requireSafeJoinSql', () => {
  const base = 'SELECT * FROM "users" INNER JOIN "posts" ON users.id = posts.user_id';

  it('allows a plain join for any key', () => {
    for (const ctx of [admin, roAll, roUsers]) expect(() => requireSafeJoinSql(ctx, base)).not.toThrow();
  });

  it('allows subqueries for keys with all tables', () => {
    expect(() => requireSafeJoinSql(roAll, `${base} WHERE users.id IN (SELECT id FROM secret)`)).not.toThrow();
  });

  it.each([
    `${base} WHERE users.id IN (SELECT id FROM secret)`,
    `${base} WHERE EXISTS (SELECT 1 FROM secret)`,
    `${base} WHERE users.id IN secret`,
    `${base} UNION SELECT * FROM secret`,
    `SELECT (SELECT count(*) FROM secret) AS n FROM "users" INNER JOIN "posts" ON 1`,
    `${base} WHERE users.id IN pragma_table_info('secret')`,
  ])('refuses for table-limited keys: %s', (sql) => {
    expect(() => requireSafeJoinSql(roUsers, sql)).toThrow(ForbiddenError);
  });

  it.each([
    `SELECT COUNT(*) FROM "users"; DELETE FROM users`,
    `SELECT * FROM "users" INNER JOIN "posts" ON 1 WHERE 1; DROP TABLE users`,
  ])('refuses multi-statement SQL for every key: %s', (sql) => {
    expect(() => requireSafeJoinSql(admin, sql)).toThrow(ValidationError);
  });
});

// ---------------------------------------------------------------------------
// End to end through worker.fetch with in-memory KV and a stub D1
// ---------------------------------------------------------------------------

function kvWith(keys: ApiKeyData[]) {
  const store = new Map<string, string>();
  store.set('keys:list', JSON.stringify(keys.map(k => k.name)));
  for (const k of keys) {
    store.set(`name:${k.name}`, k.key);
    store.set(`key:${k.key}`, JSON.stringify(k));
  }
  return {
    store,
    async get(key: string) { return store.get(key) ?? null; },
    async put(key: string, value: string) { store.set(key, value); },
    async delete(key: string) { store.delete(key); },
  };
}

/** D1 stub: records SQL, answers sqlite_master with two tables and everything else with no rows. */
function stubDb() {
  const executed: string[] = [];
  const stmt = (sql: string) => ({
    bind: () => stmt(sql),
    all: async () => {
      executed.push(sql);
      if (sql.includes('sqlite_master')) return { results: [{ name: 'users', type: 'table' }, { name: 'secret', type: 'table' }] };
      if (sql.startsWith('PRAGMA table_info')) return { results: [{ cid: 0, name: 'id', type: 'INTEGER', notnull: 0, dflt_value: null, pk: 1 }] };
      return { results: [] };
    },
    first: async () => { executed.push(sql); return sql.includes('COUNT') ? { count: 0 } : null; },
    run: async () => { executed.push(sql); return { meta: { changes: 1 } }; },
  });
  return { executed, prepare: (sql: string) => stmt(sql) };
}

const keys: ApiKeyData[] = [
  { key: 'k-admin', name: 'admin', createdAt: '2026-01-01' }, // legacy key without role: admin
  { key: 'k-ro', name: 'ro', createdAt: '2026-01-01', role: 'readonly', tables: null },
  { key: 'k-rw-users', name: 'rw-users', createdAt: '2026-01-01', role: 'readwrite', tables: ['users'] },
];

function setup() {
  const kv = kvWith(keys);
  const db = stubDb();
  const env = {
    DB: db as unknown as D1Database,
    API_KEYS: kv as unknown as KVNamespace,
    ASSETS: { fetch: async () => new Response('') } as unknown as Fetcher,
  } as Env;
  const call = async (key: string, method: string, path: string, body?: unknown) => {
    const res = await worker.fetch(new Request(`https://studio.test${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, {} as ExecutionContext);
    return { status: res.status, body: await res.json() as any };
  };
  return { kv, db, call };
}

describe('permissions end to end', () => {
  it('GET /api/keys/me returns the caller, legacy keys as admin', async () => {
    const { call } = setup();
    expect((await call('k-admin', 'GET', '/api/keys/me')).body.data).toEqual({ name: 'admin', role: 'admin', tables: null });
    expect((await call('k-rw-users', 'GET', '/api/keys/me')).body.data).toEqual({ name: 'rw-users', role: 'readwrite', tables: ['users'] });
  });

  it('filters the table list by the key', async () => {
    const { call } = setup();
    expect((await call('k-admin', 'GET', '/api/tables')).body.data.map((t: any) => t.name)).toEqual(['users', 'secret']);
    expect((await call('k-rw-users', 'GET', '/api/tables')).body.data.map((t: any) => t.name)).toEqual(['users']);
  });

  it('enforces table access on rows and schema', async () => {
    const { call } = setup();
    expect((await call('k-rw-users', 'GET', '/api/tables/users/rows')).status).toBe(200);
    expect((await call('k-rw-users', 'GET', '/api/tables/secret/rows')).status).toBe(403);
    expect((await call('k-rw-users', 'GET', '/api/tables/SECRET/schema')).status).toBe(403);
    expect((await call('k-rw-users', 'GET', '/api/tables/Users/schema')).status).toBe(200);
  });

  it('readonly keys cannot change rows', async () => {
    const { call, db } = setup();
    const before = db.executed.length;
    expect((await call('k-ro', 'POST', '/api/tables/users/rows', { id: 1 })).status).toBe(403);
    expect((await call('k-ro', 'PUT', '/api/tables/users/rows/1', { id: 2 })).status).toBe(403);
    expect((await call('k-ro', 'DELETE', '/api/tables/users/rows/1')).status).toBe(403);
    expect(db.executed.length).toBe(before);
  });

  it('readwrite keys can change rows of their tables only', async () => {
    const { call } = setup();
    expect((await call('k-rw-users', 'DELETE', '/api/tables/users/rows/1')).status).toBe(200);
    expect((await call('k-rw-users', 'DELETE', '/api/tables/secret/rows/1')).status).toBe(403);
  });

  it('schema changes and key management need admin', async () => {
    const { call } = setup();
    for (const key of ['k-ro', 'k-rw-users']) {
      expect((await call(key, 'POST', '/api/tables', { sql: 'CREATE TABLE x(a)' })).status).toBe(403);
      expect((await call(key, 'DELETE', '/api/tables/users')).status).toBe(403);
      expect((await call(key, 'POST', '/api/tables/users/columns', { columnName: 'c', columnType: 'TEXT' })).status).toBe(403);
      expect((await call(key, 'POST', '/api/tables/users/indexes', { indexName: 'i', columns: ['id'] })).status).toBe(403);
      expect((await call(key, 'GET', '/api/keys')).status).toBe(403);
      expect((await call(key, 'POST', '/api/keys', { name: 'escalate', role: 'admin' })).status).toBe(403);
      expect((await call(key, 'DELETE', '/api/keys/admin')).status).toBe(403);
    }
    expect((await call('k-admin', 'GET', '/api/keys')).status).toBe(200);
  });

  it('raw SQL: refused for table-limited keys, read-only for readonly keys', async () => {
    const { call } = setup();
    expect((await call('k-rw-users', 'POST', '/api/query', { sql: 'SELECT * FROM users' })).status).toBe(403);
    expect((await call('k-ro', 'POST', '/api/query', { sql: 'SELECT * FROM secret' })).status).toBe(200);
    expect((await call('k-ro', 'POST', '/api/query', { sql: 'DELETE FROM secret' })).status).toBe(403);
  });

  it('joins need access to every table and cannot reach others through subqueries', async () => {
    const { call, db } = setup();
    const join = (extra: object = {}) => ({ baseTable: 'users', joins: [{ table: 'users', type: 'INNER', on: '1 = 1' }], ...extra });
    expect((await call('k-rw-users', 'POST', '/api/join', join())).status).toBe(200);
    expect((await call('k-rw-users', 'POST', '/api/join', { ...join(), joins: [{ table: 'secret', type: 'INNER', on: '1' }] })).status).toBe(403);
    const before = db.executed.length;
    expect((await call('k-rw-users', 'POST', '/api/join', join({ where: 'users.id IN (SELECT id FROM secret)' }))).status).toBe(403);
    expect((await call('k-admin', 'POST', '/api/join', join({ select: ['COUNT(*) AS n FROM users; DELETE FROM users'] }))).status).toBe(400);
    expect(db.executed.length).toBe(before);
  });

  it('index columns are only served for an index of the table in the path', async () => {
    const { call } = setup();
    // the stub returns no indexes for any table
    expect((await call('k-rw-users', 'GET', '/api/tables/users/indexes/secret_idx/columns')).status).toBe(404);
  });

  it('admin creates keys with permissions; first key is always admin', async () => {
    const { call, kv } = setup();
    const res = await call('k-admin', 'POST', '/api/keys', { name: 'reader', role: 'readonly', tables: ['users'] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ role: 'readonly', tables: ['users'] });
    expect((await call('k-admin', 'POST', '/api/keys', { name: 'bad', role: 'root' })).status).toBe(400);

    const list = (await call('k-admin', 'GET', '/api/keys')).body.data;
    expect(list.find((k: any) => k.name === 'reader')).toEqual(expect.objectContaining({ role: 'readonly', tables: ['users'] }));
    expect(list.every((k: any) => !('key' in k))).toBe(true);
    expect(kv.store.size).toBeGreaterThan(0);
  });

  it('first-time setup ignores a requested non-admin role', async () => {
    const kv = kvWith([]);
    kv.store.delete('keys:list');
    const env = { DB: stubDb() as unknown as D1Database, API_KEYS: kv as unknown as KVNamespace, ASSETS: {} as Fetcher } as Env;
    const res = await worker.fetch(new Request('https://studio.test/api/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'first', role: 'readonly', tables: ['users'] }),
    }), env, {} as ExecutionContext);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).data).toMatchObject({ role: 'admin', tables: null });
  });

  it('the last admin key cannot be deleted', async () => {
    const { call } = setup();
    expect((await call('k-admin', 'DELETE', '/api/keys/admin')).status).toBe(403);
    expect((await call('k-admin', 'DELETE', '/api/keys/ro')).status).toBe(200);
    await call('k-admin', 'POST', '/api/keys', { name: 'admin2' });
    expect((await call('k-admin', 'DELETE', '/api/keys/admin')).status).toBe(200);
  });
});
