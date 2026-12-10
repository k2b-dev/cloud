import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accountSource } from "@k2b/cloud/services";
import { SOURCE_CALL_BUDGET_MS } from "@k2b/cloud/services/account-source/budget";
import { processQuiesce, requestSql, withRequestSql } from "../../../../../scripts/fixtures/platform";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import * as snapshots from "./snapshot";
import {
  claimSourceSwitch,
  readSourceSwitch,
  SourceSwitchUnavailable,
  sourceSwitchRuntime,
  startSourceSwitch,
  switchStore,
} from "./switch";

suiteFor("database")("takeover runs", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("freeipa_source_switch");
    await migrate();
  });
  afterAll(async () => {
    await database?.drop();
  });
  beforeEach(async () => {
    await sql`DELETE FROM freeipa.source_switches`;
  });

  test("one run at a time: a second start waits for the lease, and an ended lease passes to the next run", async () => {
    const first = await claimSourceSwitch("00000000-0000-4000-8000-000000000001", null);
    expect(first?.state).toBe("running");
    expect(await claimSourceSwitch("00000000-0000-4000-8000-000000000002", null)).toBeNull();
    await sql`UPDATE freeipa.source_switches SET lease_until = clock_timestamp() - interval '1 second'`;
    const next = await claimSourceSwitch("00000000-0000-4000-8000-000000000002", null);
    expect(next?.id).toBe(first?.id);
    // The run that lost its lease writes nothing more.
    expect(await switchStore.renew(first!.id, "00000000-0000-4000-8000-000000000001")).toBe(false);
    expect(
      await switchStore.fail(first!.id, "00000000-0000-4000-8000-000000000001", { reason: "x", lastReason: null, message: null }),
    ).toBe(false);
    expect(
      await switchStore.fail(first!.id, "00000000-0000-4000-8000-000000000002", {
        reason: "window_not_quiet",
        lastReason: "changed_after_read",
        message: null,
      }),
    ).toBe(true);
    expect(await readSourceSwitch(first!.id)).toMatchObject({
      state: "failed",
      reason: "window_not_quiet",
      lastReason: "changed_after_read",
    });
    // A failed run no longer blocks a new one.
    expect(await claimSourceSwitch("00000000-0000-4000-8000-000000000003", null)).toMatchObject({ state: "running" });
  });

  test("accepted work detaches from its request and maintenance and shutdown both wait for it", async () => {
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const reserve = spyOn(accountSource, "reserveTakeover").mockResolvedValue({
      ok: true,
      data: { switched: false, generation: 1, observedAt: "2030-01-01T00:00:00Z" },
    });
    const read = spyOn(snapshots, "readSourceSnapshot").mockImplementation(async () => {
      expect(requestSql()).toBeUndefined();
      reading.resolve();
      await release.promise;
      await sql`SELECT 1`;
      throw new snapshots.SnapshotRefused("Fixture directory unavailable");
    });
    sourceSwitchRuntime.start();
    const controller = new AbortController();
    let quietDone = false;
    let stopped = false;
    let quiet: Promise<unknown[]> | undefined;
    let stop: Promise<void> | undefined;
    try {
      const response = await withRequestSql(new Request("http://cloud.test/switch", { signal: controller.signal }), async () => {
        const claimed = await startSourceSwitch("ticket-0123456789", null);
        return Response.json(claimed, { status: 202 });
      });
      expect(response.status).toBe(202);
      const claimed = await response.json();
      await reading.promise;
      controller.abort();
      quiet = processQuiesce.quiesce().then((errors) => {
        quietDone = true;
        return errors;
      });
      await expect(startSourceSwitch(null, null)).rejects.toBeInstanceOf(SourceSwitchUnavailable);
      stop = sourceSwitchRuntime.stop().then(() => {
        stopped = true;
      });
      await Bun.sleep(20);
      expect(quietDone).toBe(false);
      expect(stopped).toBe(false);
      release.resolve();
      expect(await quiet).toEqual([]);
      await stop;
      expect(await readSourceSwitch(claimed.id)).toMatchObject({ state: "failed", reason: "directory_unavailable" });
      await expect(startSourceSwitch(null, null)).rejects.toBeInstanceOf(SourceSwitchUnavailable);
      expect(await sql`SELECT id FROM freeipa.source_switches`).toHaveLength(1);
    } finally {
      release.resolve();
      await quiet;
      await stop;
      await sourceSwitchRuntime.stop();
      await processQuiesce.resume();
      read.mockRestore();
      reserve.mockRestore();
    }
  });

  test("a claim waiting on a locked source expires without changing its lease", async () => {
    const owner = "00000000-0000-4000-8000-000000000005";
    const next = "00000000-0000-4000-8000-000000000006";
    const claimed = await claimSourceSwitch(owner, null);
    await sql`UPDATE freeipa.source_switches SET lease_until = clock_timestamp() - interval '1 second'`;
    const holder = await sql.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT id FROM freeipa.source_switches WHERE id = ${claimed!.id}::uuid FOR UPDATE`;
      const started = performance.now();
      await expect(claimSourceSwitch(next, null)).rejects.toBeInstanceOf(SourceSwitchUnavailable);
      expect(performance.now() - started).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
    } finally {
      await holder`ROLLBACK`;
      holder.release();
    }
    const [stored] = await sql<{ lease_owner: string }[]>`SELECT lease_owner FROM freeipa.source_switches WHERE id = ${claimed!.id}::uuid`;
    expect(stored?.lease_owner).toBe(owner);
  }, 15_000);

  test("a finished run keeps its report and never a ticket", async () => {
    const owner = "00000000-0000-4000-8000-000000000004";
    const run = await claimSourceSwitch(owner, null);
    const report = {
      fingerprint: "f".repeat(64),
      result: {
        accounts: { created: 1, updated: 0, removed: 0, skipped: 0 },
        groups: { created: 0, updated: 0, deleted: 0 },
        memberships: 0,
        conflicts: [],
        protectedAdmins: [],
      },
    };
    expect(await switchStore.finish(run!.id, owner, report)).toBe(true);
    expect(await readSourceSwitch(run!.id)).toMatchObject({ state: "switched", report });
    // Stored as a JSON object, not as a string of JSON.
    expect((await sql`SELECT jsonb_typeof(report) AS type FROM freeipa.source_switches WHERE id = ${run!.id}::uuid`)[0]?.type).toBe(
      "object",
    );
    const columns = await sql<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'freeipa' AND table_name = 'source_switches'`;
    expect(columns.map((column) => column.column_name)).not.toContain("ticket");
  });
});
