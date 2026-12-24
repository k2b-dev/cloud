import { afterEach, beforeAll, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "../lib/short-id";
import { migrate } from "../migrate";
import { listCalendar } from "./items";

const suite = databaseSuite();
setDefaultTimeout(60_000);
afterEach(() => setSystemTime());

// A Space's month and week draw what was done in their days too, struck through (mockup v7, the month frame); the
// range is the bound, so a completed series, whose occurrences have no rows of their own, stays out.
suite("Spaces calendar with what was completed in its range", () => {
  beforeAll(migrate);
  test("includeCompleted lists completed items of the range once, and the open read stays as it was", async () => {
    setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
      VALUES (${newShortId()}, 'Completed in range') RETURNING id`;
    let accountId: string | undefined;
    try {
      const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name, rank)
        VALUES (${newShortId()}, ${space!.id}, 'Open', 1024) RETURNING id`;
      const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
        VALUES (${`Completed ${newShortId()}`}, 'agent') RETURNING id`;
      accountId = account!.id;
      const [access] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${accountId}, 'read') RETURNING id`;
      await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}, ${access!.id})`;
      const item = async (title: string, fields: Record<string, unknown>) => {
        const row = {
          short_id: newShortId(),
          space_id: space!.id,
          column_id: column!.id,
          title,
          rank: 1024,
          ...fields,
        };
        const [inserted] = await sql<{ id: string }[]>`INSERT INTO spaces.items ${sql(row)} RETURNING id`;
        return inserted!.id;
      };
      await item("Open task", { deadline: "2026-11-12T10:00:00Z" });
      await item("Done task", { deadline: "2026-11-13T10:00:00Z", completed_at: "2026-11-13T09:00:00Z" });
      await item("Done before the range", { deadline: "2026-10-02T10:00:00Z", completed_at: "2026-10-02T09:00:00Z" });
      await item("Done event", {
        starts_at: "2026-11-16T13:00:00Z",
        ends_at: "2026-11-16T14:00:00Z",
        completed_at: "2026-11-16T14:00:00Z",
      });
      const series = await item("Weekly planning", {
        starts_at: "2026-11-02T09:30:00Z",
        ends_at: "2026-11-02T10:00:00Z",
        recurrence_rrule: "FREQ=WEEKLY",
        recurrence_dtstart: "2026-11-02T09:30:00Z",
      });
      await item("Weekly planning", {
        starts_at: "2026-11-09T09:30:00Z",
        ends_at: "2026-11-09T10:00:00Z",
        recurring_event_id: series,
        recurrence_id: "2026-11-09T09:30:00Z",
        completed_at: "2026-11-09T10:00:00Z",
      });
      await item("Finished series", {
        starts_at: "2026-11-03T08:00:00Z",
        ends_at: "2026-11-03T08:30:00Z",
        recurrence_rrule: "FREQ=WEEKLY",
        recurrence_dtstart: "2026-11-03T08:00:00Z",
        completed_at: "2026-11-10T08:30:00Z",
      });

      const read = (includeCompleted?: boolean) =>
        listCalendar({
          subject: { type: "service_account", serviceAccountId: accountId! },
          spaceId: space!.id,
          from: "2026-11-01T00:00:00Z",
          to: "2026-11-23T00:00:00Z",
          includeCompleted,
        });
      const shown = (items: Awaited<ReturnType<typeof read>>) =>
        items.map((entry) => `${entry.title} ${(entry.startsAt ?? entry.deadline)?.slice(0, 10)} ${entry.completedAt ? "done" : "open"}`);

      expect(shown(await read())).toEqual([
        "Weekly planning 2026-11-02 open",
        "Open task 2026-11-12 open",
        "Weekly planning 2026-11-16 open",
      ]);
      expect(shown(await read(true))).toEqual([
        "Weekly planning 2026-11-02 open",
        "Weekly planning 2026-11-09 done",
        "Open task 2026-11-12 open",
        "Done task 2026-11-13 done",
        "Weekly planning 2026-11-16 open",
        "Done event 2026-11-16 done",
      ]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}`;
      if (accountId) await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}`;
    }
  });
});
