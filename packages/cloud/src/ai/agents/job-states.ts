export const JOB_STATES = ["queued", "running", "waiting", "done", "failed", "stopped"] as const;
export type JobState = (typeof JOB_STATES)[number];

/**
 * Every change of state that a job can make. The database refuses all others, also a "change" to the same state: its rule
 * is written from this table each time Core starts.
 *
 * `running` to `queued` is the way back after a crash or a pause. `waiting` to `queued` goes on after an answer, at the
 * end of the queue.
 */
export const JOB_STATE_CHANGES: Record<JobState, readonly JobState[]> = {
  queued: ["running", "failed", "stopped"],
  running: ["queued", "waiting", "done", "failed", "stopped"],
  waiting: ["queued", "failed", "stopped"],
  done: [],
  failed: [],
  stopped: [],
};

/** The states that no change leaves. A job in one of them has the time of its end and never changes again. */
export const JOB_ENDS: readonly JobState[] = JOB_STATES.filter((state) => JOB_STATE_CHANGES[state].length === 0);
