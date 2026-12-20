export interface Env {
  DB: D1Database;
  API_KEY?: string; // Optional: single key used only when the API_KEYS KV namespace is not bound
  API_KEYS?: KVNamespace; // For storing multiple API keys
  ASSETS: Fetcher; // For Workers Assets
}

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  meta?: {
    page?: number;
    limit?: number;
    total?: number;
    changes?: number;
    last_row_id?: number;
    /** SQL execution time reported by D1, in milliseconds */
    duration?: number;
    rows_read?: number;
    rows_written?: number;
  };
}

/** One statement of a POST /api/batch request */
export interface BatchStatement {
  sql: string;
  params?: unknown[];
}

/** Result of one statement in a batch, in request order */
export interface BatchStatementResult {
  sql: string;
  results: unknown[];
  meta: {
    changes?: number;
    last_row_id?: number;
    duration?: number;
    rows_read?: number;
    rows_written?: number;
  };
}

export interface TableInfo {
  name: string;
  type: string;
}

export interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: any;
  pk: number;
}

export interface QueryRequest {
  sql: string;
  params?: any[];
}

export type ApiKeyRole = 'admin' | 'readwrite' | 'readonly';

export interface ApiKeyData {
  key: string;
  name: string;
  description?: string;
  createdAt: string;
  /** Absent on keys created before roles existed: treated as admin */
  role?: ApiKeyRole;
  /** Tables the key may use; null or absent means all tables */
  tables?: string[] | null;
}

/** Who is calling: the authenticated key's name and permissions */
export interface AuthContext {
  name: string;
  role: ApiKeyRole;
  tables: string[] | null;
}

export interface JoinConfig {
  table: string;
  type: 'INNER' | 'LEFT' | 'RIGHT' | 'CROSS';
  on?: string;  // Join condition, e.g., "users.id = orders.user_id"
}

export interface JoinQueryRequest {
  baseTable: string;
  joins: JoinConfig[];
  select?: string[];  // Columns to select, defaults to ["*"]
  where?: string;     // WHERE clause
  groupBy?: string[]; // GROUP BY columns
  having?: string;    // HAVING clause
  orderBy?: string;   // ORDER BY clause, e.g., "created_at DESC"
  limit?: number;
  offset?: number;
  params?: any[];     // Parameters for WHERE/HAVING conditions
}

export interface IndexInfo {
  seq: number;       // Sequence number within index
  name: string;      // Index name
  unique: number;    // 1 if UNIQUE, 0 otherwise
  origin: string;    // 'c' = CREATE INDEX, 'u' = UNIQUE constraint, 'pk' = PRIMARY KEY
  partial: number;   // 1 if partial index, 0 otherwise
}

export interface IndexColumn {
  seqno: number;     // Column sequence in index
  cid: number;       // Column ID in table
  name: string;      // Column name
}

export interface CreateIndexRequest {
  indexName: string;
  columns: string[]; // Column names to index
  unique?: boolean;  // Whether to create UNIQUE index
}
