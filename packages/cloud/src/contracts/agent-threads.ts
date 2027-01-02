import { z } from "zod";

/**
 * The groups of the list of an agent's threads, in the order of the list. In `ended` nothing is open, and its threads stand
 * below the day of their last change.
 */
export const AGENT_THREAD_GROUPS = ["pinned", "waiting", "running", "queued", "ended"] as const;
export type AgentThreadGroup = (typeof AGENT_THREAD_GROUPS)[number];

/** What a list can be narrowed to. `open`: waits for somebody. `running`: runs or stands in the queue. */
export const AGENT_THREAD_FILTERS = ["all", "open", "running", "failed", "archived"] as const;
export type AgentThreadFilter = (typeof AGENT_THREAD_FILTERS)[number];

/** The state of a thread in the words of a job. A thread without a job is `done`. */
export type AgentThreadState = "queued" | "running" | "waiting" | "done" | "failed" | "stopped";

export type AgentThread = {
  /** The public id of the chat. */
  id: string;
  title: string;
  /** What the thread is about, such as the document from which it was started. */
  about: string | null;
  state: AgentThreadState;
  /** What the state means in this thread, as plain text in the language of the reader. `null`: nothing beyond the state. */
  text: string | null;
  group: AgentThreadGroup;
  /** The day of the last change in the time zone of the reader, `YYYY-MM-DD`. */
  day: string;
  /** In UTC with microseconds and always in the same form, so that the texts sort like the times. */
  changedAt: string;
  pinned: boolean;
  archived: boolean;
};

/** Where a thread stands in the list. Threads with the same key stand together. */
export const agentThreadGroupKey = ({ group, day }: Pick<AgentThread, "group" | "day">): string => (group === "ended" ? day : group);

export type AgentThreadsPage = {
  /**
   * The next threads of the list, and with them every thread that has changed since the page before, in its new state.
   * `mergeAgentThreads` puts the pages together.
   */
  threads: AgentThread[];
  /** How many threads stand in each group of `threads`, also on pages that are not loaded yet. */
  groups: Record<string, number>;
  /** `null`: this is the last page. */
  nextCursor: string | null;
};

export type AgentThreadsOverview = {
  /** The threads of an agent that belongs to the reader alone. Otherwise a team shares them. */
  personal: boolean;
  /** How many threads each filter finds, without the search. */
  counts: Record<AgentThreadFilter, number>;
  /** The day of the reader when this was read, `YYYY-MM-DD`. */
  today: string;
  /** Threads whose last change was today, and how many of them are done. */
  changedToday: number;
  doneToday: number;
  /** What their AI calls of today cost. `null`: no call of today has a price. */
  costToday: { amount: number; currency: string } | null;
  /** In how many threads something changed on each of the last 14 working days. The oldest day comes first. */
  days: { day: string; threads: number }[];
  /** The day of the newest change. `null`: there are no threads yet. */
  lastDay: string | null;
};

/** Everything that the first view of a list needs. A later page comes without `overview`. */
export type AgentThreadsAnswer = AgentThreadsPage & { overview: AgentThreadsOverview | null };

export const AGENT_THREADS_SEARCH_MAX = 200;
const CURSOR_MAX = 600;

const moment = z.iso.datetime({ precision: 6 });
/** Where the next page goes on. `firstAt` and `pageAt` are the times at which the first page and the last one were read. */
const CursorSchema = z
  .object({
    firstAt: moment,
    pageAt: moment,
    group: z.enum(AGENT_THREAD_GROUPS),
    changedAt: moment,
    id: z.string().min(1).max(64),
  })
  .strict();
export type AgentThreadsCursor = z.infer<typeof CursorSchema>;

export const encodeAgentThreadsCursor = (cursor: AgentThreadsCursor): string => JSON.stringify(cursor);

const readCursor = (value: string): AgentThreadsCursor | null => {
  try {
    return CursorSchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
};

export const AgentThreadsQuerySchema = z.object({
  filter: z.enum(AGENT_THREAD_FILTERS).default("all"),
  search: z.string().trim().max(AGENT_THREADS_SEARCH_MAX).default(""),
  cursor: z
    .string()
    .max(CURSOR_MAX)
    .transform((value, context) => {
      const cursor = readCursor(value);
      if (!cursor) context.addIssue({ code: "custom", message: "This cursor is not valid" });
      return cursor ?? z.NEVER;
    })
    .optional(),
});

type Position = Pick<AgentThread, "group" | "changedAt" | "id">;
/** The order of the list. Two threads are never equal in it. */
const comparePositions = (a: Position, b: Position): number =>
  AGENT_THREAD_GROUPS.indexOf(a.group) - AGENT_THREAD_GROUPS.indexOf(b.group) ||
  (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The loaded pages as one list: every thread once, in its newest state and in the group of this state.
 *
 * A changed thread that stands below the end of the loaded list waits for the page that reaches it, so loading never pushes
 * a row in between.
 */
export const mergeAgentThreads = (pages: readonly AgentThreadsPage[]): { threads: AgentThread[]; groups: Record<string, number> } => {
  const newest = new Map(pages.flatMap((page) => page.threads).map((thread) => [thread.id, thread]));
  const end = readCursor(pages.at(-1)?.nextCursor ?? "");
  return {
    threads: [...newest.values()].filter((thread) => !end || comparePositions(thread, end) <= 0).sort(comparePositions),
    groups: Object.assign({}, ...pages.map((page) => page.groups)),
  };
};
