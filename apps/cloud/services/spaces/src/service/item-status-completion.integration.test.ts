import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { completeItemsInDoneStatus } from "../migrate";
import * as dependencies from "./item-dependencies";
import { create, get, move, setCompleted, splitRecurring, update } from "./items";

const suite = databaseSuite();
let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;
beforeAll(async () => {
  // The repair reads every Space, so it runs in a database of its own.
  if (testInfra.database) database = await useMigratedDatabase("spaces_status");
});
afterAll(() => database?.drop());

const person = async (name: string) => {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`status-${crypto.randomUUID()}`}, 'local', 'user', ${name}) RETURNING id
  `;
  return { kind: "user" as const, id: user!.id };
};
const board = async () => {
  const [space] = await sql<{ id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Status and completion') RETURNING id
  `;
  const column = async (name: string, rank: number, done: boolean) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${name}, ${rank}, ${done}) RETURNING id
    `;
    return row!.id;
  };
  return {
    id: space!.id,
    open: await column("Open", 1024, false),
    review: await column("Review", 2048, false),
    done: await column("Done", 3072, true),
    archived: await column("Archived", 4096, true),
  };
};
const createItem = async (spaceId: string, data: Parameters<typeof create>[0]["data"]) => {
  const created = await create({ spaceId, data, createdBy: null });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};
/** The status of an item is done exactly when the item is completed. */
const state = async (id: string) => {
  const [row] = await sql<{ done: boolean; completed: boolean }[]>`
    SELECT c.is_done AS done, i.completed_at IS NOT NULL AS completed
    FROM spaces.items i JOIN spaces.columns c ON c.id = i.column_id WHERE i.id = ${id}::uuid
  `;
  return row!;
};
const DONE = { done: true, completed: true };
const OPEN = { done: false, completed: false };
const actions = async (id: string) =>
  (await sql<{ action: string }[]>`SELECT action FROM spaces.activity_events WHERE item_id = ${id}::uuid ORDER BY created_at, id`).map(
    (row) => row.action,
  );
const claimBy = async (itemId: string, actor: { kind: "user"; id: string }) => {
  const claim = { id: crypto.randomUUID(), actor, claimedAt: "2026-10-01T09:00:00.000Z" };
  await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${itemId}::uuid, ${claim}::jsonb)`;
  return claim.id;
};

suite("Spaces status and completion are one", () => {
  test("a new item in a done status is completed, and a copy of the rest of a completed series stays so", async () => {
    const space = await board();
    const task = await createItem(space.id, { columnId: space.done, title: "Hang the shelf" });
    expect(await state(task.id)).toEqual(DONE);
    expect(task.completedAt).not.toBeNull();
    expect(await state((await createItem(space.id, { columnId: space.open, title: "Paint the wall" })).id)).toEqual(OPEN);

    const series = await createItem(space.id, {
      columnId: space.done,
      title: "Weekly round",
      startsAt: "2026-10-05T08:00:00Z",
      endsAt: "2026-10-05T09:00:00Z",
      recurrence: { rrule: "FREQ=WEEKLY", dtstart: "2026-10-05T08:00:00Z", exdate: [] },
    });
    const rest = await splitRecurring({
      id: series.id,
      data: { recurrenceId: "2026-10-12T08:00:00Z", startsAt: "2026-10-12T08:00:00Z", endsAt: "2026-10-12T09:00:00Z", allDay: false },
      createdBy: null,
      dateConfig: { timeZone: "UTC", locale: "en" },
    });
    if (!rest.ok) throw new Error(rest.error);
    expect(rest.data.id).not.toBe(series.id);
    expect(await state(rest.data.id)).toEqual(DONE);
  });

  test("choosing a done status completes the item with everything else in the change, an open one reopens it", async () => {
    const space = await board();
    const task = await createItem(space.id, { columnId: space.open, title: "Connect the machine" });
    expect(await update({ id: task.id, data: { columnId: space.done, title: "Connect the new machine" } })).toMatchObject({
      ok: true,
      data: { columnId: space.done, title: "Connect the new machine", completedAt: expect.any(String) },
    });
    expect(await state(task.id)).toEqual(DONE);
    // The next done status is no second completion: the time stays.
    const completedAt = (await get({ id: task.id }))!.completedAt;
    expect((await update({ id: task.id, data: { columnId: space.archived } })).ok).toBe(true);
    expect((await get({ id: task.id }))!.completedAt).toBe(completedAt);
    expect((await update({ id: task.id, data: { columnId: space.review } })).ok).toBe(true);
    expect(await state(task.id)).toEqual(OPEN);
    expect((await actions(task.id)).filter((action) => action !== "task.updated")).toEqual([
      "task.created",
      "task.completed",
      "task.reopened",
    ]);
    // Every other way to a status agrees.
    expect((await move({ id: task.id, columnId: space.done })).ok).toBe(true);
    expect(await state(task.id)).toEqual(DONE);
    expect((await setCompleted({ id: task.id, completed: false })).ok).toBe(true);
    expect(await state(task.id)).toEqual(OPEN);
  });

  test("blockers and a claim guard a status that completes, as they guard the tick", async () => {
    const space = await board();
    const [mira, noor] = [await person("Mira"), await person("Noor")];
    const task = await createItem(space.id, { columnId: space.open, title: "Open the shop" });
    const blocker = await createItem(space.id, { columnId: space.open, title: "Get the keys" });
    expect((await dependencies.add({ itemId: task.id, blockerItemId: blocker.id, spaceId: space.id })).ok).toBe(true);
    expect(await update({ id: task.id, data: { columnId: space.done, title: "Not saved" }, actor: noor })).toEqual({
      ok: false,
      error: "Complete all blocking tasks first",
      status: 409,
    });
    expect(await state(task.id)).toEqual(OPEN);
    expect((await get({ id: task.id }))!.title).toBe("Open the shop");
    expect((await update({ id: blocker.id, data: { columnId: space.done } })).ok).toBe(true);

    const claimId = await claimBy(task.id, mira);
    // Between open statuses anyone may move a claimed task, and it stays claimed.
    expect((await update({ id: task.id, data: { columnId: space.review }, actor: noor })).ok).toBe(true);
    expect((await get({ id: task.id }))!.claim?.id).toBe(claimId);
    expect(await update({ id: task.id, data: { columnId: space.done }, actor: noor })).toMatchObject({ ok: false, status: 409 });
    expect(await state(task.id)).toEqual(OPEN);
    expect((await update({ id: task.id, data: { columnId: space.done, claimId, force: true }, actor: noor })).ok).toBe(true);
    expect(await state(task.id)).toEqual(DONE);
    expect((await get({ id: task.id }))!.claim).toBeNull();
    expect(await actions(task.id)).toContain("task.taken_over");

    // The person who works on it completes it with their own claim, and the claim ends.
    const own = await createItem(space.id, { columnId: space.open, title: "Count the stock" });
    const ownClaim = await claimBy(own.id, mira);
    expect((await update({ id: own.id, data: { columnId: space.done, claimId: ownClaim }, actor: mira })).ok).toBe(true);
    expect((await get({ id: own.id }))!.claim).toBeNull();
    expect(await actions(own.id)).not.toContain("task.taken_over");
  });

  test("a start completes what an older release left open in a done status, once, and touches nothing else", async () => {
    const space = await board();
    const mira = await person("Mira");
    const old = async (columnId: string, completedAt: string | null) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, completed_at, updated_at)
        VALUES (${newShortId()}, ${space.id}::uuid, ${columnId}::uuid, 'From before', 1024, ${completedAt}::timestamptz, '2026-10-02T10:00:00Z')
        RETURNING id
      `;
      return row!.id;
    };
    const left = await old(space.done, null);
    await claimBy(left, mira);
    const completed = await old(space.done, "2026-09-30T10:00:00Z");
    const open = await old(space.open, null);
    expect(await completeItemsInDoneStatus()).toBe(1);
    expect(await get({ id: left })).toMatchObject({
      completedAt: "2026-10-02T10:00:00.000Z",
      updatedAt: "2026-10-02T10:00:00.000Z",
      claim: null,
    });
    expect((await get({ id: completed }))!.completedAt).toBe("2026-09-30T10:00:00.000Z");
    expect(await state(open)).toEqual(OPEN);
    expect(await completeItemsInDoneStatus()).toBe(0);
  });
});
