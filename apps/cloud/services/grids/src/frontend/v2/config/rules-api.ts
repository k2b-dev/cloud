import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { TableRules } from "../../../engine/model";

const client = hc<typeof v2BasesApi>("/api/grids/bases");

/** Why a read or write of the rules did not happen, as a code the tab words from its catalog. */
export type RulesRefusal =
  | "needsManage"
  | "changedMeanwhile"
  | "restoring"
  | "rowsBreak"
  | "finalisedBlock"
  | "backupCapacity"
  | "storageQuota"
  | "refused"
  | "failed";

/** What the base said with a refusal of a rule, for the tab to place it at the part of a rule it is about. */
export type RulesDetail = { code?: string; message?: string };
type Refused = { ok: false; reason: RulesRefusal; detail?: RulesDetail };

const reasonOf = (status: number, code: string | undefined, retryable: boolean | undefined): RulesRefusal => {
  switch (code) {
    case "CONFLICT":
      // another change stopped this one before anything was saved: the same rules can go again
      return retryable ? "failed" : "changedMeanwhile";
    case "BASE_RESTORING":
      return "restoring";
    case "BASE_BACKUP_CAPACITY":
      return "backupCapacity";
    case "BASE_STORAGE_QUOTA":
      return "storageQuota";
    case "SCHEMA_SCHEMA_ROWS":
      return "rowsBreak";
    case "SCHEMA_BLOCKED":
      return "finalisedBlock";
    default:
      return status === 400 || status === 409 ? "refused" : "failed";
  }
};

/**
 * A refusal by its code (`v2/tables.ts`): only a changed schema version is "changed meanwhile". A rule the base does
 * not take, or that stored records break, keeps the base's code and message (`detail`).
 */
const refusalOf = async (response: { status: number; json(): Promise<unknown> }): Promise<Refused> => {
  if (response.status === 403) return { ok: false, reason: "needsManage" };
  const body = (await response.json().catch(() => undefined)) as { code?: string; message?: string; retryable?: boolean } | undefined;
  const reason = reasonOf(response.status, body?.code, body?.retryable);
  return reason === "refused" || reason === "rowsBreak"
    ? { ok: false, reason, detail: { ...(body?.code ? { code: body.code } : {}), ...(body?.message ? { message: body.message } : {}) } }
    : { ok: false, reason };
};

/**
 * The rules of a table through the base's API (`api/v2-tables.ts`): a dry run against the stored records, and the
 * save, each at the schema version the tab shows. Changing rules needs Manage, as fields do.
 */
export const rulesApi = {
  /** The records the rules would refuse now, by table; nothing is written. */
  async preview(
    base: string,
    table: string,
    version: number,
    rules: TableRules,
    signal?: AbortSignal,
  ): Promise<{ ok: true; failing: number; ids: number[]; repeats: number } | Refused> {
    try {
      const response = await client[":id"].tables[":table"].rules.preview.$post(
        { param: { id: base, table }, json: { version, rules } },
        { init: { signal } },
      );
      // an aborted dry run answers nothing, also when it was aborted while its body was read (a refusal included)
      if (!response.ok) {
        const refused = await refusalOf(response);
        signal?.throwIfAborted();
        return refused;
      }
      const preview = await response.json();
      signal?.throwIfAborted();
      const own = preview.violations.filter((entry) => entry.table === table);
      // records beyond the first that repeat a key of the table (a unique field or a uniqueness rule)
      const repeats = preview.duplicates.filter((entry) => entry.table === table).reduce((sum, entry) => sum + entry.values, 0);
      return { ok: true, failing: own.reduce((sum, entry) => sum + entry.rows, 0), ids: own.flatMap((entry) => entry.ids), repeats };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, reason: "failed" };
    }
  },
  /** Saves the rules as a new schema version; answers the version the tab now shows. */
  async save(
    base: string,
    table: string,
    version: number,
    rules: TableRules,
  ): Promise<{ ok: true; version: number; rules: TableRules } | Refused> {
    try {
      const response = await client[":id"].tables[":table"].rules.$put({ param: { id: base, table }, json: { version, rules } });
      if (!response.ok) return await refusalOf(response);
      const saved = await response.json();
      return { ok: true, version: saved.schemaVersion, rules: saved.rules as TableRules };
    } catch {
      return { ok: false, reason: "failed" };
    }
  },
};
