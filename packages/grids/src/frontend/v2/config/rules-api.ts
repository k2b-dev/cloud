import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { TableRules } from "../../../engine/model";

const client = hc<typeof v2BasesApi>("/api/grids/v2/bases");

/** Why a read or write of the rules did not happen, as a code the tab words from its catalog. */
export type RulesRefusal =
  | "needsManage"
  | "changedMeanwhile"
  | "restoring"
  | "rowsBreak"
  | "finalisedBlock"
  | "backupCapacity"
  | "refused"
  | "failed";

/** A refusal by its code (`v2/tables.ts`): only a changed schema version is "changed meanwhile". */
const refusalOf = async (response: { status: number; json(): Promise<unknown> }): Promise<RulesRefusal> => {
  if (response.status === 403) return "needsManage";
  const body = (await response.json().catch(() => undefined)) as { code?: string } | undefined;
  switch (body?.code) {
    case "CONFLICT":
      return "changedMeanwhile";
    case "BASE_RESTORING":
      return "restoring";
    case "BASE_BACKUP_CAPACITY":
      return "backupCapacity";
    case "SCHEMA_SCHEMA_ROWS":
      return "rowsBreak";
    case "SCHEMA_BLOCKED":
      return "finalisedBlock";
    default:
      return response.status === 400 || response.status === 409 ? "refused" : "failed";
  }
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
  ): Promise<{ ok: true; failing: number; ids: number[] } | { ok: false; reason: RulesRefusal }> {
    try {
      const response = await client[":id"].tables[":table"].rules.preview.$post(
        { param: { id: base, table }, json: { version, rules } },
        { init: { signal } },
      );
      if (!response.ok) return { ok: false, reason: await refusalOf(response) };
      const preview = await response.json();
      const own = preview.violations.filter((entry) => entry.table === table);
      return { ok: true, failing: own.reduce((sum, entry) => sum + entry.rows, 0), ids: own.flatMap((entry) => entry.ids) };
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
  ): Promise<{ ok: true; version: number; rules: TableRules } | { ok: false; reason: RulesRefusal }> {
    try {
      const response = await client[":id"].tables[":table"].rules.$put({ param: { id: base, table }, json: { version, rules } });
      if (!response.ok) return { ok: false, reason: await refusalOf(response) };
      const saved = await response.json();
      return { ok: true, version: saved.schemaVersion, rules: saved.rules as TableRules };
    } catch {
      return { ok: false, reason: "failed" };
    }
  },
};
