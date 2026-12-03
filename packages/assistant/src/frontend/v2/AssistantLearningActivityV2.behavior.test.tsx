import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiMemoryLearningRun } from "@k2b/cloud/ai";
import { createDomTestHarness } from "../../../../ui/test/dom";

// What Personalization learned, on v2: each run a row with its chat, what changed and its state; its details one press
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
  let fail = true;
  const list = spyOn(assistantApi, "listMemoryLearningRuns").mockImplementation(async () => {
    if (fail) throw new Error("offline");
    return {
      runs: [
        run,
        { ...run, id: "run2", conversationTitle: "Wochenplan", status: "running" as const, addedCount: 0, changes: [] },
        { ...run, id: "run3", conversationTitle: "Mahnung", status: "failed" as const, addedCount: 0, error: "timeout", changes: [] },
        { ...run, id: "run4", conversationTitle: "Rechnung", status: "skipped" as const, addedCount: 0, changes: [] },
      ],
      page: 1,
      perPage: 20,
      total: 4,
    };
  });
  cleanups.push(async () => {
    list.mockRestore();
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  const closed = openLearningActivityV2("en");
  const text = () => dom.document.body.textContent ?? "";
  await waitFor(() => dom.document.querySelector('[data-k2-part="Failed"]') !== null);
  expect(text()).toContain("Could not load learning activity");
  fail = false;
  [...dom.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="Failed"] button')].at(-1)!.click();
  await waitFor(() => text().includes("Angebot Küche"));
  expect(text()).toContain("1 added");
  // Each run says its state in words, not only by a dot's colour; a running run is not shown as finished.
  const row = (title: string) =>
    [...dom.document.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')].find((element) => element.textContent?.includes(title))
      ?.textContent ?? "";
  expect(row("Angebot Küche")).toContain("Learned");
  expect(row("Wochenplan")).toContain("Running");
  expect(row("Wochenplan")).not.toContain("No changes");
  expect(row("Mahnung")).toContain("Failed");
  expect(row("Rechnung")).toContain("No changes");
  expect(dom.document.querySelector('a[href*="chat01"]')).not.toBeNull();
  [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Details")!.click();
  await waitFor(() => text().includes("Learning run details"));
  expect(text()).toContain("Prefers short answers");
  expect(text()).toContain("flash");
  expect(list).toHaveBeenCalledTimes(2);
  for (const dialog of [...dom.document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === "Close",
  ))
    dialog.click();
  dom.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  void closed;
});
