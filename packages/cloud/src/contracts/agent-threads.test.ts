import { describe, expect, test } from "bun:test";
import {
  AGENT_THREADS_SEARCH_MAX,
  type AgentThread,
  type AgentThreadsPage,
  AgentThreadsQuerySchema,
  encodeAgentThreadsCursor,
  mergeAgentThreads,
} from "./agent-threads";

const at = (minute: number) => `2026-06-16T08:${String(minute).padStart(2, "0")}:00.000000Z`;
const thread = (id: string, group: AgentThread["group"], minute: number): AgentThread => ({
  id,
  title: id,
  about: null,
  state: group === "ended" || group === "pinned" ? "done" : group,
  text: null,
  group,
  day: "2026-06-16",
  changedAt: at(minute),
  pinned: group === "pinned",
  archived: false,
});
const page = (threads: AgentThread[], last?: AgentThread): AgentThreadsPage => ({
  threads,
  groups: Object.fromEntries(threads.map(({ group }) => [group, threads.filter((other) => other.group === group).length])),
  nextCursor: last
    ? encodeAgentThreadsCursor({ firstAt: at(30), pageAt: at(30), group: last.group, changedAt: last.changedAt, id: last.id })
    : null,
});
const ids = (pages: AgentThreadsPage[]) => mergeAgentThreads(pages).threads.map(({ id }) => id);

describe("the loaded pages as one list", () => {
  const first = page([thread("a", "waiting", 9), thread("b", "running", 8)], thread("b", "running", 8));

  test("the newest row of a thread replaces the one before it, in its new group", () => {
    expect(ids([first])).toEqual(["a", "b"]);
    expect(ids([first, page([thread("a", "ended", 31), thread("c", "queued", 5)])])).toEqual(["b", "c", "a"]);
  });

  test("a changed thread below the end of the loaded list waits for the page that reaches it", () => {
    const moved = page([thread("x", "ended", 31), thread("c", "running", 7)], thread("c", "running", 7));
    expect(ids([first, moved])).toEqual(["a", "b", "c"]);
    expect(ids([first, moved, page([thread("d", "ended", 2)])])).toEqual(["a", "b", "c", "x", "d"]);
  });

  test("the numbers of the groups are the newest ones, and nothing loaded is an empty list", () => {
    expect(
      mergeAgentThreads([
        { ...first, groups: { waiting: 1, running: 9 } },
        { ...page([]), groups: { running: 8 } },
      ]).groups,
    ).toEqual({
      waiting: 1,
      running: 8,
    });
    expect(mergeAgentThreads([])).toEqual({ threads: [], groups: {} });
  });
});

test("a query takes the cursor of a page back, and refuses a filter that does not exist and a search that is too long", () => {
  const cursor = { firstAt: at(1), pageAt: at(2), group: "queued", changedAt: at(0), id: "abc" } as const;
  expect(AgentThreadsQuerySchema.parse({ cursor: encodeAgentThreadsCursor(cursor), filter: "open", search: " oak " })).toEqual({
    filter: "open",
    search: "oak",
    cursor,
  });
  expect(AgentThreadsQuerySchema.safeParse({ filter: "other" }).success).toBe(false);
  expect(AgentThreadsQuerySchema.safeParse({ search: "x".repeat(AGENT_THREADS_SEARCH_MAX + 1) }).success).toBe(false);
});
