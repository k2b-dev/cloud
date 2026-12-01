import { CodeBridgeRefusal } from "@k2b/cloud/api";
import { CODE_DATABASE_LIMITS, type CodeDatabaseRequest } from "@k2b/cloud/code";
import { type RsqlConnection, type RsqlResult, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { z } from "zod";
import { codeDatabaseStream } from "./database-stream";

export const CODE_RSQL_BUDGETS = {
  statementMs: CODE_DATABASE_LIMITS.statementMs,
  resultBytes: CODE_DATABASE_LIMITS.resultBytes,
  exportMs: 120000,
};
export type CodeDatabaseClient = {
  create(namespace: string, bytes: number, timeoutMs: number): Promise<void>;
  configure(namespace: string, bytes: number, timeoutMs: number): Promise<void>;
  execute(namespace: string, request: CodeDatabaseRequest): Promise<unknown>;
  size(namespace: string): Promise<number>;
  remove(namespace: string): Promise<void>;
  export(namespace: string, maximum: number): Promise<Response>;
};
const refuse = (code: string): never => {
  throw new CodeBridgeRefusal(code);
};
export function codeRsqlResult<T>(result: RsqlResult<T>): T {
  if (result.ok) return result.data;
  const code = result.error.error.toLowerCase();
  if (code === "database_busy" || (code === "conflict" && result.error.message === "namespace name is busy; retry shortly"))
    return refuse("code_db_unavailable");
  if (["quota_exceeded", "database_full"].includes(code)) return refuse("code_db_full");
  if (["sql_timeout", "query_timeout", "statement_timeout", "timeout"].includes(code)) return refuse("code_db_timeout");
  if (code === "sql_limit_exceeded") return refuse("code_db_limit");
  if (result.status === 401 || result.status === 403 || result.status === 404 || result.status >= 500) return refuse("code_db_unavailable");
  return refuse("code_db_sql");
}
/** Code adapts an opaque platform connection; credentials never enter Core's adapter or the bundle. */
export function createCodeDatabaseClient(connection: RsqlConnection, signal?: AbortSignal): CodeDatabaseClient {
  let bound: { objectId: string; value: ReturnType<typeof connection.database> } | undefined;
  const database = (objectId: string) => {
    if (bound?.objectId !== objectId) bound = { objectId, value: connection.database(objectId, { signal }) };
    return bound.value;
  };
  const adapter: CodeDatabaseClient = {
    async create(namespace, bytes, timeoutMs) {
      const created = await (await database(namespace)).create(bytes, timeoutMs);
      // A previous attempt may have created it before losing the response. The persisted intent owns this exact name.
      if (
        !created.ok &&
        !(created.status === 409 && created.error.error === "conflict" && created.error.message === "namespace already exists")
      )
        codeRsqlResult(created);
    },
    async configure(namespace, bytes, timeoutMs) {
      codeRsqlResult(await (await database(namespace)).configure(bytes, timeoutMs));
    },
    async execute(namespace, input) {
      const query = (await database(namespace)).query;
      if (input.operation === "db.query") {
        const result = z
          .object({ data: z.array(z.record(z.string(), z.json())).nullable() })
          .safeParse(codeRsqlResult(await query.run({ sql: input.sql, params: input.params })));
        if (!result.success) return refuse("code_db_unavailable");
        return result.data.data ?? [];
      }
      if (input.operation === "db.exec") {
        const result = codeRsqlResult(await query.exec({ sql: input.sql, params: input.params }));
        const decoded = z.object({ changes: z.number().int().nonnegative() }).safeParse(result);
        return decoded.success ? decoded.data : refuse("code_db_unavailable");
      }
      const result = codeRsqlResult(await query.transaction(input.statements));
      const decoded = z.object({ results: z.array(z.object({ changes: z.number().int().nonnegative() })) }).safeParse(result);
      return decoded.success ? decoded.data.results : refuse("code_db_unavailable");
    },
    async size(namespace) {
      const result = codeRsqlResult(await (await database(namespace)).overview.get());
      return z.object({ storage: z.object({ used_bytes: z.number().nonnegative() }) }).parse(result).storage.used_bytes;
    },
    async export(namespace, maximum) {
      const response = codeRsqlResult(await (await database(namespace)).export());
      const body = codeDatabaseStream(response, maximum);
      const headers = new Headers({ "content-type": "application/vnd.sqlite3", "cache-control": "no-store" });
      const length = response.headers.get("content-length");
      if (length !== null) headers.set("content-length", length);
      return new Response(body, { headers });
    },
    async remove(namespace) {
      const result = await (await database(namespace)).remove();
      if (!result.ok && result.status !== 404) codeRsqlResult(result);
    },
  };
  const guard = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof CodeBridgeRefusal) throw error;
      if (error instanceof RsqlTransportError) return refuse(error.code.replace("rsql_", "code_db_"));
      throw error;
    }
  };
  return {
    create: (...args) => guard(() => adapter.create(...args)),
    configure: (...args) => guard(() => adapter.configure(...args)),
    execute: (...args) => guard(() => adapter.execute(...args)),
    size: (...args) => guard(() => adapter.size(...args)),
    export: (...args) => guard(() => adapter.export(...args)),
    remove: (...args) => guard(() => adapter.remove(...args)),
  };
}
