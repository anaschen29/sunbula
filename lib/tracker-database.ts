export type SqlValue = string | number | null;

export interface QueryResult<T> {
  results: T[];
  meta: { changes: number };
}

export interface TrackerStatement {
  bind(...values: SqlValue[]): TrackerStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<QueryResult<T>>;
}

export interface TrackerDatabase {
  prepare(sql: string): TrackerStatement;
  batch<T = Record<string, unknown>>(
    statements: TrackerStatement[],
    mode?: "read" | "write",
  ): Promise<QueryResult<T>[]>;
}

export interface TrackerEnvironment {
  DB?: TrackerDatabase;
  ORGANIZER_KEY?: string;
}
