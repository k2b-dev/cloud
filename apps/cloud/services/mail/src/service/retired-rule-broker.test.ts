import { expect, test } from "bun:test";
import { ConflictError } from "@k2b/sync";
import { createMailRuleBrokerRetirement, retireMailRuleSchedules } from "./retired-rule-broker";

test("retired Mail cleanup retries an exact ID after another replica removed its definition", async () => {
  const first = "mail:workflow-schedule:first";
  const second = "mail:workflow-schedule:second";
  const definitions = new Set([first, second]);
  const removed: string[] = [];
  let fail = true;
  const scheduler = {
    list: async () => [...definitions].map((id) => ({ id })),
    delete: async ({ id }: { id: string }) => {
      removed.push(id);
      definitions.delete(id);
      if (id === first && fail) {
        fail = false;
        throw new ConflictError("concurrent cleanup");
      }
      return false;
    },
  };
  await expect(retireMailRuleSchedules(scheduler)).rejects.toThrow("Retired Mail schedule cleanup failed");
  expect(definitions.size).toBe(0);
  await retireMailRuleSchedules(scheduler);
  await retireMailRuleSchedules(scheduler);
  expect(removed).toEqual([first, second, first]);
});

test("retired Mail cleanup rejects unexpected IDs before deleting them", async () => {
  let deleted = false;
  await expect(
    retireMailRuleSchedules({
      list: async () => [{ id: "current-mail-work" }],
      delete: async () => {
        deleted = true;
      },
    }),
  ).rejects.toThrow("Unexpected retired Mail schedule registration");
  expect(deleted).toBeFalse();
});

test("retirement progresses independently, reads one page per pass and stops work after completion", async () => {
  let scheduleAttempts = 0;
  const reads: string[] = [];
  const cancelled: string[] = [];
  const retirement = createMailRuleBrokerRetirement({
    retireSchedules: async () => {
      if (++scheduleAttempts === 1) throw new Error("schedule unavailable");
    },
    read: async (after) => {
      reads.push(after);
      return after === "0"
        ? Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1), automation_id: "old", operation_id: String(i + 1) }))
        : [];
    },
    cancel: async (key) => {
      cancelled.push(key);
    },
  });
  await expect(retirement()).rejects.toThrow("schedule unavailable");
  expect(reads).toEqual(["0"]);
  expect(cancelled).toHaveLength(100);
  expect(await retirement()).toBeTrue();
  expect(await retirement()).toBeTrue();
  expect(reads).toEqual(["0", "100"]);
  expect(scheduleAttempts).toBe(2);
});

test("shutdown aborts retirement between IDs and preserves cancellation progress", async () => {
  const abort = new AbortController();
  const calls: string[] = [];
  const retirement = createMailRuleBrokerRetirement({
    retireSchedules: async () => {},
    read: async (after) => (after === "0" ? [1, 2] : [2]).map((i) => ({ id: String(i), automation_id: "old", operation_id: String(i) })),
    cancel: async (key) => {
      calls.push(key);
      abort.abort();
    },
  });
  await expect(retirement(abort.signal)).rejects.toThrow();
  expect(calls).toEqual(["old:1"]);
  expect(await retirement()).toBeTrue();
  expect(calls).toEqual(["old:1", "old:2"]);
});

test("shutdown preserves failed schedule IDs through the retirement interval error report", async () => {
  const abort = new AbortController();
  const removed: string[] = [];
  const retirement = createMailRuleBrokerRetirement({
    retireSchedules: (_, signal) =>
      retireMailRuleSchedules(
        {
          list: async () => [{ id: "mail:workflow-schedule:failed" }, { id: "mail:workflow-schedule:unstarted" }],
          delete: async ({ id }) => {
            removed.push(id);
            abort.abort();
            throw new Error("cleanup failed");
          },
        },
        signal,
      ),
    read: async () => {
      throw new Error("must not read after abort");
    },
  });
  await expect(retirement(abort.signal)).rejects.toThrow("mail:workflow-schedule:failed: cleanup failed");
  expect(removed).toEqual(["mail:workflow-schedule:failed"]);
});
