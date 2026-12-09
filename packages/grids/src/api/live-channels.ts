import type { LiveViewer } from "@k2b/cloud/events";
import { z } from "zod";
import { basePermissions } from "../v2/access";
import { gridsLiveKey } from "../v2/live";

/**
 * Readers of a base follow its record and schema changes. All viewers are decided in one statement, once per
 * subscription: revoking a grant and deleting the base publish an access event for the key, so deliveries run no SQL.
 */
const authorizeV2 = async (key: string, viewers: readonly LiveViewer[]): Promise<ReadonlySet<string>> => {
  const permissions = await basePermissions(key.slice(key.indexOf(":") + 1), viewers);
  return new Set(viewers.filter((_, n) => permissions[n] !== "none").map((viewer) => viewer.id));
};

/** `v2` follows one base. */
export const gridsLiveChannels = {
  v2: {
    eventOnly: true as const,
    scope: z.object({ base: z.string().uuid() }).strict(),
    keys: async ({ base }: { base: string }) => [gridsLiveKey.v2Base(base)],
    authorize: authorizeV2,
  },
};
