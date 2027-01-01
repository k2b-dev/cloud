import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiMemoryLearningRun } from "@k2b/cloud/ai";
import { delegateEvents } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";

// What Personalization learned, on v2: each run keeps its chat link and status visible with the details one press
// away; a failed read says so and reads again on Retry.
const bootstrap = createDomTestHarness();
const { openLearningActivityV2 } = await import("./AssistantLearningActivityV2");
const { assistantApi } = await import("../../api/client");
bootstrap.cleanup();

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition did not settle: ${condition}`);
};

const run: AiMemoryLearningRun = {
  id: "run1",
  conversationId: "chat01",
  conversationTitle: "Angebot Küche",
  kind: "turn",
  status: "ok",
  modelId: "flash",
  durationMs: 1840,
  addedCount: 1,
  updatedCount: 0,
  mergedCount: 0,
  retiredCount: 0,
  inputTokens: 100,
  outputTokens: 20,
  accountedTokens: 120,
  changes: [{ action: "added", kind: "preference", content: "Prefers short answers" }],
  error: null,
  createdAt: new Date(0).toISOString(),
};

test("the activity lists each run and opens its details; a failed read says so and Retry reads again", async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click"]);
  let fail = true;
  const list = spyOn(assistantApi, "listMemoryLearningRuns").mockImplementation(async () => {
    if (fail) throw new Error("offline");
    return {
      agent: { id: "aGent1", name: "Merle" },
      runs: [
        run,
        { ...run, id: "run2", conversationTitle: "Wochenplan", status: "running" as const, addedCount: 0, changes: [] },
        { ...run, id: "run3", conversationTitle: "Mahnung", status: "failed" as const, addedCount: 0, error: "timeout", changes: [] },
        { ...run, id: "run4", conversationId: null, conversationTitle: "Rechnung", status: "skipped" as const, addedCount: 0, changes: [] },
      ],
      page: 1,
      perPage: 20,
      total: 4,
      nextCursor: null,
    };
  });
  cleanups.push(async () => {
    list.mockRestore();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  const closed = openLearningActivityV2("en", "Merle");
  const text = () => dom.document.body.textContent ?? "";
  await waitFor(() => dom.document.querySelector('[data-k2-part="Failed"]') !== null);
  expect(text()).toContain("Could not load learning activity.");
  fail = false;
  [...dom.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="Failed"] button')].at(-1)!.click();
  await waitFor(() => text().includes("Angebot Küche"));
  expect(text()).toContain("1 added");
  // The history belongs to one agent, which has a name.
  expect(text()).toContain("See when Merle learned from completed private-chat turns");
  expect(text()).not.toContain("Gustav");
  expect(text()).not.toContain("Previous");
  expect(text()).not.toContain("Next");
  // Each run says its state in words, not only by a dot's colour; a running run is not shown as finished.
  const row = (title: string) =>
    [...dom.document.querySelectorAll<HTMLElement>('[data-k2-part="Digest.Entry"]')].find((element) => element.textContent?.includes(title))
      ?.textContent ?? "";
  expect(row("Angebot Küche")).toContain("Learned");
  expect(row("Wochenplan")).toContain("Running");
  expect(row("Wochenplan")).not.toContain("No changes");
  expect(row("Mahnung")).toContain("Failed");
  expect(row("Rechnung")).toContain("No changes");
  expect(dom.document.querySelector('a[href*="chat01"]')).not.toBeNull();
  const entries = dom.document.querySelectorAll<HTMLElement>('[data-k2-part="Digest.Entry"]');
  expect(entries).toHaveLength(4);
  expect(entries[3]!.querySelector("a")).toBeNull();
  const first = entries[0]!;
  expect(first.querySelector("time")?.getAttribute("datetime")).toBe(run.createdAt);
  const toggle = first.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(toggle.closest("a")).toBeNull();
  toggle.focus();
  toggle.click();
  await waitFor(() => text().includes("Learning run details"));
  expect(first.textContent).toContain("Prefers short answers");
  expect(first.textContent).toContain("flash");
  expect(dom.document.querySelectorAll('[data-k2-part="Dialog"]')).toHaveLength(1);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(dom.document.activeElement).toBe(toggle);
  toggle.click();
  await waitFor(() => !text().includes("Learning run details"));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(dom.document.activeElement).toBe(toggle);
  expect(list).toHaveBeenCalledTimes(2);
  for (const dialog of [...dom.document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === "Close",
  ))
    dialog.click();
  dom.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  void closed;
});

test("Next and Previous page by cursor: the next page starts after the last run shown, and Previous shows the first again", async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click"]);
  const runs = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...run, id: `run${from + index}`, conversationTitle: `Lauf ${from + index}` }));
  let failNext = true;
  const list = spyOn(assistantApi, "listMemoryLearningRuns").mockImplementation(async (input = {}) => {
    if (input.before !== "run20")
      return { agent: { id: "aGent1", name: "Merle" }, runs: runs(1, 20), page: 1, perPage: 20, total: 40, nextCursor: "run20" };
    if (failNext) throw new Error("offline");
    // A run arrived meanwhile. The count says 41 now, but the pages that follow stay two.
    return { agent: { id: "aGent1", name: "Merle" }, runs: runs(21, 20), perPage: 20, total: 41, nextCursor: null };
  });
  cleanups.push(async () => {
    list.mockRestore();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  const closed = openLearningActivityV2("en", "Merle");
  const text = () => dom.document.body.textContent ?? "";
  const button = (label: string) =>
    [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent?.trim() === label)!;
  await waitFor(() => text().includes("Lauf 1"));
  expect(text()).toContain("40 runs · page 1 of 2");
  expect(button("Previous").disabled).toBe(true);
  button("Next").click();
  await waitFor(() => text().includes("Could not load learning activity."));
  expect(text()).not.toContain("Lauf 1");
  expect(button("Next").disabled).toBe(true);
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ before: "run20" });
  failNext = false;
  button("Retry").click();
  await waitFor(() => text().includes("Lauf 21"));
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ before: "run20" });
  // the count of the first page, and the last page is the last: never "page 2 of 3"
  expect(text()).toContain("40 runs · page 2 of 2");
  expect(button("Next").disabled).toBe(true);
  button("Previous").click();
  await waitFor(() => text().includes("Lauf 1") && !text().includes("Lauf 21"));
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ before: undefined });
  for (const dialog of [...dom.document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (element) => element.textContent?.trim() === "Close",
  ))
    dialog.click();
  void closed;
});

test("closing the learning history cancels a page that is still loading", async () => {
  const dom = createDomTestHarness();
  delegateEvents(["click"]);
  const list = spyOn(assistantApi, "listMemoryLearningRuns").mockImplementation(
    ({ signal } = {}) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true })),
  );
  cleanups.push(async () => {
    list.mockRestore();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  const closed = openLearningActivityV2("en", "Merle");
  await waitFor(() => list.mock.calls.length > 0);
  const signal = list.mock.calls[0]?.[0]?.signal;
  expect(signal?.aborted).toBe(false);
  expect(dom.document.querySelectorAll('[data-k2-part="Loading"] [data-timeline]')).toHaveLength(4);
  dom.document.querySelector<HTMLButtonElement>('[data-k2-part="Dialog"] button[aria-label="Close"]')!.click();
  await closed;
  expect(signal?.aborted).toBe(true);
  expect(dom.document.querySelector('[data-k2-part="Dialog"]')).toBeNull();
});
