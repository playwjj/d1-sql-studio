/**
 * Security utilities for SQL injection prevention and input validation
 */

/**
 * Valid SQL identifier pattern: alphanumeric and underscores only
 * SQLite identifiers can start with letter or underscore, followed by letters, numbers, underscores
 */
const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * SQL keywords that are reserved
 * NOTE: We allow these as identifiers because we always use quoteIdentifier()
 * to wrap them in double quotes, which makes them safe in SQLite.
 * This list is kept for reference but not used in validation.
 */
const SQL_KEYWORDS_REFERENCE = new Set([
  'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE', 'ALTER', 'TRUNCATE',
  'UNION', 'JOIN', 'WHERE', 'FROM', 'EXEC', 'EXECUTE', 'DECLARE', 'SCRIPT',
  'TABLE', 'DATABASE', 'INDEX', 'VIEW', 'TRIGGER', 'PROCEDURE', 'FUNCTION',
  'OR', 'AND', 'NOT', 'NULL', 'TRUE', 'FALSE', 'CASE', 'WHEN', 'THEN', 'ELSE',
  'BEGIN', 'END', 'TRANSACTION', 'COMMIT', 'ROLLBACK', 'GRANT', 'REVOKE'
]);

/**
 * Dangerous SQL patterns that indicate potential SQL injection
 * Note: We don't check for SQL keywords here because they are safe when quoted.
 * We only check for actual injection characters (quotes, comments, separators, etc.)
 */
const DANGEROUS_PATTERNS = [
  /--/,           // SQL comments
  /\/\*/,         // Block comments start
  /\*\//,         // Block comments end
  /;/,            // Statement separator
  /'/,            // String delimiter
  /"/,            // String delimiter
  /`/,            // Identifier delimiter
  /\\/,           // Escape character
];

/**
 * Validates a SQL identifier (table name, column name, etc.)
 * Prevents SQL injection by ensuring only safe characters
 *
 * NOTE: We allow SQL keywords (like 'update', 'delete', 'order', etc.) as identifiers
 * because we always wrap them in double quotes using quoteIdentifier().
 * SQLite supports quoted identifiers, making keywords safe to use as column/table names.
 *
 * @param identifier - The identifier to validate
 * @param type - Type of identifier for error messages
 * @throws Error if identifier is invalid
 */
export function validateIdentifier(identifier: string, type: string = 'identifier'): void {
  if (!identifier || typeof identifier !== 'string') {
    throw new ValidationError(`Invalid ${type}: must be a non-empty string`);
  }

  // Check length (SQLite max identifier length is 64KB, but we limit to reasonable size)
  if (identifier.length > 128) {
    throw new ValidationError(`Invalid ${type}: exceeds maximum length of 128 characters`);
  }

  // Check pattern - only letters, numbers, and underscores
  if (!IDENTIFIER_PATTERN.test(identifier)) {
    throw new ValidationError(`Invalid ${type}: must contain only letters, numbers, and underscores, and start with a letter or underscore`);
  }

  // SQL keywords are now ALLOWED because we use quoteIdentifier() everywhere
  // This means 'update', 'delete', 'order', 'group', etc. are valid column names

  // Check for dangerous patterns (injection attempts)
  for (const pattern of DANGEROUS_PATTERNS) {
    if (pattern.test(identifier)) {
      throw new ValidationError(`Invalid ${type}: contains potentially dangerous characters`);
    }
  }
}

/**
 * Validates multiple identifiers (e.g., column names in INSERT/UPDATE)
 *
 * @param identifiers - Array of identifiers to validate
 * @param type - Type of identifiers for error messages
 * @throws Error if any identifier is invalid
 */
export function validateIdentifiers(identifiers: string[], type: string = 'identifier'): void {
  if (!Array.isArray(identifiers) || identifiers.length === 0) {
    throw new ValidationError(`Invalid ${type}s: must be a non-empty array`);
  }

  for (const identifier of identifiers) {
    validateIdentifier(identifier, type);
  }
}

/**
 * Sanitizes a SQL identifier by wrapping it in double quotes
 * Should only be used AFTER validation
 *
 * @param identifier - The validated identifier
 * @returns Quoted identifier safe for SQL
 */
export function quoteIdentifier(identifier: string): string {
  // Even after validation, we double-quote to be extra safe
  // SQLite uses double quotes for identifiers
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Error raised for invalid client input. The router maps it to HTTP 400.
 */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** A run of SQL text: plain code, a quoted literal / identifier, or a comment. */
interface SqlSegment {
  kind: 'code' | 'quoted' | 'comment';
  start: number;
  end: number;
}

/**
 * Splits SQL into code, quoted ('...', "...", `...`, [...]) and comment
 * (-- ..., block) segments. Doubled-quote escapes are honoured.
 * @throws ValidationError on an unterminated literal, identifier or block comment
 */
function scanSql(sql: string): SqlSegment[] {
  const segments: SqlSegment[] = [];
  const n = sql.length;
  let i = 0;
  let codeStart = 0;

  const push = (kind: SqlSegment['kind'], start: number, end: number) => {
    if (codeStart < start) segments.push({ kind: 'code', start: codeStart, end: start });
    segments.push({ kind, start, end });
    codeStart = end;
  };

  while (i < n) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new ValidationError('Invalid SQL: unterminated quoted string or identifier');
        if (sql[j] === c) {
          if (sql[j + 1] === c) { j += 2; continue; }
          break;
        }
        j++;
      }
      push('quoted', i, j + 1);
      i = j + 1;
    } else if (c === '[') {
      const close = sql.indexOf(']', i + 1);
      if (close === -1) throw new ValidationError('Invalid SQL: unterminated [identifier]');
      push('quoted', i, close + 1);
      i = close + 1;
    } else if (c === '-' && sql[i + 1] === '-') {
      const newline = sql.indexOf('\n', i);
      const end = newline === -1 ? n : newline;
      push('comment', i, end);
      i = end;
    } else if (c === '/' && sql[i + 1] === '*') {
      const close = sql.indexOf('*/', i + 2);
      if (close === -1) throw new ValidationError('Invalid SQL: unterminated block comment');
      push('comment', i, close + 2);
      i = close + 2;
    } else {
      i++;
    }
  }
  if (codeStart < n) segments.push({ kind: 'code', start: codeStart, end: n });
  return segments;
}

/**
 * Returns a copy of `sql` in which string literals, quoted identifiers and
 * comments can no longer be mistaken for SQL keywords or separators:
 * - '...'  -> ''      (string literal, '' escapes honoured)
 * - "..."  -> ""      (quoted identifier, "" escapes honoured)
 * - `...`  -> ``      [ ... ] -> []
 * - -- ... and block comments -> a single space
 * The result is upper-cased so keyword checks can be case-sensitive.
 * @throws ValidationError on an unterminated literal, identifier or block comment
 */
export function maskSql(sql: string): string {
  return scanSql(sql).map(seg => {
    if (seg.kind === 'code') return sql.slice(seg.start, seg.end);
    if (seg.kind === 'comment') return ' ';
    const open = sql[seg.start];
    return open === '[' ? '[]' : open + open;
  }).join('').toUpperCase();
}

/**
 * Splits a script into statements at semicolons outside literals, quoted
 * identifiers and comments. Statements that hold only whitespace or comments
 * are dropped; the rest are returned trimmed, without their trailing ';'.
 * @throws ValidationError on an unterminated literal, identifier or block comment
 */
export function splitSqlStatements(sql: string): string[] {
  const cuts: number[] = [];
  for (const seg of scanSql(sql)) {
    if (seg.kind !== 'code') continue;
    for (let i = seg.start; i < seg.end; i++) {
      if (sql[i] === ';') cuts.push(i);
    }
  }

  const statements: string[] = [];
  let start = 0;
  for (const cut of [...cuts, sql.length]) {
    const piece = sql.slice(start, cut).trim();
    if (piece && maskSql(piece).trim()) statements.push(piece);
    start = cut + 1;
  }
  return statements;
}

/** Throws if the masked SQL holds more than one statement (a trailing ';' is fine). */
function assertSingleStatement(masked: string): void {
  const body = masked.trim().replace(/;\s*$/, '');
  if (body.includes(';')) {
    throw new ValidationError('SQL statement not allowed: multiple statements detected. Only single queries are permitted.');
  }
}

/** Statement types /api/query accepts (first keyword). */
const ALLOWED_SQL_STATEMENTS = ['SELECT', 'WITH', 'VALUES', 'EXPLAIN', 'PRAGMA', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE', 'CREATE', 'DROP'];

/** Patterns blocked anywhere in a /api/query statement (checked on masked SQL). */
const BLOCKED_PATTERNS: Array<[RegExp, string]> = [
  [/\bALTER\b/, "contains dangerous keyword 'ALTER'"],
  [/\bATTACH\b/, "contains dangerous keyword 'ATTACH'"],
  [/\bDETACH\b/, "contains dangerous keyword 'DETACH'"],
  [/\bVACUUM\b/, "contains dangerous keyword 'VACUUM'"],
  [/\b(CREATE|DROP)\s+((TEMP|TEMPORARY|VIRTUAL)\s+)?(TABLE|VIEW|TRIGGER|DATABASE)\b/, 'CREATE/DROP of tables, views or triggers is not permitted. Use the UI or API for table/view management.'],
];

/**
 * Validates a SQL statement for /api/query.
 * Allows: SELECT, WITH (CTE), VALUES, EXPLAIN, PRAGMA, INSERT, REPLACE, UPDATE, DELETE,
 *         CREATE [UNIQUE] INDEX, DROP INDEX
 * Blocks: CREATE/DROP TABLE|VIEW|TRIGGER, ALTER, ATTACH, DETACH, VACUUM, multiple statements
 *
 * Keyword checks run on masked SQL, so string literals such as 'a;b' or '--'
 * and quoted identifiers such as "alter" are not mistaken for SQL.
 *
 * @throws ValidationError if SQL is not allowed
 */
export function validateSQLStatement(sql: string): void {
  if (!sql || typeof sql !== 'string') {
    throw new ValidationError('Invalid SQL: must be a non-empty string');
  }

  const masked = maskSql(sql);
  const words = masked.trim().split(/[\s(]+/).filter(Boolean);
  const firstWord = words[0] ?? '';

  if (!ALLOWED_SQL_STATEMENTS.includes(firstWord)) {
    throw new ValidationError(`SQL statement not allowed: only SELECT, WITH, VALUES, EXPLAIN, PRAGMA, INSERT, REPLACE, UPDATE, DELETE, CREATE INDEX, DROP INDEX queries are permitted. Received: ${firstWord || '(empty)'}`);
  }

  if (firstWord === 'CREATE') {
    const isIndex = words[1] === 'INDEX' || (words[1] === 'UNIQUE' && words[2] === 'INDEX');
    if (!isIndex) {
      throw new ValidationError('SQL statement not allowed: only CREATE INDEX and CREATE UNIQUE INDEX are permitted. Use the UI or API for other schema changes.');
    }
  }

  if (firstWord === 'DROP' && words[1] !== 'INDEX') {
    throw new ValidationError('SQL statement not allowed: only DROP INDEX is permitted. Use the UI or API for other schema changes.');
  }

  for (const [pattern, message] of BLOCKED_PATTERNS) {
    if (pattern.test(masked)) {
      throw new ValidationError(`SQL statement not allowed: ${message}`);
    }
  }

  assertSingleStatement(masked);
}

/**
 * Validates a statement for POST /api/tables: a single CREATE TABLE.
 * @throws ValidationError if SQL is not allowed
 */
export function validateCreateTableStatement(sql: string): void {
  if (!sql || typeof sql !== 'string') {
    throw new ValidationError('Invalid SQL: must be a non-empty string');
  }

  const masked = maskSql(sql);
  if (!/^\s*CREATE\s+TABLE\b/.test(masked)) {
    throw new ValidationError('Only CREATE TABLE statements are allowed');
  }

  assertSingleStatement(masked);

  // ON DELETE / ON UPDATE actions are legitimate FOREIGN KEY syntax
  const withoutFkActions = masked
    .replace(/\bON\s+(DELETE|UPDATE)\s+(CASCADE|RESTRICT|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)\b/g, '');

  for (const keyword of ['DROP', 'DELETE', 'INSERT', 'UPDATE', 'ALTER', 'ATTACH', 'DETACH']) {
    if (new RegExp(`\\b${keyword}\\b`).test(withoutFkActions)) {
      throw new ValidationError(`CREATE TABLE statement cannot contain SQL command: ${keyword}`);
    }
  }
}

/**
 * Validates a column type for ALTER TABLE ADD COLUMN.
 * Accepts a SQLite storage class, optionally with a size, e.g. TEXT, NUMERIC(10,2).
 * @returns the normalised (upper-case, trimmed) type
 */
export function validateColumnType(columnType: string): string {
  const normalised = typeof columnType === 'string' ? columnType.trim().toUpperCase() : '';
  if (!/^(INTEGER|TEXT|REAL|BLOB|NUMERIC)(\s*\(\s*\d+\s*(,\s*\d+\s*)?\))?$/.test(normalised)) {
    throw new ValidationError(`Invalid column type: ${columnType}. Must be one of: INTEGER, TEXT, REAL, BLOB, NUMERIC`);
  }
  return normalised;
}

/**
 * Validates column constraints for ALTER TABLE ADD COLUMN against a small grammar,
 * so the text cannot carry other SQL. Accepted clauses, in any order:
 *   NOT NULL | NULL | UNIQUE
 *   DEFAULT <number | 'string' | NULL | TRUE | FALSE | CURRENT_TIMESTAMP | CURRENT_DATE | CURRENT_TIME>
 *   COLLATE BINARY | NOCASE | RTRIM
 *   REFERENCES table [(column)] [ON DELETE|UPDATE action]...
 * @returns the constraints, trimmed ('' when none)
 */
export function validateColumnConstraints(constraints?: string): string {
  if (constraints === undefined || constraints === null) return '';
  if (typeof constraints !== 'string') {
    throw new ValidationError('Invalid constraints: must be a string');
  }
  const text = constraints.trim();
  if (!text) return '';
  if (text.length > 500) {
    throw new ValidationError('Invalid constraints: too long');
  }

  // Tokenise: string literal | number | word | ( | ) | ,
  const tokens: string[] = [];
  const tokenRe = /\s*('(?:[^']|'')*'|[-+]?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|[(),])/y;
  let pos = 0;
  while (pos < text.length) {
    tokenRe.lastIndex = pos;
    const m = tokenRe.exec(text);
    if (!m) {
      if (/^\s*$/.test(text.slice(pos))) break;
      throw new ValidationError(`Invalid constraints: unexpected input near "${text.slice(pos).trim().slice(0, 20)}"`);
    }
    tokens.push(m[1]);
    pos = tokenRe.lastIndex;
  }

  const fail = (msg: string): never => { throw new ValidationError(`Invalid constraints: ${msg}`); };
  let i = 0;
  const peek = () => tokens[i]?.toUpperCase();
  const next = () => tokens[i++];
  const expect = (word: string) => { if (peek() !== word) fail(`expected ${word}`); i++; };
  const isIdent = (t?: string) => !!t && IDENTIFIER_PATTERN.test(t);

  while (i < tokens.length) {
    const word = peek();
    if (word === 'NOT') {
      i++; expect('NULL');
    } else if (word === 'NULL' || word === 'UNIQUE') {
      i++;
    } else if (word === 'DEFAULT') {
      i++;
      const value = next();
      if (value === undefined) fail('DEFAULT needs a value');
      const upper = value.toUpperCase();
      const ok = /^'(?:[^']|'')*'$/.test(value)
        || /^[-+]?\d+(?:\.\d+)?$/.test(value)
        || ['NULL', 'TRUE', 'FALSE', 'CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME'].includes(upper);
      if (!ok) fail(`unsupported DEFAULT value ${value}`);
    } else if (word === 'COLLATE') {
      i++;
      if (!['BINARY', 'NOCASE', 'RTRIM'].includes(peek() ?? '')) fail('COLLATE must be BINARY, NOCASE or RTRIM');
      i++;
    } else if (word === 'REFERENCES') {
      i++;
      if (!isIdent(tokens[i])) fail('REFERENCES needs a table name');
      i++;
      if (tokens[i] === '(') {
        i++;
        if (!isIdent(tokens[i])) fail('REFERENCES needs a column name');
        i++;
        expect(')');
      }
      while (peek() === 'ON') {
        i++;
        if (peek() !== 'DELETE' && peek() !== 'UPDATE') fail('expected DELETE or UPDATE after ON');
        i++;
        const action = peek();
        if (action === 'CASCADE' || action === 'RESTRICT') { i++; }
        else if (action === 'SET') { i++; if (peek() !== 'NULL' && peek() !== 'DEFAULT') fail('expected NULL or DEFAULT after SET'); i++; }
        else if (action === 'NO') { i++; expect('ACTION'); }
        else fail('unsupported ON DELETE/UPDATE action');
      }
    } else {
      fail(`unsupported clause ${tokens[i]}`);
    }
  }

  return text;
}

/**
 * Validates data for INSERT/UPDATE operations
 *
 * @param data - The data object to validate
 * @throws Error if data is invalid
 */
export function validateRowData(data: Record<string, any>): void {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError('Invalid data: must be an object');
  }

  const keys = Object.keys(data);
  if (keys.length === 0) {
    throw new ValidationError('Invalid data: must contain at least one field');
  }

  // Validate column names
  validateIdentifiers(keys, 'column name');

  // Validate that we don't have too many columns (prevent DoS)
  if (keys.length > 100) {
    throw new ValidationError('Invalid data: too many columns (max 100)');
  }
}

/**
 * Validates pagination parameters
 *
 * @param page - Page number
 * @param limit - Items per page
 * @returns Validated and sanitized pagination params
 */
export function validatePagination(page: number, limit: number): { page: number; limit: number } {
  const validatedPage = Math.max(1, Math.floor(page || 1));
  const validatedLimit = Math.min(1000, Math.max(1, Math.floor(limit || 50)));

  return { page: validatedPage, limit: validatedLimit };
}
