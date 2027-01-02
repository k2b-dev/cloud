import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import { createAiShortId } from "../short-id";
import { prepareAgents } from "./agents.test-fixture";
import { addChat as newChat } from "./chat-access.test-fixture";
import type { JobState } from "./job-states";
import { changeJobState, createJob, finishJob, type Job, type JobEnd, type NewJob } from "./jobs";

type Prepared = Partial<NewJob> & { state?: JobState };

const ENDS: Record<JobEnd["state"], JobEnd> = {
  done: { state: "done", result: { text: "Example result" } },
  failed: { state: "failed", reason: "model_unavailable" },
  stopped: { state: "stopped", reason: "user" },
};
/** The changes from `queued` to each state. */
const WAY: Record<JobState, readonly JobState[]> = {
  queued: [],
  running: ["running"],
  waiting: ["running", "waiting"],
  done: ["running", "done"],
  failed: ["running", "failed"],
  stopped: ["running", "stopped"],
};
/** How a message and a turn stand when their job is in this state. A question ends the turn, so nothing waits inside one. */
const MESSAGE: Record<JobState, string> = {
  queued: "pending",
  running: "submitted",
  waiting: "submitted",
  done: "submitted",
  failed: "submitted",
  stopped: "submitted",
};
const TURN: Record<JobState, string> = {
  queued: "queued",
  running: "running",
  waiting: "completed",
  done: "completed",
  failed: "failed",
  stopped: "aborted",
};

/**
 * Jobs in every state for integration tests, each with a real agent, chat and giver. Needs a migrated database.
 *
 * ```ts
 * const jobs = prepareJobs();
 * afterAll(() => jobs.cleanUp());
 *
 * const waiting = await jobs.add({ state: "waiting" });
 * const turnId = await jobs.addTurn(waiting);
 * const helper = await jobs.agents.addTeam();
 * const limited = await jobs.add({
 *   agentId: helper.id,
 *   source: "agent",
 *   givenBy: { kind: "service_account", id: helper.accountId },
 *   ceiling: { kind: "oauth", scopes: ["read"] },
 * });
 * ```
 *
 * Without other values a new person gives a new team agent a message in a new chat of this agent, without a limit. A job
 * reaches its state through the allowed changes. A test of an application imports this from `scripts/fixtures/agents`.
 *
 * `cleanUp()` removes the chats from here with their jobs, messages and turns, and everything of `agents`.
 */
export const prepareJobs = (agents = prepareAgents()) => {
  const chats: string[] = [];

  /** A thread of this agent, or with private chats the one of a new person. Returns the id of the chat. */
  const addChat = async (agentId: string): Promise<string> => {
    const [agent] = await sql<{ private_chats: boolean }[]>`SELECT private_chats FROM ai.agents WHERE id = ${agentId}::uuid`;
    const id = await newChat({ agentId, ...(agent?.private_chats ? { privateTo: await agents.addPerson() } : {}) });
    chats.push(id);
    return id;
  };

  const add = async ({ state = "queued", ...input }: Prepared = {}): Promise<Job> => {
    const agentId = input.agentId ?? (await agents.addTeam()).id;
    const given: NewJob = {
      source: "message",
      sourceId: null,
      key: crypto.randomUUID(),
      ceiling: null,
      content: [{ type: "text", text: "Example request" }],
      files: [],
      ...input,
      agentId,
      conversationId: input.conversationId ?? (await addChat(agentId)),
      givenBy: input.givenBy ?? { kind: "person", id: await agents.addPerson() },
    };
    return sql.begin(async (tx) => {
      let { job } = await createJob(tx, given);
      for (const to of WAY[state]) {
        const next =
          to === "done" || to === "failed" || to === "stopped"
            ? await finishJob(tx, job.id, ENDS[to])
            : await changeJobState(tx, job.id, job.state, to);
        if (!next) throw new Error(`The prepared job did not reach ${to}`);
        job = next;
      }
      return job;
    });
  };

  /** A waiting message, or one that a turn has taken, that points to the job. Returns its id. */
  const addMessage = async (job: Job): Promise<string> => {
    const id = crypto.randomUUID();
    await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin, status, job_id)
      VALUES (${id}::uuid, ${job.conversationId}::uuid, '{}', '[{"type":"text","text":"Example request"}]',
        ${JSON.stringify({ kind: job.givenBy.kind === "person" ? "person" : "automation", id: job.givenBy.id })}::text::jsonb,
        ${MESSAGE[job.state]}, ${job.id}::uuid)`;
    return id;
  };

  /** A turn that points to the job. Returns its id. */
  const addTurn = async (job: Job): Promise<string> => {
    const open = job.state === "queued" || job.state === "running";
    const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, completed_at, job_id)
      VALUES (${createAiShortId()}, ${job.conversationId}::uuid, ${TURN[job.state]}, ${open ? null : new Date()}, ${job.id}::uuid) RETURNING id`;
    if (!turn) throw new Error("The prepared turn is missing");
    return turn.id;
  };

  return {
    agents,
    addChat,
    add,
    addMessage,
    addTurn,
    cleanUp: async (): Promise<void> => {
      await sql`DELETE FROM ai.conversations WHERE id = ANY(${toPgUuidArray(chats.splice(0))}::uuid[])`;
      await agents.cleanUp();
    },
  };
};
