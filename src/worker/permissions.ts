/**
 * API key permissions: roles and per-table access.
 *
 * Roles
 * - admin:     everything — key management, schema changes, any allowed SQL
 * - readwrite: read and change rows; no schema changes, no key management
 * - readonly:  read rows only
 *
 * Tables
 * - `tables: null` means every table. Otherwise only the listed tables are
 *   visible and usable. Admin keys always cover every table.
 *
 * Raw SQL (/api/query) cannot be reliably restricted to a set of tables, so a
 * non-admin key with a table list cannot use it. Non-admin keys without a
 * table list can: readonly keys for read-only statements, readwrite keys also
 * for INSERT / UPDATE / DELETE / REPLACE, never for index or schema changes.
 */
import { AuthContext, ApiKeyRole } from './types';
import { maskSql, validateIdentifier, ValidationError } from './security';

export const API_KEY_ROLES: ApiKeyRole[] = ['admin', 'readwrite', 'readonly'];

/** Raised when the key is valid but lacks the permission. The router maps it to HTTP 403. */
export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

/**
 * Validates and normalises the permissions given when creating a key.
 * Role defaults to admin; admin keys always get `tables: null`.
 */
export function normalizePermissions(role: unknown, tables: unknown): { role: ApiKeyRole; tables: string[] | null } {
  const normalisedRole = (role ?? 'admin') as ApiKeyRole;
  if (!API_KEY_ROLES.includes(normalisedRole)) {
    throw new ValidationError(`Invalid role: ${String(role)}. Must be one of: ${API_KEY_ROLES.join(', ')}`);
  }

  if (normalisedRole === 'admin' || tables === undefined || tables === null) {
    return { role: normalisedRole, tables: null };
  }

  if (!Array.isArray(tables) || tables.length === 0) {
    throw new ValidationError('Invalid tables: must be a non-empty array of table names, or null for all tables');
  }
  if (tables.length > 200) {
    throw new ValidationError('Invalid tables: too many tables (max 200)');
  }
  for (const table of tables) {
    validateIdentifier(table, 'table name');
  }
  // De-duplicate case-insensitively (SQLite table names are case-insensitive)
  const seen = new Set<string>();
  const unique = (tables as string[]).filter(t => {
    const key = t.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { role: normalisedRole, tables: unique };
}

export function isAdmin(ctx: AuthContext): boolean {
  return ctx.role === 'admin';
}

export function canAccessTable(ctx: AuthContext, table: string): boolean {
  if (ctx.role === 'admin' || ctx.tables === null) return true;
  const wanted = table.toLowerCase();
  return ctx.tables.some(t => t.toLowerCase() === wanted);
}

export function requireAdmin(ctx: AuthContext): void {
  if (!isAdmin(ctx)) {
    throw new ForbiddenError('This operation requires an admin API key');
  }
}

/** Requires read access (any role) or write access (admin, readwrite) to a table. */
export function requireTableAccess(ctx: AuthContext, table: string, mode: 'read' | 'write'): void {
  if (!canAccessTable(ctx, table)) {
    throw new ForbiddenError(`This API key has no access to table '${table}'`);
  }
  if (mode === 'write' && ctx.role === 'readonly') {
    throw new ForbiddenError('This API key is read-only');
  }
}

export function filterTables<T extends { name: string }>(ctx: AuthContext, tables: T[]): T[] {
  return tables.filter(t => canAccessTable(ctx, t.name));
}

/** PRAGMAs a non-admin key may run: read-only introspection. */
const READ_PRAGMAS = ['TABLE_INFO', 'TABLE_XINFO', 'TABLE_LIST', 'INDEX_LIST', 'INDEX_INFO', 'INDEX_XINFO', 'FOREIGN_KEY_LIST'];

/**
 * Keywords that mean a statement changes something. REPLACE followed by "("
 * is the replace() string function, not REPLACE INTO.
 */
const WRITE_KEYWORDS = /\b(INSERT|UPDATE|DELETE|UPSERT|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE|PRAGMA)\b|\bREPLACE\b(?!\s*\()/;

/**
 * True when a statement only reads: SELECT / WITH / VALUES / EXPLAIN with no
 * write keyword outside literals and quoted identifiers. Errs on the side of
 * refusing (an unquoted column named "update" makes it non-read-only).
 */
export function isReadOnlyStatement(sql: string): boolean {
  const masked = maskSql(sql).trim();
  const firstWord = masked.split(/[\s(]+/)[0];
  if (!['SELECT', 'WITH', 'VALUES', 'EXPLAIN'].includes(firstWord)) return false;
  return !WRITE_KEYWORDS.test(masked);
}

/**
 * Permission check for /api/query, run after validateSQLStatement().
 */
export function requireQueryPermission(ctx: AuthContext, sql: string): void {
  if (isAdmin(ctx)) return;

  if (ctx.tables !== null) {
    throw new ForbiddenError('Raw SQL is not available to API keys limited to specific tables. Use the table and join endpoints instead.');
  }

  const masked = maskSql(sql).trim();
  const words = masked.split(/[\s(]+/).filter(Boolean);

  if (words[0] === 'PRAGMA') {
    // Only introspection pragmas, and never in the "PRAGMA x = value" form
    const name = (words[1] ?? '').replace(/^[A-Z_]+\./, '');
    if (!READ_PRAGMAS.includes(name) || masked.includes('=')) {
      throw new ForbiddenError(`PRAGMA ${name || ''} is not available to non-admin API keys`.trim());
    }
    return;
  }

  if (isReadOnlyStatement(sql)) return;

  if (ctx.role === 'readonly') {
    throw new ForbiddenError('This API key is read-only: only SELECT, WITH, VALUES and EXPLAIN queries are allowed');
  }

  // readwrite: data changes only, no index or schema changes
  if (!['INSERT', 'REPLACE', 'UPDATE', 'DELETE', 'WITH'].includes(words[0])) {
    throw new ForbiddenError('Index and schema changes require an admin API key');
  }
  if (/\b(CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE|PRAGMA)\b/.test(masked)) {
    throw new ForbiddenError('Index and schema changes require an admin API key');
  }
}

/**
 * Checks the SQL built by the join endpoint. Its WHERE / ON / HAVING /
 * ORDER BY / SELECT fragments are free text, so the assembled statement is
 * checked as a whole:
 * - for every key: a single read-only statement
 * - for keys limited to tables: no subqueries, compound selects or
 *   `IN table` forms, which could read tables outside the list
 */
export function requireSafeJoinSql(ctx: AuthContext, sql: string): void {
  const masked = maskSql(sql).trim();

  if (masked.replace(/;\s*$/, '').includes(';')) {
    throw new ValidationError('Join query must be a single statement');
  }
  if (!isReadOnlyStatement(sql)) {
    throw new ValidationError('Join query may only read data');
  }

  if (!isAdmin(ctx) && ctx.tables !== null) {
    const selects = masked.match(/\bSELECT\b/g)?.length ?? 0;
    if (selects > 1 || /\b(UNION|INTERSECT|EXCEPT)\b/.test(masked)) {
      throw new ForbiddenError('Subqueries are not available to API keys limited to specific tables');
    }
    if (/\bIN\s+(?!\()/.test(masked) || /\bPRAGMA_[A-Z_]+\b/.test(masked) || /\bSQLITE_[A-Z_]+\b/.test(masked)) {
      throw new ForbiddenError('This join expression is not available to API keys limited to specific tables');
    }
  }
}
