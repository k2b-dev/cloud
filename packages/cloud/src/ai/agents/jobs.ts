import type { TransactionSQL } from "bun";
import { capabilityRequestHash } from "../../capabilities/claims";
import type { SignInLimit } from "../../server/middleware/auth";
import { SignInLimitSchema } from "../../services/identity/invocation-token";
import { toPgTextArray } from "../../services/postgres";
import type { AiTurnErrorCode } from "../types";
import { JOB_STATE_CHANGES, JOB_STATES, type JobState } from "./job-states";

/** Where a job came from: a message, a trigger, the main chat, a page or other Code, or another agent. */
export const JOB_SOURCES = ["message", "trigger", "main", "plugin", "agent"] as const;
export type JobSource = (typeof JOB_SOURCES)[number];

export const JOB_GIVER_KINDS = ["person", "service_account"] as const;
/** Who gave a job. The id stays when the person or the account is deleted; `resolveHistoryActors` finds a name for it. */
export type JobGiver = { kind: (typeof JOB_GIVER_KINDS)[number]; id: string };

/** The stored JSON of a result, in UTF-8. */
export const JOB_RESULT_MAX_BYTES = 1024 * 1024;
/** An object, so that a result in a fixed form can stand beside the text later. */
export type JobResult = { text: string };

/** Who stopped a job, in the words of a stopped turn. */
export type JobStopReason = "user" | "service_account";

/** How a job ends. A reason is a fixed code, never the text of an error: a person reads it in their own language. */
export type JobEnd =
  | { state: "done"; result: JobResult }
  | { state: "failed"; reason: AiTurnErrorCode }
  | { state: "stopped"; reason: JobStopReason };

/** Everything that belongs to one request, also across several turns, as `ai.agent_jobs` stores it. */
export type Job = {
  id: string;
  agentId: string;
  conversationId: string;
  source: JobSource;
  /** Which trigger or which Code. `null` where the source alone is enough. */
  sourceId: string | null;
  key: string;
  inputHash: string;
  /** The limit of the sign-in that gave the job. `null`: no limit. An empty list of scopes allows nothing. */
  ceiling: SignInLimit | null;
  givenBy: JobGiver;
  state: JobState;
  result: JobResult | null;
  reason: AiTurnErrorCode | JobStopReason | null;
  createdAt: Date;
  finishedAt: Date | null;
};

export type NewJob = Pick<Job, "agentId" | "conversationId" | "source" | "sourceId" | "key" | "ceiling" | "givenBy"> & {
  /** What the agent has to do, as JSON. Only its hash is stored here, together with that of `files`. */
  content: unknown;
  /** The files as they were sent, each with what tells one version from another. */
  files: unknown;
};

/** The key already belongs to a job with other content. */
export class JobKeyConflict extends Error {
  constructor(readonly jobId: string) {
    super(`The key already belongs to the job ${jobId}, which has other content`);
    this.name = "JobKeyConflict";
  }
}

const columns = (
  tx: TransactionSQL,
) => tx`id, agent_id AS "agentId", conversation_id AS "conversationId", source, source_id AS "sourceId", key,
  input_hash AS "inputHash", ceiling, jsonb_build_object('kind', given_by_kind, 'id', given_by_id) AS "givenBy", state, result, reason,
  created_at AS "createdAt", finished_at AS "finishedAt"`;

/** Fails at a limit that nobody understands. Read as "no limit" it would allow everything. */
const readLimit = (ceiling: unknown): SignInLimit | null => SignInLimitSchema.nullable().parse(ceiling);
const toJob = (row: Job): Job => ({ ...row, ceiling: readLimit(row.ceiling) });

/**
 * Creates a job, or finds the one that has this key already, also when that one has ended. A key counts within its agent,
 * source, `sourceId` and giver. Throws `JobKeyConflict` when the job with this key has other content: another text, other
 * files, another chat or another limit. Of several calls at the same moment one creates the job and all get it.
 *
 * The chat must belong to the agent, or the database refuses the job. A transaction that also writes in the chat locks the
 * chat before it calls this, as the queue does. Two that lock it only afterward would wait for each other.
 *
 * It checks no rights: ask the rule for chats (#7320) first.
 */
export const createJob = async (tx: TransactionSQL, input: NewJob): Promise<{ job: Job; created: boolean }> => {
  const { agentId, conversationId, source, sourceId, key, givenBy, content, files } = input;
  const limit = readLimit(input.ceiling);
  const ceiling = limit && { kind: limit.kind, scopes: limit.scopes.toSorted() };
  // As JSON first: the hash sees nothing in a `Date` and would take two different ones for the same content.
  const inputHash = capabilityRequestHash(JSON.parse(JSON.stringify({ agentId, conversationId, ceiling, content, files })));
  while (true) {
    const [created] = await tx<Job[]>`
      INSERT INTO ai.agent_jobs (agent_id, conversation_id, source, source_id, key, input_hash, ceiling, given_by_kind, given_by_id)
      VALUES (${agentId}::uuid, ${conversationId}::uuid, ${source}, ${sourceId}, ${key}, ${inputHash},
        ${ceiling && JSON.stringify(ceiling)}::text::jsonb, ${givenBy.kind}, ${givenBy.id}::uuid)
      ON CONFLICT (agent_id, source, source_id, given_by_kind, given_by_id, key) DO NOTHING RETURNING ${columns(tx)}`;
    if (created) return { job: toJob(created), created: true };
    const [existing] = await tx<Job[]>`SELECT ${columns(tx)} FROM ai.agent_jobs
      WHERE agent_id = ${agentId}::uuid AND source = ${source} AND source_id IS NOT DISTINCT FROM ${sourceId}::text
        AND given_by_kind = ${givenBy.kind} AND given_by_id = ${givenBy.id}::uuid AND key = ${key}`;
    // Its chat was deleted between the two statements, so the key is free again.
    if (!existing) continue;
    if (existing.inputHash !== inputHash) throw new JobKeyConflict(existing.id);
    return { job: toJob(existing), created: false };
  }
};

/**
 * Moves a job from one state to another before its end. `null` when the job is no longer in the state `from`: somebody else
 * was faster, or it does not exist. The database refuses a change that `JOB_STATE_CHANGES` does not have.
 *
 * It checks no rights: ask the rule for chats (#7320) first.
 */
export const changeJobState = async (
  tx: TransactionSQL,
  id: string,
  from: JobState,
  to: Exclude<JobState, JobEnd["state"]>,
): Promise<Job | null> => {
  const [job] = await tx<Job[]>`UPDATE ai.agent_jobs SET state = ${to} WHERE id = ${id}::uuid AND state = ${from} RETURNING ${columns(tx)}`;
  return job ? toJob(job) : null;
};

/**
 * Ends a job with its one result or with a reason, and the database notes the time. `null` when the job cannot end this way
 * any more: it has ended already, it is not running and so has no result, or it does not exist. What stands there then stays.
 *
 * It checks no rights: ask the rule for chats (#7320) first.
 */
export const finishJob = async (tx: TransactionSQL, id: string, end: JobEnd): Promise<Job | null> => {
  const from = JOB_STATES.filter((state) => JOB_STATE_CHANGES[state].includes(end.state));
  const [job] = await tx<Job[]>`UPDATE ai.agent_jobs SET state = ${end.state},
      result = ${end.state === "done" ? JSON.stringify(end.result) : null}::text::jsonb, reason = ${end.state === "done" ? null : end.reason}
    WHERE id = ${id}::uuid AND state = ANY(${toPgTextArray(from)}::text[]) RETURNING ${columns(tx)}`;
  return job ? toJob(job) : null;
};

/** One job, or `null`. It checks no rights: ask the rule for chats (#7320) first. */
export const readJob = async (tx: TransactionSQL, id: string): Promise<Job | null> => {
  const [job] = await tx<Job[]>`SELECT ${columns(tx)} FROM ai.agent_jobs WHERE id = ${id}::uuid`;
  return job ? toJob(job) : null;
};

/**
 * The jobs of a chat that have not ended, the oldest first. That is not the order of the queue.
 * It checks no rights: ask the rule for chats (#7320) first.
 */
export const listOpenJobs = async (tx: TransactionSQL, conversationId: string): Promise<Job[]> => {
  const jobs = await tx<Job[]>`SELECT ${columns(tx)} FROM ai.agent_jobs
    WHERE conversation_id = ${conversationId}::uuid AND finished_at IS NULL ORDER BY created_at, id`;
  return jobs.map(toJob);
};
