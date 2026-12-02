import { beforeAll, expect, spyOn, test } from "bun:test";
import { lazySync } from "@k2b/cloud";
import { ConflictError } from "@k2b/sync";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { startGridsTestSync } from "../sync-test-utils";
import * as workflowDefinitions from "./workflow-definitions";
import { reconcileWorkflowRuntime } from "./workflow-runtime";

const suite = suiteFor("database", "nats");

suite("workflow schedule cleanup", () => {
  beforeAll(async () => {
    await useMigratedDatabase("grids_schedule_cleanup");
  });
  test("retries a failed deletion even when list no longer returns its definition", async () => {
    const stop = await startGridsTestSync();
    try {
      const sync = lazySync((instance) => instance)();
      const createScheduler = sync.scheduler.bind(sync);
      const scheduler = createScheduler({ id: "grids:workflows", delivery: { maxAttempts: 4, backoffMs: [5_000, 20_000, 60_000] } });
      const id = "grids:workflow:retired-test";
      await scheduler.create({ id, cron: "0 0 1 1 *", timezone: "UTC", process: async () => {} });
      const sibling = `${id}-sibling`;
      await scheduler.create({ id: sibling, cron: "0 0 1 1 *", timezone: "UTC", process: async () => {} });
      const recordReconcile = spyOn(workflowDefinitions, "getRecordEventActiveSince");
      const calls: string[] = [];
      const remove = scheduler.delete.bind(scheduler);
      const deletion = spyOn(scheduler, "delete").mockImplementation(async (input) => {
        calls.push(input.id);
        const existed = await remove(input);
        if (calls.length === 1) throw new Error("cleanup failed after definition removal");
        return existed;
      });
      const declaration = spyOn(sync, "scheduler").mockImplementation((config) =>
        config.id === "grids:workflows" ? scheduler : createScheduler(config),
      );
      try {
        await expect(reconcileWorkflowRuntime()).rejects.toThrow("cleanup failed after definition removal");
        expect(recordReconcile).toHaveBeenCalledTimes(1);
        expect(await scheduler.get({ id: sibling })).toBeNull();
        expect(await scheduler.get({ id })).toBeNull();
        await reconcileWorkflowRuntime();
        expect(calls).toEqual([id, sibling, id]);
        await reconcileWorkflowRuntime();
        expect(calls).toEqual([id, sibling, id]);
      } finally {
        declaration.mockRestore();
        deletion.mockRestore();
        recordReconcile.mockRestore();
        await scheduler.delete({ id });
        await reconcileWorkflowRuntime();
      }
    } finally {
      await stop();
    }
  });
  test("a late conflict cannot revive cleanup after parallel deletion and recreation", async () => {
    const stop = await startGridsTestSync();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const sync = lazySync((instance) => instance)();
    const createScheduler = sync.scheduler.bind(sync);
    const scheduler = createScheduler({ id: "grids:workflows", delivery: { maxAttempts: 4, backoffMs: [5_000, 20_000, 60_000] } });
    const id = "grids:workflow:late-conflict";
    const remove = scheduler.delete.bind(scheduler);
    const list = scheduler.list.bind(scheduler);
    let deletes = 0;
    let hide = false;
    let first: Promise<void> | undefined;
    const deletion = spyOn(scheduler, "delete").mockImplementation(async (input) => {
      deletes++;
      if (deletes === 1) {
        await remove(input);
        entered.resolve();
        await release.promise;
        throw new ConflictError("a new definition overtook deletion");
      }
      return remove(input);
    });
    const listing = spyOn(scheduler, "list").mockImplementation(async () => (hide ? [] : list()));
    const declaration = spyOn(sync, "scheduler").mockImplementation((config) =>
      config.id === "grids:workflows" ? scheduler : createScheduler(config),
    );
    try {
      await scheduler.create({ id, cron: "0 0 1 1 *", timezone: "UTC", process: async () => {} });
      first = reconcileWorkflowRuntime();
      const failed = first.then(
        () => null,
        (error: unknown) => error,
      );
      await Promise.race([
        entered.promise,
        first.then(() => {
          throw new Error("reconciliation did not enter deletion");
        }),
      ]);
      await reconcileWorkflowRuntime();
      await scheduler.create({ id, cron: "0 0 1 1 *", timezone: "UTC", process: async () => {} });
      release.resolve();
      expect(await failed).toMatchObject({ message: expect.stringContaining("overtook deletion") });
      hide = true; // Isolate retained retry IDs from the broker inventory.
      await reconcileWorkflowRuntime();
      expect(deletes).toBe(2);
      expect(await scheduler.get({ id })).not.toBeNull();
    } finally {
      release.resolve();
      await first?.catch(() => {});
      declaration.mockRestore();
      listing.mockRestore();
      deletion.mockRestore();
      try {
        await scheduler.delete({ id });
      } finally {
        await stop();
      }
    }
  });
});
