import { afterEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import "../../../../../../scripts/fixtures/authorization-preload";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { countCalendarOverdue } from "./items";

const suite = databaseSuite();
const createdSpaces: string[] = [];
let readerId: string | undefined;
afterEach(async () => {
  setSystemTime();
  if (createdSpaces.length) await sql`DELETE FROM spaces.spaces WHERE id IN ${sql(createdSpaces.splice(0))}`;
  if (readerId) {
    await sql`DELETE FROM auth.access WHERE user_id = ${readerId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${readerId}::uuid`;
    readerId = undefined;
  }
});

suite("Spaces calendar overdue count", () => {
  test("counts the open overdue tasks the reader may see, under the calendar's filter, in one statement", async () => {
    setSystemTime(new Date("2026-11-30T10:40:00Z"));
    const dateConfig = { locale: "en", timeZone: "UTC" };
    const [reader] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${crypto.randomUUID()}, 'local', 'user', 'Overdue reader') RETURNING id`;
    readerId = reader!.id;
    const space = async (name: string, granted: boolean) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO spaces.spaces (short_id, name, color) VALUES (${newShortId()}, ${name}, '#15803d') RETURNING id`;
      createdSpaces.push(row!.id);
      const [column] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${row!.id}::uuid, 'Open', 1024) RETURNING id`;
      if (granted) {
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (user_id, permission) VALUES (${reader!.id}::uuid, 'read') RETURNING id`;
        await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${row!.id}::uuid, ${access!.id}::uuid)`;
      }
      return { id: row!.id, columnId: column!.id };
    };
    const own = await space("Overdue planning", true);
    const foreign = await space("Overdue private", false);
    const item = async (
      target: { id: string; columnId: string },
      title: string,
      fields: { deadline?: string; date?: string; start?: string; end?: string; done?: boolean; priority?: string; mine?: boolean },
    ) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, deadline, deadline_date, starts_at, ends_at, priority, completed_at, rank)
        VALUES (${newShortId()}, ${target.id}::uuid, ${target.columnId}::uuid, ${title}, ${fields.deadline ?? null}::timestamptz,
          ${fields.date ?? null}::date, ${fields.start ?? null}::timestamptz, ${fields.end ?? null}::timestamptz, ${fields.priority ?? null},
          ${fields.done ? "2026-11-29T00:00:00Z" : null}::timestamptz, 1024) RETURNING id`;
      if (fields.mine) await sql`INSERT INTO spaces.item_assignees (item_id, user_id) VALUES (${row!.id}::uuid, ${reader!.id}::uuid)`;
    };
    await item(own, "Confirm the hall booking", { deadline: "2026-11-26T17:00:00Z", priority: "urgent", mine: true });
    await item(own, "Send the signed contract", { deadline: "2026-11-27T12:00:00Z", priority: "high" });
    await item(own, "Review the travel budget", { date: "2026-11-28" });
    // Not overdue: done, due today, an event in the past, and another Space the reader cannot see.
    await item(own, "Send the hotel list", { date: "2026-11-29", done: true });
    await item(own, "Draft the agenda", { deadline: "2026-11-30T12:00:00Z" });
    await item(own, "Old meeting", { start: "2026-11-20T09:00:00Z", end: "2026-11-20T10:00:00Z" });
    await item(foreign, "Private overdue", { deadline: "2026-11-20T09:00:00Z" });
    const subject = { type: "user" as const, userId: reader!.id };

    const meter = await meterSql();
    let all: Awaited<ReturnType<typeof countCalendarOverdue>> | undefined;
    const statements = await meter.during(async () => {
      all = await countCalendarOverdue({ subject, spaceId: own.id, dateConfig });
    });
    expect(statements.length).toBe(1);
    expect(all).toEqual({ total: 3, firstTitle: "Confirm the hall booking" });
    expect(await countCalendarOverdue({ subject, spaceId: own.id, dateConfig, priorities: ["high"] })).toEqual({
      total: 1,
      firstTitle: "Send the signed contract",
    });
    expect(await countCalendarOverdue({ subject, spaceId: own.id, dateConfig, assignedTo: "me" })).toEqual({
      total: 1,
      firstTitle: "Confirm the hall booking",
    });
    // Only events in the calendar: nothing is overdue there.
    expect(await countCalendarOverdue({ subject, spaceId: own.id, dateConfig, type: "event" })).toBeNull();
    // No access, no count: the foreign Space reads as empty.
    expect(await countCalendarOverdue({ subject, spaceId: foreign.id, dateConfig })).toEqual({ total: 0, firstTitle: null });
  });
});
