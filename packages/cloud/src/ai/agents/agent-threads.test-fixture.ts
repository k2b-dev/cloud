import { sql } from "../../runtime/clients";
import { createAiShortId } from "../short-id";
import type { JobState } from "./job-states";

/** A job as it stands after some time. `at` is its last change; `createdAt` is the same time unless it is given. */
export type PreparedJob = { state: JobState; at: string; createdAt?: string; text?: string; reason?: string };
export type PreparedThread = {
  agentId: string;
  title?: string;
  about?: string;
  /** The last message, for a thread without a job. */
  at?: string;
  jobs?: PreparedJob[];
  pinned?: boolean;
  archived?: boolean;
  privateTo?: string;
};

/** Writes a past that the database would not let anybody write: it takes the time of every change from its own clock. */
const inThePast = <T>(write: (tx: typeof sql) => Promise<T>): Promise<T> =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`.simple();
    return write(tx);
  });

const END = { done: true, failed: true, stopped: true, queued: false, running: false, waiting: false } as const satisfies Record<
  JobState,
  boolean
>;

/** Chats with jobs at given times, for the tests of the list of threads. Returns the public id of each, in the same order. */
export const addThreads = (threads: PreparedThread[]): Promise<string[]> =>
  inThePast(async (tx) => {
    const ids: string[] = [];
    for (const { agentId, title = "Example thread", about, jobs = [], pinned, archived, privateTo, ...thread } of threads) {
      const at = thread.at ?? jobs.map((job) => job.createdAt ?? job.at).toSorted()[0];
      if (!at) throw new Error("A prepared thread needs a time");
      const [chat] = await tx<{ id: string; short_id: string }[]>`
        INSERT INTO ai.conversations (short_id, title, agent_id, private_to, place_type, place_id, place_title, created_at, updated_at, last_used_at,
          pinned_at, archived_at)
        VALUES (${createAiShortId()}, ${title}, ${agentId}::uuid, ${privateTo ?? null}::uuid, ${about ? "example" : null}, ${about ? "1" : null},
          ${about ?? null}, ${at}::timestamptz, ${at}::timestamptz, ${at}::timestamptz, ${pinned ? at : null}::timestamptz, ${archived ? at : null}::timestamptz)
        RETURNING id, short_id`;
      for (const job of jobs)
        await tx`INSERT INTO ai.agent_jobs (agent_id, conversation_id, source, key, input_hash, given_by_kind, given_by_id, state, result, reason,
            created_at, state_changed_at, finished_at)
          VALUES (${agentId}::uuid, ${chat!.id}::uuid, 'message', ${crypto.randomUUID()}, ${"0".repeat(64)}, 'person', gen_random_uuid(), ${job.state},
            ${job.state === "done" ? JSON.stringify({ text: job.text ?? "Example result" }) : null}::text::jsonb,
            ${job.state === "failed" ? (job.reason ?? "model_unavailable") : job.state === "stopped" ? "user" : null},
            ${job.createdAt ?? job.at}::timestamptz, ${job.at}::timestamptz, ${END[job.state] ? job.at : null}::timestamptz)`;
      ids.push(chat!.short_id);
    }
    return ids;
  });
