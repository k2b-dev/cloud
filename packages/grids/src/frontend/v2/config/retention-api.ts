import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { RetentionPolicyInput, TableRetention } from "../../../v2/retention-contracts";

const client = hc<typeof v2BasesApi>("/api/grids/v2/bases");
export type RetentionRefusal = "needsManage" | "changedMeanwhile" | "refused" | "failed";

export const retentionApi = {
  async read(base: string, table: string): Promise<TableRetention | null> {
    try {
      const response = await client[":id"].retention.tables[":table"].policy.$get({ param: { id: base, table } });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  },
  async save(base: string, table: string, input: RetentionPolicyInput) {
    try {
      const response = await client[":id"].retention.tables[":table"].policy.$put({ param: { id: base, table }, json: input });
      if (!response.ok) {
        const reason: RetentionRefusal =
          response.status === 403
            ? "needsManage"
            : response.status === 409
              ? "changedMeanwhile"
              : [400, 404, 503].includes(response.status)
                ? "refused"
                : "failed";
        return { ok: false as const, reason };
      }
      return { ok: true as const, policy: await response.json() };
    } catch {
      // A lost response can follow a committed write. The section reloads the authoritative policy before another save.
      return { ok: false as const, reason: "failed" as const };
    }
  },
};
