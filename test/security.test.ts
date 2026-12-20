import { describe, it, expect } from 'vitest';
import {
  maskSql,
  validateSQLStatement,
  validateCreateTableStatement,
  validateColumnType,
  validateColumnConstraints,
  validateIdentifier,
  ValidationError,
} from '../src/worker/security';

describe('maskSql', () => {
  it('blanks string literals, quoted identifiers and comments', () => {
    expect(maskSql(`select 'a;b', "x;y", \`z\`, [w] -- c;\n/* d; */ 1`))
      .toBe(`SELECT '', "", \`\`, []  \n  1`);
  });

  it('honours doubled-quote escapes', () => {
    expect(maskSql(`'it''s; drop'`)).toBe(`''`);
  });

  it.each([`'open`, `"open`, '`open', '[open', '/* open'])('rejects unterminated %s', (sql) => {
    expect(() => maskSql(sql)).toThrow(ValidationError);
  });
});

describe('validateSQLStatement', () => {
  it.each([
    'SELECT * FROM t',
    'select 1;',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    'EXPLAIN QUERY PLAN SELECT * FROM t',
    'VALUES (1), (2)',
    'PRAGMA table_info(t)',
    "SELECT * FROM t WHERE note = 'a;b'",
    "SELECT '--' AS x",
    '-- leading comment\nSELECT 1',
    'SELECT "alter", "drop table" FROM t',
    "INSERT INTO t(a) VALUES ('it''s; DROP TABLE t')",
    'REPLACE INTO t VALUES (1)',
    'UPDATE t SET a = 1 WHERE id = 2',
    'DELETE FROM t WHERE id = 1',
    'CREATE INDEX i ON t(a)',
    'CREATE UNIQUE INDEX IF NOT EXISTS i ON t(a)',
    'DROP INDEX i',
  ])('allows %s', (sql) => {
    expect(() => validateSQLStatement(sql)).not.toThrow();
  });

  it.each([
    '',
    'DROP TABLE t',
    'DROP VIEW v',
    'CREATE TABLE x(a)',
    'CREATE TEMP TABLE x(a)',
    'CREATE VIRTUAL TABLE x USING fts5(a)',
    'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END',
    'CREATE VIEW v AS SELECT 1',
    'ALTER TABLE t ADD c',
    "ATTACH 'x' AS y",
    'VACUUM',
    'SELECT 1; DROP TABLE t',
    'SELECT 1 /* ; */ ; DROP INDEX i',
    'CREATE INDEX i ON t(a); DROP TABLE t',
    'WITH x AS (SELECT 1) SELECT 1; DELETE FROM t',
    "SELECT 'unterminated; DROP TABLE t",
    'EXPLAIN DROP TABLE t',
  ])('blocks %s', (sql) => {
    expect(() => validateSQLStatement(sql)).toThrow(ValidationError);
  });
});

describe('validateCreateTableStatement', () => {
  it.each([
    'CREATE TABLE t (id INTEGER PRIMARY KEY, "update" TEXT, p INTEGER REFERENCES u(id) ON DELETE CASCADE ON UPDATE SET NULL)',
    "create table t(a text default 'x;y');",
    'CREATE TABLE IF NOT EXISTS t (a TEXT) -- trailing comment',
  ])('allows %s', (sql) => {
    expect(() => validateCreateTableStatement(sql)).not.toThrow();
  });

  it.each([
    '',
    'CREATE INDEX i ON t(a)',
    'CREATE TABLE t(a); DROP TABLE u',
    'CREATE TABLE t(a) -- x\n; DELETE FROM u',
    'CREATE TABLE t(a TEXT DEFAULT (DELETE))',
  ])('blocks %s', (sql) => {
    expect(() => validateCreateTableStatement(sql)).toThrow(ValidationError);
  });
});

describe('validateColumnType', () => {
  it.each([['TEXT', 'TEXT'], ['integer', 'INTEGER'], [' NUMERIC(10, 2) ', 'NUMERIC(10, 2)']])('accepts %s', (input, out) => {
    expect(validateColumnType(input)).toBe(out);
  });

  it.each(['TEXT; DROP TABLE t', 'TEXTX', 'VARCHAR(10)', 'INTEGER PRIMARY KEY', ''])('rejects %s', (input) => {
    expect(() => validateColumnType(input)).toThrow(ValidationError);
  });
});

describe('validateColumnConstraints', () => {
  it.each([
    undefined,
    '',
    "NOT NULL DEFAULT ''",
    'DEFAULT 0',
    'default -1.5 not null',
    'DEFAULT CURRENT_TIMESTAMP',
    "DEFAULT 'it''s'",
    'COLLATE NOCASE',
    'REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION',
    'REFERENCES users',
  ])('accepts %s', (input) => {
    expect(() => validateColumnConstraints(input)).not.toThrow();
  });

  it.each([
    '; DROP TABLE t',
    'DEFAULT (1); DROP TABLE t',
    "DEFAULT 'x' , y TEXT",
    'CHECK (1)',
    'DEFAULT x',
    'DEFAULT',
    'NOT',
    'COLLATE evil',
    'REFERENCES t(id) ON DELETE DROP',
    "DEFAULT 'unterminated",
  ])('rejects %s', (input) => {
    expect(() => validateColumnConstraints(input)).toThrow(ValidationError);
  });
});

describe('validateIdentifier', () => {
  it.each(['users', '_x1', 'order'])('accepts %s', (id) => {
    expect(() => validateIdentifier(id)).not.toThrow();
  });

  it.each(['', '1abc', 'a-b', 'a"b', 'a;b', 'x'.repeat(129)])('rejects %s', (id) => {
    expect(() => validateIdentifier(id)).toThrow(ValidationError);
  });
});
