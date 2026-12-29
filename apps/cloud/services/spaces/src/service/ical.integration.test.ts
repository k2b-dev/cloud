import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { readEvents } from "./calendar-file.test-fixture";
import { generate } from "./ical";

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
afterEach(() => setSystemTime());

suite("the subscribed calendar of a Space", () => {
  test("shows what the calendar in Spaces shows, on the clock of the installation", async () => {
    const readSetting = coreSettings.get;
    const settings = spyOn(coreSettings, "get").mockImplementation((async (key: string, options?: never) =>
      key === "app.timezone" ? "Europe/Berlin" : readSetting(key, options)) as typeof coreSettings.get);
    const [space] = await sql<{ id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name, color) VALUES (${newShortId()}, 'Calendar feed', '#3b82f6') RETURNING id
    `;
    if (!space) throw new Error("Expected fixture Space");
    try {
      const [column] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${space.id}::uuid, 'Calendar', 1024) RETURNING id
      `;
      type Fields = { rrule?: string; exdate?: string[]; allDay?: boolean; series?: string; original?: string; done?: boolean };
      const add = async (start: string, end: string, fields: Fields = {}): Promise<string> => {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO spaces.items (
            short_id, space_id, column_id, title, rank, starts_at, ends_at, all_day, recurrence_rrule, recurrence_dtstart, recurrence_exdate,
            recurring_event_id, recurrence_id, completed_at
          ) VALUES (
            ${newShortId()}, ${space.id}::uuid, ${column!.id}::uuid, 'Event', 1024, ${start}::timestamptz, ${end}::timestamptz,
            ${fields.allDay ?? false}, ${fields.rrule ?? null}, ${fields.rrule ? start : null}::timestamptz,
            ${fields.exdate ? `{${fields.exdate.join(",")}}` : null}::timestamptz[], ${fields.series ?? null}::uuid,
            ${fields.original ?? null}::timestamptz, ${fields.done ? "2026-10-01T00:00:00Z" : null}::timestamptz
          ) RETURNING id
        `;
        return row!.id;
      };
      const weekly = await add("2026-10-05T07:00:00Z", "2026-10-05T08:00:00Z", {
        rrule: "FREQ=WEEKLY;COUNT=5",
        exdate: ["2026-10-12T07:00:00Z"],
      });
      await add("2026-10-20T13:00:00Z", "2026-10-20T14:00:00Z", { series: weekly, original: "2026-10-19T07:00:00Z" });
      // A completed event of a series is not in the calendar, neither at its new time nor at its original one.
      await add("2026-10-27T13:00:00Z", "2026-10-27T14:00:00Z", { series: weekly, original: "2026-10-26T08:00:00Z", done: true });
      const days = await add("2026-11-09T23:00:00Z", "2026-11-10T22:59:59.999Z", { rrule: "FREQ=DAILY;COUNT=2", allDay: true });
      await add("2026-11-14T23:00:00Z", "2026-11-15T22:59:59.999Z", { series: days, original: "2026-11-10T23:00:00Z", allDay: true });
      // The changed event of a series that is no longer one, and of one that is completed, belongs to nothing.
      const single = await add("2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z");
      await add("2026-12-08T10:00:00Z", "2026-12-08T11:00:00Z", { series: single, original: "2026-12-08T08:00:00Z" });
      const done = await add("2026-12-02T08:00:00Z", "2026-12-02T09:00:00Z", { rrule: "FREQ=WEEKLY", done: true });
      await add("2026-12-09T10:00:00Z", "2026-12-09T11:00:00Z", { series: done, original: "2026-12-09T08:00:00Z" });

      const file = await generate({ spaceId: space.id, baseUrl: "https://cloud.test" });
      expect(readEvents(file, "2026", "2028")).toEqual([
        "2026-10-05T07:00:00.000Z/2026-10-05T08:00:00.000Z",
        "2026-10-20T13:00:00.000Z/2026-10-20T14:00:00.000Z",
        "2026-11-02T08:00:00.000Z/2026-11-02T09:00:00.000Z",
        "2026-11-10/2026-11-11",
        "2026-11-15/2026-11-16",
        "2026-12-01T08:00:00.000Z/2026-12-01T09:00:00.000Z",
      ]);
      expect(file.match(/^RECURRENCE-ID.*$/gmu)).toHaveLength(2);
    } finally {
      settings.mockRestore();
      await sql`DELETE FROM spaces.spaces WHERE id = ${space.id}::uuid`;
    }
  });
});
