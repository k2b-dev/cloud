import type { SQL } from "bun";

/** Recovery cadence shared by the runtime sweep and infrastructure-failure retry delay. */
export const AI_QUEUE_SWEEP_INTERVAL_MS = 15_000;
/** Existing queued-turn admission deadline, also bounding retries before a message can create its turn. */
export const AI_QUEUED_START_TIMEOUT_MS = 30 * 60_000;

/** Errors that leave a person's queued message waiting; the dispatcher retries it later.
 * The send status reports such a message as `queued` with this reason. Automation
 * quota refusals are final and free the place; unknown infrastructure errors remain pending. */
export const AI_QUEUE_RETRYABLE_ERRORS = ["quota_exhausted", "quota_usage_unknown"] as const;

/** A program wrote the queued row `row` for its person: the writer is the account that sent it. */
export const isQueuedByProgram = (db: SQL, row = "queued_messages") =>
  db`COALESCE(${db(row)}.origin->>'id' = ${db(row)}.submission#>>'{runConfig,actor,serviceAccount,id}', false)`;

/**
 * Whether the queued row `row` is automation: the one condition for every place that asks. What a program wrote for its
 * person never is. The release before gave such a message a source as well, on each of its starts, so the column alone says
 * nothing. A row that failed as automation has no sender any more.
 */
export const isQueuedAutomation = (db: SQL, row = "queued_messages") =>
  db`(${db(row)}.automation_source IS NOT NULL AND NOT ${isQueuedByProgram(db, row)})`;

/** A queued message that keeps the chat's order: anything pending, and failed person messages.
 * A refused automation entry is final and holds nothing back. */
export const queuedMessageHoldsChat = (db: SQL, row = "queued_messages") =>
  db`(${db(row)}.status='pending' OR (${db(row)}.status='failed' AND NOT ${isQueuedAutomation(db, row)}))`;

export const isAiQueueRetryableError = (error: string | null): boolean =>
  error !== null && AI_QUEUE_RETRYABLE_ERRORS.some((code) => code === error);
