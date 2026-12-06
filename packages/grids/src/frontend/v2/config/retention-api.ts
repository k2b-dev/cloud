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
        let reason: RetentionRefusal = "failed";
        if (response.status === 403) reason = "needsManage";
        else if (response.status === 400 || response.status === 404) reason = "refused";
        else if (response.status === 409 || response.status === 503) {
          const body: unknown = await response.json().catch(() => null);
          const detail = body !== null && typeof body === "object" ? body : {};
          const code = "code" in detail ? detail.code : undefined;
          if (response.status === 503) {
            // Only Grids' own refusal promises no write. A gateway 503 can follow a committed save.
            if (code === "UNAVAILABLE") reason = "refused";
          } else {
            reason = code === "CONFLICT" && "retryable" in detail && detail.retryable === true ? "refused" : "changedMeanwhile";
          }
        }
        return { ok: false as const, reason };
      }
      return { ok: true as const, policy: await response.json() };
    } catch {
      // A lost response can follow a committed write. The section reloads the authoritative policy before another save.
      return { ok: false as const, reason: "failed" as const };
    }
  },
};
