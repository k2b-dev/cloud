import { createHash } from "node:crypto";

const key = (scope: string) => `code:generated-budget:v1:${createHash("sha256").update(scope).digest("hex")}`;
/** Everything one lasting run, or one chat job, writes counts together, whether it arrives at once or in pieces. */
export const runBudgetKey = (runId: string) => key(`run:${runId}`);
export const identityBudgetKey = (identity: string) => key(identity);
