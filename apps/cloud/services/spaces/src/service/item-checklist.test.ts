import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import * as checklist from "./item-checklist";

const suite = databaseSuite();
const actor = { kind: "system" as const, id: null };

suite("Spaces task checklist", () => {
  test("keeps bounded entries ordered and supports label, completion, and deletion changes", async () => {
    const [space] = await sql<{ id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name, color)
      VALUES (${newShortId()}, ${`Checklist ${crypto.randomUUID()}`}, '#6366f1')
      RETURNING id
    `;
    try {
      const [column] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank)
        VALUES (${newShortId()}, ${space!.id}::uuid, 'To do', 1024)
        RETURNING id
      `;
      const [task] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Prepare release', 1024)
        RETURNING id
      `;
      const [event] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, starts_at, ends_at)
        VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Release call', 2048, now(), now() + interval '1 hour')
        RETURNING id
      `;

      const first = await checklist.create({ itemId: task!.id, data: { label: "Write notes" }, actor });
      const second = await checklist.create({ itemId: task!.id, data: { label: "Publish" }, actor });
      const done = await checklist.create({ itemId: task!.id, data: { label: "Read issue", completed: true }, actor });
      expect(first.ok).toBe(true);
      expect(second.ok).toBe(true);
      expect(done.ok && done.data).toMatchObject({ label: "Read issue", completed: true });
      expect((await checklist.list({ itemId: task!.id })).map((entry) => [entry.label, entry.completed])).toEqual([
        ["Write notes", false],
        ["Publish", false],
        ["Read issue", true],
      ]);

      if (!first.ok) return;
      const [internal] = await sql<{ id: string }[]>`
        SELECT id FROM spaces.item_checklist_entries WHERE short_id = ${first.data.id}
      `;
      const updated = await checklist.update({
        itemId: task!.id,
        id: internal!.id,
        data: { label: "Write release notes", completed: true },
        actor,
      });
      expect(updated.ok && updated.data).toMatchObject({ label: "Write release notes", completed: true });
      // Saving the same entry again is no change.
      const again = await checklist.update({
        itemId: task!.id,
        id: internal!.id,
        data: { label: "Write release notes", completed: true },
        actor,
      });
      expect(again.ok).toBe(true);
      expect((await checklist.remove({ itemId: task!.id, id: internal!.id, actor })).ok).toBe(true);
      expect((await checklist.list({ itemId: task!.id })).map((entry) => entry.label)).toEqual(["Publish", "Read issue"]);

      const eventEntry = await checklist.create({ itemId: event!.id, data: { label: "Invalid" }, actor });
      expect(eventEntry.ok).toBe(false);
      if (!eventEntry.ok) expect(eventEntry.status).toBe(404);

      const activity = await sql<{ action: string; entry: string; from: string | null }[]>`
        SELECT action, metadata->>'entry' AS entry, metadata #>> '{changes,entry,from}' AS from
        FROM spaces.activity_events WHERE item_id = ${task!.id} AND action LIKE 'checklist.%' ORDER BY id
      `;
      expect(activity.map((row) => ({ ...row }))).toEqual([
        { action: "checklist.created", entry: "Write notes", from: null },
        { action: "checklist.created", entry: "Publish", from: null },
        { action: "checklist.created", entry: "Read issue", from: null },
        { action: "checklist.completed", entry: "Write release notes", from: "Write notes" },
        { action: "checklist.deleted", entry: "Write release notes", from: null },
      ]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${space!.id}::uuid`;
    }
  });
});
