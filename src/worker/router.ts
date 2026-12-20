import { Env, ApiResponse, JoinQueryRequest, CreateIndexRequest, AuthContext, BatchStatement, BatchStatementResult } from './types';
import { ForbiddenError, requireAdmin, requireTableAccess, requireQueryPermission, requireSafeJoinSql, filterTables } from './permissions';
import { D1Manager } from './db';
import { createApiKey, listApiKeys, deleteApiKey, hasAnyApiKeys } from './apikeys';
import { validateSQLStatement, validateCreateTableStatement, splitSqlStatements, ValidationError } from './security';
import { safeJsonStringify } from './utils';

/** Most statements one POST /api/batch may run */
const MAX_BATCH_STATEMENTS = 100;

/** The D1 result metadata the API reports */
function resultMeta(meta?: Partial<D1Meta>) {
  return {
    changes: meta?.changes,
    last_row_id: meta?.last_row_id,
    duration: meta?.duration,
    rows_read: meta?.rows_read,
    rows_written: meta?.rows_written,
  };
}

export class Router {
  private dbManager: D1Manager;

  /**
   * @param auth - the caller; null only for GET /api/keys/status and for
   *               first-time setup (POST /api/keys while no key exists)
   */
  constructor(private env: Env, private auth: AuthContext | null) {
    // Check if D1 database is bound
    if (!env.DB) {
      throw new Error('DATABASE_NOT_BOUND');
    }
    this.dbManager = new D1Manager(env.DB);
  }

  /** The authenticated caller; index.ts guarantees one on every route but the two above */
  private get ctx(): AuthContext {
    if (!this.auth) throw new ForbiddenError('Authentication required');
    return this.auth;
  }

  async route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const segment = (i: number) => decodeURIComponent(path.split('/')[i]);

    try {
      // API Key Management Routes
      if (method === 'GET' && path === '/api/keys/status') {
        return await this.checkKeysStatus();
      }

      if (method === 'GET' && path === '/api/keys/me') {
        return this.jsonResponse({ success: true, data: this.ctx });
      }

      if (method === 'POST' && path === '/api/keys') {
        return await this.createKey(request);
      }

      if (method === 'GET' && path === '/api/keys') {
        requireAdmin(this.ctx);
        return await this.listKeys();
      }

      if (method === 'DELETE' && path.match(/^\/api\/keys\/[^/]+$/)) {
        requireAdmin(this.ctx);
        return await this.deleteKey(segment(3));
      }

      // Database Routes
      if (method === 'GET' && path === '/api/tables') {
        return await this.listTables();
      }

      if (method === 'GET' && path.match(/^\/api\/tables\/[^/]+\/schema$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'read');
        return await this.getTableSchema(tableName);
      }

      if (method === 'POST' && path === '/api/query') {
        return await this.executeQuery(request);
      }

      if (method === 'POST' && path === '/api/batch') {
        return await this.executeBatch(request);
      }

      if (method === 'POST' && path === '/api/join') {
        return await this.executeJoinQuery(request);
      }

      if (method === 'POST' && path === '/api/tables') {
        requireAdmin(this.ctx);
        return await this.createTable(request);
      }

      if (method === 'DELETE' && path.match(/^\/api\/tables\/[^/]+$/)) {
        requireAdmin(this.ctx);
        return await this.dropTable(segment(3));
      }

      if (method === 'GET' && path.match(/^\/api\/tables\/[^/]+\/rows$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'read');
        const field = url.searchParams.get('field');
        const value = url.searchParams.get('value');

        // If field and value are provided, query by custom field
        if (field && value) {
          return await this.getRowByField(tableName, field, value);
        }

        // Otherwise, return paginated list
        const page = parseInt(url.searchParams.get('page') || '1');
        const limit = parseInt(url.searchParams.get('limit') || '50');
        const sortBy = url.searchParams.get('sortBy') || undefined;
        const sortOrder = (url.searchParams.get('sortOrder') || 'asc') as 'asc' | 'desc';
        const search = url.searchParams.get('search') || undefined;
        const sort = url.searchParams.get('sort') || undefined;  // Multi-field sort parameter
        return await this.getTableData(tableName, page, limit, sortBy, sortOrder, search, sort);
      }

      if (method === 'GET' && path.match(/^\/api\/tables\/[^/]+\/rows\/[^/]+$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'read');
        return await this.getRow(tableName, segment(5));
      }

      if (method === 'POST' && path.match(/^\/api\/tables\/[^/]+\/rows$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'write');
        return await this.insertRow(request, tableName);
      }

      if (method === 'PUT' && path.match(/^\/api\/tables\/[^/]+\/rows\/[^/]+$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'write');
        return await this.updateRow(request, tableName, segment(5));
      }

      if (method === 'DELETE' && path.match(/^\/api\/tables\/[^/]+\/rows\/[^/]+$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'write');
        return await this.deleteRow(tableName, segment(5));
      }

      // Table schema modification routes (admin only)
      if (method === 'POST' && path.match(/^\/api\/tables\/[^/]+\/columns$/)) {
        requireAdmin(this.ctx);
        return await this.addColumn(request, segment(3));
      }

      if (method === 'DELETE' && path.match(/^\/api\/tables\/[^/]+\/columns\/[^/]+$/)) {
        requireAdmin(this.ctx);
        return await this.dropColumn(segment(3), segment(5));
      }

      if (method === 'PUT' && path.match(/^\/api\/tables\/[^/]+\/columns\/[^/]+$/)) {
        requireAdmin(this.ctx);
        return await this.renameColumn(request, segment(3), segment(5));
      }

      if (method === 'PUT' && path.match(/^\/api\/tables\/[^/]+\/rename$/)) {
        requireAdmin(this.ctx);
        return await this.renameTable(request, segment(3));
      }

      // Index management routes
      if (method === 'GET' && path.match(/^\/api\/tables\/[^/]+\/indexes$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'read');
        return await this.listIndexes(tableName);
      }

      if (method === 'GET' && path.match(/^\/api\/tables\/[^/]+\/indexes\/[^/]+\/columns$/)) {
        const tableName = segment(3);
        requireTableAccess(this.ctx, tableName, 'read');
        return await this.getIndexColumns(tableName, segment(5));
      }

      if (method === 'POST' && path.match(/^\/api\/tables\/[^/]+\/indexes$/)) {
        requireAdmin(this.ctx);
        return await this.createIndex(request, segment(3));
      }

      if (method === 'DELETE' && path.match(/^\/api\/tables\/[^/]+\/indexes\/[^/]+$/)) {
        requireAdmin(this.ctx);
        return await this.dropIndex(segment(5));
      }

      return this.jsonResponse({ success: false, error: 'Not found' }, 404);
    } catch (error: any) {
      // Bad client input (validation failures, malformed JSON bodies) is a 400,
      // a valid key without the needed permission a 403
      const status = error instanceof ForbiddenError ? 403
        : error instanceof ValidationError || error instanceof SyntaxError ? 400
        : 500;
      return this.jsonResponse({ success: false, error: error.message }, status);
    }
  }

  private async listTables(): Promise<Response> {
    const tables = await this.dbManager.listTables();
    return this.jsonResponse({ success: true, data: filterTables(this.ctx, tables) });
  }

  private async getTableSchema(tableName: string): Promise<Response> {
    const schema = await this.dbManager.getTableSchema(tableName);
    return this.jsonResponse({ success: true, data: schema });
  }

  private async executeQuery(request: Request): Promise<Response> {
    const body = await request.json<{ sql: string; params?: any[] }>();

    // SECURITY: Validate SQL to allow data operations (SELECT, INSERT, UPDATE, DELETE, PRAGMA)
    // and index management (CREATE INDEX, DROP INDEX)
    // Still blocks dangerous schema changes (CREATE TABLE, DROP TABLE, ALTER, TRUNCATE)
    validateSQLStatement(body.sql);
    requireQueryPermission(this.ctx, body.sql);

    const d1Result = await this.dbManager.executeQuery(body.sql, body.params);
    return this.jsonResponse({
      success: true,
      data: d1Result.results,
      meta: resultMeta(d1Result.meta),
    });
  }

  /**
   * POST /api/batch — runs several statements as one transaction.
   * Body: { sql: "stmt; stmt; ..." } (split on ';' outside literals and comments)
   *   or  { statements: [ "stmt" | { sql, params? }, ... ] }
   * Every statement is checked like /api/query before anything runs. If one
   * fails while running, D1 rolls the whole batch back.
   */
  private async executeBatch(request: Request): Promise<Response> {
    const body = await request.json<{ sql?: unknown; statements?: unknown }>();

    let statements: BatchStatement[];
    if (body?.statements !== undefined) {
      if (!Array.isArray(body.statements)) {
        throw new ValidationError('Invalid statements: must be an array');
      }
      statements = body.statements.map((item: unknown, i: number) => {
        if (typeof item === 'string') return { sql: item };
        const stmt = item as { sql?: unknown; params?: unknown };
        if (!stmt || typeof stmt.sql !== 'string') {
          throw new ValidationError(`Invalid statement ${i + 1}: expected a string or { sql, params? }`);
        }
        if (stmt.params !== undefined && !Array.isArray(stmt.params)) {
          throw new ValidationError(`Invalid statement ${i + 1}: params must be an array`);
        }
        return { sql: stmt.sql, params: stmt.params as unknown[] | undefined };
      });
    } else if (typeof body?.sql === 'string') {
      statements = splitSqlStatements(body.sql).map(sql => ({ sql }));
    } else {
      throw new ValidationError('Provide sql (a script) or statements (an array)');
    }

    if (statements.length === 0) {
      throw new ValidationError('No SQL statements to run');
    }
    if (statements.length > MAX_BATCH_STATEMENTS) {
      throw new ValidationError(`Too many statements: ${statements.length} (max ${MAX_BATCH_STATEMENTS})`);
    }

    // Check everything before running anything
    statements.forEach(({ sql }, i) => {
      try {
        validateSQLStatement(sql);
        requireQueryPermission(this.ctx, sql);
      } catch (error: any) {
        if (statements.length > 1) error.message = `Statement ${i + 1}: ${error.message}`;
        throw error;
      }
    });

    let d1Results: D1Result[];
    try {
      d1Results = await this.dbManager.executeBatch(statements);
    } catch (error: any) {
      throw new Error(`${error.message} — the batch was rolled back, no statement was applied`);
    }

    const data: BatchStatementResult[] = d1Results.map((r, i) => ({
      sql: statements[i].sql,
      results: r.results ?? [],
      meta: resultMeta(r.meta),
    }));
    return this.jsonResponse({ success: true, data });
  }

  private async executeJoinQuery(request: Request): Promise<Response> {
    const body = await request.json<JoinQueryRequest>();

    // Every table named in the join must be readable by this key; the SQL the
    // join builds is checked before it runs (see requireSafeJoinSql)
    const ctx = this.ctx;
    requireTableAccess(ctx, body?.baseTable ?? '', 'read');
    for (const join of Array.isArray(body?.joins) ? body.joins : []) {
      requireTableAccess(ctx, join?.table ?? '', 'read');
    }

    const result = await this.dbManager.executeJoinQuery(body, sql => requireSafeJoinSql(ctx, sql));
    return this.jsonResponse({ success: true, data: result });
  }

  private async createTable(request: Request): Promise<Response> {
    const body = await request.json<{ sql: string }>();

    // SECURITY: only a single CREATE TABLE statement is accepted
    validateCreateTableStatement(body.sql);

    const result = await this.dbManager.createTable(body.sql);

    return this.jsonResponse({ success: true, data: result });
  }

  private async dropTable(tableName: string): Promise<Response> {
    const result = await this.dbManager.dropTable(tableName);

    return this.jsonResponse({ success: true, data: result });
  }

  private async getTableData(
    tableName: string,
    page: number,
    limit: number,
    sortBy?: string,
    sortOrder: 'asc' | 'desc' = 'asc',
    search?: string,
    sort?: string
  ): Promise<Response> {
    const result = await this.dbManager.getTableData(tableName, page, limit, sortBy, sortOrder, search, sort);
    return this.jsonResponse({
      success: true,
      data: result.data,
      meta: {
        page: result.page,
        limit: result.limit,
        total: result.total
      }
    });
  }

  private async getRow(tableName: string, id: string): Promise<Response> {
    const row = await this.dbManager.getRow(tableName, id);
    return this.jsonResponse({ success: true, data: row });
  }

  private async getRowByField(tableName: string, field: string, value: string): Promise<Response> {
    const row = await this.dbManager.getRowByField(tableName, field, value);
    if (!row) {
      return this.jsonResponse({ success: false, error: 'Row not found' }, 404);
    }
    return this.jsonResponse({ success: true, data: row });
  }

  private async insertRow(request: Request, tableName: string): Promise<Response> {
    const data = await request.json<Record<string, any>>();
    const result = await this.dbManager.insertRow(tableName, data);
    return this.jsonResponse({ success: true, data: result });
  }

  private async updateRow(request: Request, tableName: string, id: string): Promise<Response> {
    const data = await request.json<Record<string, any>>();
    const result = await this.dbManager.updateRow(tableName, id, data);
    return this.jsonResponse({ success: true, data: result });
  }

  private async deleteRow(tableName: string, id: string): Promise<Response> {
    const result = await this.dbManager.deleteRow(tableName, id);
    return this.jsonResponse({ success: true, data: result });
  }

  // API Key Management Methods
  private async checkKeysStatus(): Promise<Response> {
    const hasKeys = await hasAnyApiKeys(this.env);
    return this.jsonResponse({ success: true, data: { hasKeys } });
  }

  private async createKey(request: Request): Promise<Response> {
    const body = await request.json<{ name: string; description?: string; role?: unknown; tables?: unknown }>();

    // index.ts lets this through without a key only for first-time setup;
    // otherwise an admin key is required
    if (this.auth) {
      requireAdmin(this.auth);
    }

    if (!body?.name || typeof body.name !== 'string' || !body.name.trim()) {
      return this.jsonResponse({ success: false, error: 'Key name is required' }, 400);
    }

    // The first key is always an admin key, whatever was asked for
    const role = this.auth ? body.role : 'admin';
    const tables = this.auth ? body.tables : null;

    const keyData = await createApiKey(this.env, body.name, body.description, role, tables);
    return this.jsonResponse({ success: true, data: keyData });
  }

  private async listKeys(): Promise<Response> {
    const keys = await listApiKeys(this.env);
    return this.jsonResponse({ success: true, data: keys });
  }

  private async deleteKey(name: string): Promise<Response> {
    await deleteApiKey(this.env, name);
    return this.jsonResponse({ success: true });
  }

  // Table schema modification methods
  private async addColumn(request: Request, tableName: string): Promise<Response> {
    const body = await request.json<{ columnName: string; columnType: string; constraints?: string }>();

    if (!body.columnName || !body.columnType) {
      return this.jsonResponse({ success: false, error: 'Column name and type are required' }, 400);
    }

    const result = await this.dbManager.addColumn(tableName, body.columnName, body.columnType, body.constraints);

    return this.jsonResponse({ success: true, data: result });
  }

  private async dropColumn(tableName: string, columnName: string): Promise<Response> {
    const result = await this.dbManager.dropColumn(tableName, columnName);

    return this.jsonResponse({ success: true, data: result });
  }

  private async renameColumn(request: Request, tableName: string, oldColumnName: string): Promise<Response> {
    const body = await request.json<{ newColumnName: string }>();

    if (!body.newColumnName) {
      return this.jsonResponse({ success: false, error: 'New column name is required' }, 400);
    }

    const result = await this.dbManager.renameColumn(tableName, oldColumnName, body.newColumnName);

    return this.jsonResponse({ success: true, data: result });
  }

  private async renameTable(request: Request, tableName: string): Promise<Response> {
    const body = await request.json<{ newTableName: string }>();

    if (!body.newTableName) {
      return this.jsonResponse({ success: false, error: 'New table name is required' }, 400);
    }

    const result = await this.dbManager.renameTable(tableName, body.newTableName);
    return this.jsonResponse({ success: true, data: result });
  }

  // Index management methods
  private async listIndexes(tableName: string): Promise<Response> {
    const indexes = await this.dbManager.listIndexes(tableName);
    return this.jsonResponse({ success: true, data: indexes });
  }

  private async getIndexColumns(tableName: string, indexName: string): Promise<Response> {
    // The index must belong to the table in the path, so access to one table
    // cannot be used to read the column layout of another
    const indexes = await this.dbManager.listIndexes(tableName);
    if (!indexes.some(i => i.name.toLowerCase() === indexName.toLowerCase())) {
      return this.jsonResponse({ success: false, error: `Index '${indexName}' not found on table '${tableName}'` }, 404);
    }
    const columns = await this.dbManager.getIndexColumns(indexName);
    return this.jsonResponse({ success: true, data: columns });
  }

  private async createIndex(request: Request, tableName: string): Promise<Response> {
    const body = await request.json<CreateIndexRequest>();

    if (!body.indexName) {
      return this.jsonResponse({ success: false, error: 'Index name is required' }, 400);
    }

    if (!body.columns || body.columns.length === 0) {
      return this.jsonResponse({ success: false, error: 'At least one column is required' }, 400);
    }

    const result = await this.dbManager.createIndex(tableName, body);
    return this.jsonResponse({ success: true, data: result });
  }

  private async dropIndex(indexName: string): Promise<Response> {
    const result = await this.dbManager.dropIndex(indexName);
    return this.jsonResponse({ success: true, data: result });
  }

  private jsonResponse<T>(data: ApiResponse<T>, status: number = 200): Response {
    return new Response(safeJsonStringify(data), {
      status,
      headers: {
        'Content-Type': 'application/json',
        // Every API response depends on the caller's API key and on live data:
        // never let browsers or shared caches store it
        'Cache-Control': 'no-store',
      },
    });
  }
}
