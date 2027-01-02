import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { migrate } from "../migrate";
import * as activity from "./activity";
import * as attachments from "./item-attachments";
import * as items from "./items";

const suite = databaseSuite();
suite("Spaces mutations record presentation facts in their transaction", () => {
  const spaceId = crypto.randomUUID(),
    userId = crypto.randomUUID(),
    accessId = crypto.randomUUID();
  const columns = [crypto.randomUUID(), crypto.randomUUID()];
  const actor = { kind: "user" as const, id: userId };
  beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
  afterEach(() => setSystemTime());
  beforeAll(async () => {
    await migrate();
    await sql`INSERT INTO auth.users (id, uid, display_name, provider, profile) VALUES (${userId}::uuid, ${`activity-${userId}`}, 'Mara', 'local', 'user')`;
    await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${spaceId}::uuid, ${testShortId()}, 'Activity recording')`;
    for (const [index, id] of columns.entries())
      await sql`INSERT INTO spaces.columns (id, short_id, space_id, name, rank) VALUES (${id}::uuid, ${testShortId()}, ${spaceId}::uuid, ${index ? "In review" : "Open"}, ${(index + 1) * 1024})`;
    await sql`INSERT INTO auth.access (id, user_id, permission) VALUES (${accessId}::uuid, ${userId}::uuid, 'write')`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${accessId}::uuid)`;
  });
  afterAll(async () => {
    await sql`DELETE FROM events.outbox WHERE app_id = 'spaces' AND ordering_key = ${spaceId}`;
    await sql`DELETE FROM spaces.spaces WHERE id = ${spaceId}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });
  const task = async () => {
    const [entry] = await sql<
      { id: string }[]
    >`INSERT INTO spaces.items (short_id, space_id, column_id, title) VALUES (${testShortId()}, ${spaceId}::uuid, ${columns[0]!}::uuid, 'Task') RETURNING id`;
    return entry!.id;
  };
  const recorded = async (id: string, action: string) => {
    const [row] = await sql<
      { metadata: Record<string, unknown>; actor_kind: string; actor_id: string }[]
    >`SELECT metadata, actor_kind, actor_id FROM spaces.activity_events WHERE item_id = ${id}::uuid AND action = ${action} ORDER BY id DESC LIMIT 1`;
    if (!row) throw new Error("Missing recorded event");
    return row;
  };
  test("updates retain changed fields, dates, target status and principal differences", async () => {
    const id = await task();
    expect((await items.update({ id, actor, data: { deadline: "2026-10-23", description: "Private description" } })).ok).toBeTrue();
    expect((await recorded(id, "task.updated")).metadata).toMatchObject({
      changed: ["description"],
      changes: { deadline: { from: null, to: "2026-10-23" } },
    });
    expect(JSON.stringify((await recorded(id, "task.updated")).metadata)).not.toContain("Private description");
    expect((await items.move({ id, actor, columnId: columns[1]! })).ok).toBeTrue();
    expect((await recorded(id, "item.moved")).metadata).toMatchObject({ columnId: columns[1], columnName: "In review" });
    expect((await items.setAssignees({ id, actor, userIds: [userId] })).ok).toBeTrue();
    expect((await recorded(id, "item.assignees.updated")).metadata).toMatchObject({ added: [userId], removed: [] });
    expect((await items.setAssignees({ id, actor, userIds: [] })).ok).toBeTrue();
    expect((await recorded(id, "item.assignees.updated")).metadata).toMatchObject({ added: [], removed: [userId] });
  });
  const history = async (id: string) =>
    (await activity.list({ subject: { type: "user", userId }, spaceId, itemId: id, changes: true, locale: "en" })).items;
  test("a change keeps the value before and after, tags included, and a save without a change leaves no entry", async () => {
    const id = await task();
    const tag = async (name: string) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO spaces.tags (short_id, space_id, name, color) VALUES (${testShortId()}, ${spaceId}::uuid, ${name}, '#3b82f6') RETURNING id
      `;
      return { id: row!.id, name };
    };
    const [urgent, later] = [await tag("Urgent"), await tag("Later")];
    const update = async (data: Parameters<typeof items.update>[0]["data"]) =>
      expect((await items.update({ id, actor, data })).ok).toBeTrue();

    // The open item saves its whole form, whether or not something changed.
    await update({ title: "Task", description: null, priority: null, tagIds: [], assigneeIds: [], deadline: null });
    expect(await history(id)).toEqual([]);

    await update({ tagIds: [urgent.id] });
    expect(await history(id)).toMatchObject([
      { action: "task.updated", occurrenceCount: 1, metadata: { changed: ["tags"] }, changes: { tags: { from: [], to: [urgent] } } },
    ]);

    // One hour is one entry: it says what was before the first change and what is after the last.
    await update({ priority: "low", estimatedDurationMinutes: 30, assigneeIds: [userId] });
    await update({ priority: "high", tagIds: [later.id] });
    const [entry, ...others] = await history(id);
    expect(others).toEqual([]);
    expect(entry?.changes).toEqual({
      tags: { from: [], to: [later] },
      priority: { from: null, to: "high" },
      estimate: { from: null, to: 30 },
      assignees: { from: [], to: [userId] },
    });
    expect((await activity.assigneeNames([entry!], "en")).get(userId)).toBe("Mara");

    // There and back within the hour is no change.
    await update({ priority: null, estimatedDurationMinutes: null, assigneeIds: [], tagIds: [] });
    expect(await history(id)).toEqual([]);

    // The values stay with who asks for an item's history.
    await update({ columnId: columns[1]!, title: "Renamed" });
    const [plain] = (await activity.list({ subject: { type: "user", userId }, spaceId, itemId: id, locale: "en" })).items;
    expect(plain).not.toHaveProperty("changes");
    expect(plain?.metadata).toMatchObject({ changed: ["columnId", "title"], columnId: columns[1], columnName: "In review" });
    expect((await history(id))[0]?.changes).toMatchObject({
      title: { from: "Task", to: "Renamed" },
      status: { from: { id: columns[0], name: "Open" }, to: { id: columns[1], name: "In review" } },
    });
  });
  test("an entry says only what its own writes did when someone else, or another way, set the value in between", async () => {
    const otherId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, display_name, provider, profile) VALUES (${otherId}::uuid, ${`activity-${otherId}`}, 'Ben', 'local', 'user')`;
    const ben = { kind: "user" as const, id: otherId };
    const due = async (id: string, who: typeof actor, deadline: string) => {
      setSystemTime(new Date(Date.now() + 60_000));
      expect((await items.update({ id, actor: who, data: { deadline } })).ok).toBeTrue();
    };
    const deadlines = async (id: string) =>
      (await history(id)).map((entry) => [entry.actor.displayName, entry.changes?.deadline?.from ?? null, entry.changes?.deadline?.to]);
    try {
      const id = await task();
      await due(id, actor, "2026-10-26");
      await due(id, ben, "2026-10-28");
      await due(id, actor, "2026-10-23");
      await due(id, actor, "2026-10-29");
      expect(await deadlines(id)).toEqual([
        ["Mara", "2026-10-28", "2026-10-29"],
        ["Ben", "2026-10-26", "2026-10-28"],
        ["Mara", null, "2026-10-26"],
      ]);

      // The board moves, the open item changes the status and the board moves back.
      const moved = await task();
      const step = async (change: Promise<{ ok: boolean }>) => {
        expect((await change).ok).toBeTrue();
        setSystemTime(new Date(Date.now() + 60_000));
      };
      await step(items.move({ id: moved, actor, columnId: columns[1]! }));
      await step(items.update({ id: moved, actor, data: { columnId: columns[0]! } }));
      await step(items.move({ id: moved, actor, columnId: columns[1]! }));
      await step(items.update({ id: moved, actor, data: { columnId: columns[0]! } }));
      expect((await history(moved)).map((entry) => [entry.action, entry.changes?.status?.to?.name])).toEqual([
        ["task.updated", "Open"],
        ["item.moved", "In review"],
        ["task.updated", "Open"],
        ["item.moved", "In review"],
      ]);
    } finally {
      await sql`DELETE FROM auth.users WHERE id = ${otherId}::uuid`;
    }
  });
  test("a task that moved to another Space begins a new entry there", async () => {
    const id = await task();
    const elsewhere = crypto.randomUUID();
    await sql`INSERT INTO spaces.spaces (id, short_id, name) VALUES (${elsewhere}::uuid, ${testShortId()}, 'Elsewhere')`;
    try {
      const change = (space: string, field: string) =>
        activity.record({
          spaceId: space,
          itemId: id,
          actor,
          action: "task.updated",
          metadata: { changed: [], changes: { [field]: { from: null, to: "high" } } },
          bucketStartedAt: new Date("2026-10-24T12:00:00Z"),
        });
      await change(spaceId, "priority");
      await change(elsewhere, "location");
      const rows = await sql<{ space_id: string; fields: string[] }[]>`
        SELECT space_id, ARRAY(SELECT jsonb_object_keys(metadata->'changes')) AS fields
        FROM spaces.activity_events WHERE item_id = ${id}::uuid ORDER BY id`;
      expect(rows.map((row) => [row.space_id, ...row.fields])).toEqual([
        [spaceId, "priority"],
        [elsewhere, "location"],
      ]);
    } finally {
      await sql`DELETE FROM spaces.spaces WHERE id = ${elsewhere}::uuid`;
    }
  });
  test("moving a series is a new time, not a new repetition, and completing says the status it brought", async () => {
    const created = await items.create({
      spaceId,
      data: {
        columnId: columns[0]!,
        title: "Weekly",
        startsAt: "2026-10-26T08:00:00.000Z",
        endsAt: "2026-10-26T09:00:00.000Z",
        recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO", dtstart: "2026-10-26T08:00:00.000Z", exdate: [] },
      },
      createdBy: userId,
      actor,
    });
    if (!created.ok) throw new Error(created.error);
    const { id } = created.data;
    expect((await items.update({ id, actor, data: { startsAt: "2026-10-27T08:00:00Z", endsAt: "2026-10-27T09:00:00Z" } })).ok).toBeTrue();
    const [entry] = await history(id);
    expect(entry?.metadata.changed).toEqual(["startsAt", "endsAt"]);
    expect(Object.keys(entry?.changes ?? {})).toEqual(["schedule"]);

    await sql`UPDATE spaces.columns SET is_done = true WHERE id = ${columns[1]!}::uuid`;
    try {
      const done = await task();
      await sql`UPDATE spaces.items SET completed_at = now() WHERE id = ${done}::uuid`;
      expect((await items.setCompleted({ id: done, actor, completed: true })).ok).toBeTrue();
      expect((await items.setCompleted({ id: done, actor, completed: true })).ok).toBeTrue();
      expect((await history(done)).map((row) => [row.action, row.changes?.status?.to?.name])).toEqual([["task.completed", "In review"]]);
    } finally {
      await sql`UPDATE spaces.columns SET is_done = false WHERE id = ${columns[1]!}::uuid`;
    }
  });
  test("tags, people and completion set on their own record a difference only", async () => {
    const id = await task();
    const [tag] = await sql<{ id: string }[]>`
      INSERT INTO spaces.tags (short_id, space_id, name, color) VALUES (${testShortId()}, ${spaceId}::uuid, 'Alone', '#3b82f6') RETURNING id
    `;
    for (let round = 0; round < 2; round++) {
      expect((await items.setTags({ id, actor, tagIds: [tag!.id] })).ok).toBeTrue();
      expect((await items.setAssignees({ id, actor, userIds: [userId] })).ok).toBeTrue();
      expect((await items.setCompleted({ id, actor, completed: true })).ok).toBeTrue();
    }
    expect((await history(id)).map(({ action, changes }) => ({ action, changes }))).toEqual([
      { action: "task.completed", changes: undefined },
      { action: "item.assignees.updated", changes: { assignees: { from: [], to: [userId] } } },
      { action: "item.tags.updated", changes: { tags: { from: [], to: [{ id: tag!.id, name: "Alone" }] } } },
    ]);
  });
  test("work behind a change stays with its row, marks the created item and never merges with manual edits", async () => {
    const origin = { type: "example.job", id: "j1~r1" };
    const created = await items.create({
      spaceId,
      data: { columnId: columns[0]!, title: "From a job" },
      createdBy: userId,
      actor: { ...actor, origin },
    });
    if (!created.ok) throw new Error("Item not created");
    const id = created.data.id;
    expect((await recorded(id, "task.created")).metadata).toMatchObject({ origin });
    const [row] = await sql<{ created_by_workload: boolean }[]>`SELECT created_by_workload FROM spaces.items WHERE id = ${id}::uuid`;
    expect(row?.created_by_workload).toBeTrue();

    expect((await items.update({ id, actor: { ...actor, origin }, data: { description: "By the job" } })).ok).toBeTrue();
    expect((await items.update({ id, actor, data: { description: "By hand" } })).ok).toBeTrue();
    const updates = await sql<{ origin: unknown }[]>`SELECT metadata->'origin' AS origin FROM spaces.activity_events
      WHERE item_id = ${id}::uuid AND action = 'task.updated' ORDER BY id`;
    expect(updates).toHaveLength(2);
    expect(updates[1]?.origin).toBeNull();
  });
  test("attachments preserve filename and actual actor on add and delete", async () => {
    const id = await task();
    const uploaded = await attachments.upload({
      itemId: id,
      spaceId,
      actor,
      userId,
      filename: "Raumplan-v3.pdf",
      mimeType: "application/pdf",
      content: new TextEncoder().encode("fixture"),
    });
    if (!uploaded.ok) throw new Error(uploaded.error);
    expect(await recorded(id, "attachment.added")).toMatchObject({
      metadata: { filename: "Raumplan-v3.pdf" },
      actor_kind: "user",
      actor_id: userId,
    });
    expect((await attachments.remove({ shortId: uploaded.data.id, itemId: id, spaceId, actor })).ok).toBeTrue();
    expect(await recorded(id, "attachment.deleted")).toMatchObject({
      metadata: { filename: "Raumplan-v3.pdf" },
      actor_kind: "user",
      actor_id: userId,
    });
    const [count] = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM spaces.item_attachments WHERE item_id = ${id}::uuid`;
    expect(count?.n).toBe(0);
  });
});
