import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import { claimSourceSwitch, readSourceSwitch, switchStore } from "./switch";

suiteFor("database")("takeover runs", () => {
  beforeAll(async () => {
    await migrate();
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
