import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { SavedSql, SqlList, SqlOutcome, SqlRun } from "./model";

const client = hc<typeof v2BasesApi>("/api/grids/v2/bases");

/** A call that did not answer as hoped: its HTTP status (0 without an answer) and the server's code. */
export class SqlCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

type Reply = { ok: boolean; status: number; json(): Promise<unknown> };
const failed = async (response: Reply): Promise<never> => {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  throw new SqlCallError(response.status, typeof body?.code === "string" ? body.code : "REQUEST_FAILED");
};

/** The console's calls; the page reads the first state on the server. */
export const sqlApi = {
  run: async (base: string, sql: string, signal: AbortSignal): Promise<SqlOutcome> => {
    const response = await client[":id"].sql.$post({ param: { id: base }, json: { sql } }, { init: { signal } });
    if (!response.ok) return failed(response);
    return (await response.json()) as SqlOutcome;
  },
  runs: async (base: string, after = 0): Promise<SqlList<SqlRun>> => {
    const response = await client[":id"].sql.runs.$get({ param: { id: base }, query: { after: String(after) } });
    if (!response.ok) return failed(response);
    return (await response.json()) as SqlList<SqlRun>;
  },
  saved: async (base: string, after: number): Promise<SqlList<SavedSql>> => {
    const response = await client[":id"].sql.saved.$get({ param: { id: base }, query: { after: String(after) } });
    if (!response.ok) return failed(response);
    return (await response.json()) as SqlList<SavedSql>;
  },
  save: async (base: string, input: { name: string; sql: string; rows?: number | null }): Promise<SavedSql> => {
    const response = await client[":id"].sql.saved.$post({ param: { id: base }, json: input });
    if (!response.ok) return failed(response);
    return (await response.json()) as SavedSql;
  },
  change: async (base: string, id: string, input: { name?: string; sql?: string; rows?: number | null }): Promise<SavedSql> => {
    const response = await client[":id"].sql.saved[":saved"].$patch({ param: { id: base, saved: id }, json: input });
    if (!response.ok) return failed(response);
    return (await response.json()) as SavedSql;
  },
  forget: async (base: string, id: string): Promise<void> => {
    const response = await client[":id"].sql.saved[":saved"].$delete({ param: { id: base, saved: id } });
    if (!response.ok) await failed(response);
  },
};
