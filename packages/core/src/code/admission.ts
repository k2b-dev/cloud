import type { SQL } from "bun";

/** A manual pause stops automations; only routes may continue under the same approval and mandate. */
export const codeAllowsTrigger = (code: { state: string; pauseReason: string | null }, trigger: string): boolean =>
  code.state === "active" || (code.state === "paused" && code.pauseReason === "manual" && trigger === "path");

/** All Core replicas take this short database admission lock; no network work runs while holding it. */
export const codeAdmissionLock = async (db: SQL) => {
  await db`SELECT set_config('statement_timeout','5000',true)`;
  await db`SELECT pg_advisory_xact_lock(hashtextextended('core.code.dispatch',0))`;
};
