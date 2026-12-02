import { beforeAll, expect, spyOn, test } from "bun:test";
import { lazySync, sql } from "@k2b/cloud";
import { ConflictError } from "@k2b/sync";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { startGridsTestSync } from "../sync-test-utils";
import * as workflowDefinitions from "./workflow-definitions";
import { applyWorkflowRuntimeEvent, getWorkflowTriggerRuntimeState, reconcileWorkflowRuntime } from "./workflow-runtime";
import { deleteTestWorkflowScope, publishTestWorkflowVersion } from "./workflow-test-fixture";

const suite = suiteFor("database", "nats");

suite("workflow schedule cleanup", () => {
  beforeAll(async () => {
    await useMigratedDatabase("grids_schedule_cleanup");
  });
  test.each(["cron", "timezone"] as const)(
    "rejected %s reports a configuration code and advances past the workflow event",
    async (kind) => {
      const stop = await startGridsTestSync();
      const sync = lazySync((instance) => instance)();
      const createScheduler = sync.scheduler.bind(sync);
      const scheduler = createScheduler({ id: "grids:workflows", delivery: { maxAttempts: 4, backoffMs: [5_000, 20_000, 60_000] } });
      const declaration = spyOn(sync, "scheduler").mockImplementation((config) =>
        config.id === "grids:workflows" ? scheduler : createScheduler(config),
      );
      const ownerId = "019a0000-0000-7000-8000-000000000001";
      const baseId = "019a0000-0000-7000-8000-000000000002";
      let workflowId: string | undefined;
      const errors = spyOn(console, "error");
      try {
        await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
        VALUES (${ownerId}::uuid, 'cron-owner', 'local', 'user', 'Cron owner')`;
        await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${baseId}::uuid, 'cron07', 'Cron configuration')`;
        const source = (cron: string) =>
          `triggers:\n  schedule:\n    cron: "${cron}"\n    timezone: UTC\nsteps:\n  - succeed:\n      message: Done`;
        const create = (cron: string) =>
          workflowDefinitions.createWorkflow(
            baseId,
            {
              name: "Scheduled workflow",
              source: source(cron),
              enabled: true,
            },
            ownerId,
          );
        let invalid = await create(kind === "cron" ? "0 3 * * 7" : "0 3 * * 0");
        if (!invalid.ok) throw new Error(invalid.error.message);
        workflowId = invalid.data.id;
        if (kind === "timezone") {
          // A pre-upgrade binder accepted trimmed-valid input but persisted it
          // verbatim. Exercise that retained plan through the real Sync handle.
          await publishTestWorkflowVersion(workflowId, invalid.data.source, {
            ...invalid.data.plan,
            triggers: invalid.data.plan.triggers.map((trigger) => ({ ...trigger, config: { ...trigger.config, timezone: " UTC " } })),
          });
          const legacy = await workflowDefinitions.getWorkflow(workflowId);
          if (!legacy) throw new Error("Legacy workflow disappeared");
          invalid = { ok: true, data: legacy };
        }
        expect(await applyWorkflowRuntimeEvent({ cursor: "invalid-event", data: { workflowId } })).toBe("invalid-event");
        expect(errors).toHaveBeenCalledWith(
          "[grids:workflows]",
          "Workflow schedule configuration is invalid",
          expect.objectContaining({ workflowId, error: expect.stringMatching(kind === "cron" ? /pattern/ : /time.?zone/i) }),
        );
        expect((await getWorkflowTriggerRuntimeState(invalid.data)).schedule).toMatchObject({
          state: "degraded",
          problem: "schedule.configuration_invalid",
          nextRunAt: null,
        });
        const valid = await create("0 3 * * 0");
        if (!valid.ok) throw new Error(valid.error.message);
        expect(await applyWorkflowRuntimeEvent({ cursor: "next-event", data: { workflowId: valid.data.id } })).toBe("next-event");
        expect((await getWorkflowTriggerRuntimeState(valid.data)).schedule?.state).toBe("reconciled");
        const corrected = await workflowDefinitions.updateWorkflow(
          workflowId,
          { source: source("0 3 * * 0") },
          ownerId,
          invalid.data.revision,
        );
        if (!corrected.ok) throw new Error(corrected.error.message);
        expect(await applyWorkflowRuntimeEvent({ cursor: "corrected-event", data: { workflowId } })).toBe("corrected-event");
        expect((await getWorkflowTriggerRuntimeState(corrected.data)).schedule).toMatchObject({ state: "reconciled", problem: null });
        for (const error of [new Error("broker unavailable"), new RangeError("unrelated provisioning failure")]) {
          const creation = spyOn(scheduler, "create").mockRejectedValue(error);
          try {
            await expect(applyWorkflowRuntimeEvent({ cursor: "retry-event", data: { workflowId } })).rejects.toThrow(error.message);
          } finally {
            creation.mockRestore();
          }
        }
      } finally {
        declaration.mockRestore();
        errors.mockRestore();
        try {
          if (workflowId) await scheduler.delete({ id: `grids:workflow:${workflowId}` });
          await deleteTestWorkflowScope(baseId);
          await reconcileWorkflowRuntime();
          await sql`DELETE FROM grids.bases WHERE id=${baseId}::uuid`;
          await sql`DELETE FROM auth.users WHERE id=${ownerId}::uuid`;
        } finally {
          await stop();
        }
      }
    },
  );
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
