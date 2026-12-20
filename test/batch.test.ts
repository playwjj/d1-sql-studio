import { describe, it, expect } from 'vitest';
import worker from '../src/worker/index';
import { splitSqlStatements, ValidationError } from '../src/worker/security';
import type { Env, ApiKeyData } from '../src/worker/types';

describe('splitSqlStatements', () => {
  it('splits on semicolons and trims', () => {
    expect(splitSqlStatements('SELECT 1;  SELECT 2 ;\nSELECT 3')).toEqual(['SELECT 1', 'SELECT 2', 'SELECT 3']);
  });

  it('ignores semicolons in literals, identifiers and comments', () => {
    const sql = `INSERT INTO t VALUES ('a;b', 'it''s;'); SELECT "x;y" FROM [s;t] -- c; d\n; /* e; f */ SELECT 2`;
    expect(splitSqlStatements(sql)).toEqual([
      `INSERT INTO t VALUES ('a;b', 'it''s;')`,
      `SELECT "x;y" FROM [s;t] -- c; d`,
      `/* e; f */ SELECT 2`,
    ]);
  });

  it('drops empty and comment-only statements', () => {
    expect(splitSqlStatements(';;  ; -- only a comment\n; /* x */ ;SELECT 1;')).toEqual(['SELECT 1']);
    expect(splitSqlStatements('   ')).toEqual([]);
  });

  it('rejects unterminated literals', () => {
    expect(() => splitSqlStatements("SELECT 'a; SELECT 2")).toThrow(ValidationError);
  });
});

// ---------------------------------------------------------------------------
// POST /api/batch through worker.fetch
// ---------------------------------------------------------------------------

function kvWith(keys: ApiKeyData[]) {
  const store = new Map<string, string>();
  store.set('keys:list', JSON.stringify(keys.map(k => k.name)));
  for (const k of keys) {
    store.set(`name:${k.name}`, k.key);
    store.set(`key:${k.key}`, JSON.stringify(k));
  }
  return {
    async get(key: string) { return store.get(key) ?? null; },
    async put(key: string, value: string) { store.set(key, value); },
    async delete(key: string) { store.delete(key); },
  };
}

/** D1 stub whose batch() records what it was given; `failBatch` makes it throw like D1 does. */
function stubDb(failBatch = false) {
  const batches: Array<Array<{ sql: string; params: unknown[] }>> = [];
  const stmt = (sql: string, params: unknown[] = []) => ({
    sql, params,
    bind: (...p: unknown[]) => stmt(sql, p),
  });
  return {
    batches,
    prepare: (sql: string) => stmt(sql),
    batch: async (list: Array<{ sql: string; params: unknown[] }>) => {
      batches.push(list.map(s => ({ sql: s.sql, params: s.params })));
      if (failBatch) throw new Error('D1_ERROR: no such table: missing');
      return list.map((s, i) => ({
        success: true,
        results: s.sql.startsWith('SELECT') ? [{ n: i }] : [],
        meta: { changes: s.sql.startsWith('SELECT') ? 0 : 1, last_row_id: i, duration: 0.5, rows_read: 1, rows_written: 0 },
      }));
    },
  };
}

const keys: ApiKeyData[] = [
  { key: 'k-admin', name: 'admin', createdAt: '2026-01-01' },
  { key: 'k-ro', name: 'ro', createdAt: '2026-01-01', role: 'readonly', tables: null },
  { key: 'k-rw', name: 'rw', createdAt: '2026-01-01', role: 'readwrite', tables: null },
  { key: 'k-ro-users', name: 'ro-users', createdAt: '2026-01-01', role: 'readonly', tables: ['users'] },
];

function setup(failBatch = false) {
  const db = stubDb(failBatch);
  const env = {
    DB: db as unknown as D1Database,
    API_KEYS: kvWith(keys) as unknown as KVNamespace,
    ASSETS: {} as Fetcher,
  } as Env;
  const batch = async (key: string, body: unknown) => {
    const res = await worker.fetch(new Request('https://studio.test/api/batch', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }), env, {} as ExecutionContext);
    return { status: res.status, body: await res.json() as any };
  };
  return { db, batch };
}

describe('POST /api/batch', () => {
  it('runs a script as one D1 batch and returns per-statement results', async () => {
    const { db, batch } = setup();
    const res = await batch('k-admin', { sql: "INSERT INTO t(a) VALUES ('x;y'); UPDATE t SET a = 1; SELECT * FROM t;" });
    expect(res.status).toBe(200);
    expect(db.batches).toHaveLength(1);
    expect(db.batches[0].map(s => s.sql)).toEqual(["INSERT INTO t(a) VALUES ('x;y')", 'UPDATE t SET a = 1', 'SELECT * FROM t']);
    expect(res.body.data).toHaveLength(3);
    expect(res.body.data[2]).toEqual({
      sql: 'SELECT * FROM t',
      results: [{ n: 2 }],
      meta: { changes: 0, last_row_id: 2, duration: 0.5, rows_read: 1, rows_written: 0 },
    });
  });

  it('accepts a statements array with params', async () => {
    const { db, batch } = setup();
    const res = await batch('k-admin', { statements: ['DELETE FROM t', { sql: 'INSERT INTO t(a) VALUES (?)', params: [5] }] });
    expect(res.status).toBe(200);
    expect(db.batches[0]).toEqual([{ sql: 'DELETE FROM t', params: [] }, { sql: 'INSERT INTO t(a) VALUES (?)', params: [5] }]);
  });

  it('runs nothing when any statement is not allowed, and names it', async () => {
    const { db, batch } = setup();
    const res = await batch('k-admin', { sql: 'SELECT 1; DROP TABLE t; SELECT 2' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/^Statement 2:/);
    expect(db.batches).toHaveLength(0);
  });

  it('a statements entry cannot smuggle a second statement', async () => {
    const { db, batch } = setup();
    expect((await batch('k-admin', { statements: ['SELECT 1; DROP TABLE t'] })).status).toBe(400);
    expect(db.batches).toHaveLength(0);
  });

  it('applies key permissions to every statement', async () => {
    const { db, batch } = setup();
    expect((await batch('k-ro', { sql: 'SELECT 1; SELECT 2' })).status).toBe(200);
    const refused = await batch('k-ro', { sql: 'SELECT 1; DELETE FROM t' });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/^Statement 2:/);
    expect((await batch('k-rw', { sql: 'DELETE FROM t; CREATE INDEX i ON t(a)' })).status).toBe(403);
    expect((await batch('k-ro-users', { sql: 'SELECT * FROM users' })).status).toBe(403);
    expect(db.batches).toHaveLength(1);
  });

  it('reports a failed batch as rolled back', async () => {
    const { batch } = setup(true);
    const res = await batch('k-admin', { sql: 'INSERT INTO t VALUES (1); SELECT * FROM missing' });
    expect(res.status).toBe(500);
    expect(res.body.error).toContain('no such table: missing');
    expect(res.body.error).toContain('rolled back');
  });

  it.each([
    [{}],
    [{ sql: '  -- nothing\n;' }],
    [{ statements: 'SELECT 1' }],
    [{ statements: [{ query: 'SELECT 1' }] }],
    [{ statements: [{ sql: 'SELECT ?', params: 1 }] }],
    [{ statements: Array(101).fill('SELECT 1') }],
  ])('rejects bad input %j', async (body) => {
    const { db, batch } = setup();
    expect((await batch('k-admin', body)).status).toBe(400);
    expect(db.batches).toHaveLength(0);
  });
});
