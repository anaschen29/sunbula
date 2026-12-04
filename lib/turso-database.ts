import type { Client, ResultSet } from "@libsql/client/web";
import type { QueryResult, SqlValue, TrackerDatabase, TrackerStatement } from "./tracker-database.js";

function queryResult<T>(result: ResultSet): QueryResult<T> {
  const results = result.rows.map(row =>
    Object.fromEntries(result.columns.map((column, index) => [column, row[index]])) as T
  );
  return { results, meta: { changes: result.rowsAffected } };
}

class TursoStatement implements TrackerStatement {
  constructor(readonly client: Client, readonly sql: string, readonly args: SqlValue[] = []) {}

  bind(...args: SqlValue[]) {
    return new TursoStatement(this.client, this.sql, args);
  }

  async all<T = Record<string, unknown>>() {
    return queryResult<T>(await this.client.execute({ sql: this.sql, args: this.args }));
  }

  async first<T = Record<string, unknown>>() {
    const result = await this.all<T>();
    return result.results[0] ?? null;
  }
}

export function createTrackerDatabase(client: Client): TrackerDatabase {
  return {
    prepare(sql) {
      return new TursoStatement(client, sql);
    },
    async batch<T>(statements: TrackerStatement[], mode: "read" | "write" = "write") {
      const queries = statements.map(statement => {
        if (!(statement instanceof TursoStatement) || statement.client !== client) {
          throw new Error("Each statement must use the same database as the batch.");
        }
        return { sql: statement.sql, args: statement.args };
      });
      const results = await client.batch(queries, mode);
      return results.map(queryResult<T>);
    },
  };
}
