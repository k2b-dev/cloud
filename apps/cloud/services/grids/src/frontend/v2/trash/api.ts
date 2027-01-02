import { hc } from "hono/client";
import { z } from "zod";
import type v2TrashApi from "../../../api/v2-trash";
import { baseTrashView, recordTrashView, type TrashEntry, type TrashTable } from "./model";

const client = hc<typeof v2TrashApi>("/api/grids/trash");
export class TrashError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
    /** Another change stopped this one before anything was saved. */
    readonly busy = false,
  ) {
    super(message);
  }
}
type Reply = { ok: boolean; status: number; json(): Promise<unknown> };
export const failure = async (response: Reply): Promise<never> => {
  const body = z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
      retryable: z.boolean().optional(),
    })
    .safeParse(await response.json().catch(() => undefined));
  throw new TrashError(
    body.success ? body.data.code : "REQUEST_FAILED",
    response.status,
    body.success ? body.data.message : "",
    body.success ? body.data.details : undefined,
    body.success && body.data.code === "CONFLICT" && body.data.retryable === true,
  );
};
const checked = async (response: Reply): Promise<void> => {
  if (!response.ok) await failure(response);
};
export const readBaseTrash = async (after: string | undefined, signal: AbortSignal) => {
  const response = await client.bases.$get({ query: { after, limit: "100" } }, { init: { signal } });
  if (!response.ok) return failure(response);
  return baseTrashView(await response.json());
};
export const readRecordTrash = async (
  base: string,
  table: TrashTable,
  permission: "read" | "write" | "admin",
  after: string | undefined,
  signal: AbortSignal,
) => {
  const response = await client.bases[":id"].tables[":table"].records.$get(
    { param: { id: base, table: table.name }, query: { after, limit: "100" } },
    { init: { signal } },
  );
  if (!response.ok) return failure(response);
  return recordTrashView(await response.json(), table, permission);
};
export async function changeTrash(
  base: string | undefined,
  table: string | undefined,
  entry: TrashEntry,
  operation: "restore" | "purge",
  signal: AbortSignal,
): Promise<void> {
  if ("deletionId" in entry.version) {
    const route = client.bases[":id"];
    if (operation === "restore")
      await checked(await route.restore.$post({ param: { id: entry.id }, json: entry.version }, { init: { signal } }));
    else await checked(await route.$delete({ param: { id: entry.id }, query: entry.version }, { init: { signal } }));
  } else {
    if (!base || !table) throw new TypeError("Record trash needs its base and table");
    const route = client.bases[":id"].tables[":table"].records[":record"];
    const param = { id: base, table, record: entry.id };
    if (operation === "restore") await checked(await route.restore.$post({ param, json: entry.version }, { init: { signal } }));
    else await checked(await route.$delete({ param, query: { revision: String(entry.version.revision) } }, { init: { signal } }));
  }
}
