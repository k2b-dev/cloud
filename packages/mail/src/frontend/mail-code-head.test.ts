import { describe, expect, test } from "bun:test";
import { codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import { mailCodeHead } from "./mail-code-head";

// The head of a mailbox's Code page counts only the runs the page already read; the fixture's clock is frozen
// (2026-11-14 12:49 UTC, Europe/Berlin), so nothing depends on the day the test runs.
const ready = () => {
  const data = codePageFixture("overview");
  if (data.state.kind !== "ready") throw new Error("overview is ready");
  return { data, state: data.state };
};
const run = (id: string, createdAt: string, state: "succeeded" | "failed") => ({
  id,
  versionId: "v",
  trigger: "event" as const,
  entrypoint: "sort",
  state,
  outcome: null,
  createdAt,
  startedAt: createdAt,
  endedAt: createdAt,
  versionNumber: 4,
});

describe("mailCodeHead", () => {
  test("counts today's runs in the person's zone and failures of the last seven days", () => {
    const { data, state } = ready();
    const head = mailCodeHead({
      ...data,
      state: {
        ...state,
        runs: {
          items: [
            run("a", "2026-11-14T08:00:00.000Z", "succeeded"),
            // 23:30 UTC the day before is already today in Berlin
            run("b", "2026-11-13T23:30:00.000Z", "failed"),
            run("c", "2026-11-13T10:00:00.000Z", "failed"),
            run("d", "2026-11-01T10:00:00.000Z", "failed"),
          ],
          nextCursor: null,
        },
      },
    });
    expect(head.runsToday).toEqual({ count: 2, atLeast: false });
    expect(head.failures).toEqual({ count: 2, atLeast: false });
  });

  test("says 'at least' when the page of runs ends inside the span", () => {
    const { data, state } = ready();
    const head = mailCodeHead({
      ...data,
      state: { ...state, runs: { items: [run("a", "2026-11-14T08:00:00.000Z", "failed")], nextCursor: "more" } },
    });
    expect(head.runsToday).toEqual({ count: 1, atLeast: true });
    expect(head.failures).toEqual({ count: 1, atLeast: true });
  });

  test("names the state, the running automations and the newest version", () => {
    const { data, state } = ready();
    const head = mailCodeHead(data);
    expect(head.state).toBe(state.code.state);
    expect(head.automations).toBe(state.automations?.length ?? null);
    expect(head.changed?.at).toBe(state.versions[0]?.createdAt);
  });

  test("without Code or without an answer there are no counts", () => {
    expect(mailCodeHead(codePageFixture("empty"))).toEqual({
      state: "none",
      automations: null,
      changed: null,
      runsToday: null,
      failures: null,
    });
    expect(mailCodeHead(codePageFixture("error")).state).toBe("unknown");
    const { data, state } = ready();
    const unread = mailCodeHead({ ...data, state: { ...state, runs: null } });
    expect(unread.runsToday).toBeNull();
    expect(unread.failures).toBeNull();
  });
});
