import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { serviceAccounts } from "@k2b/cloud/services";
import { databaseSuite, initializeTestPlatform, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testRequest } from "../permissions.test-fixture";
import { grantSpaceAccess, updateSpaceAccessPermission } from "./access";
import * as itemDependencies from "./item-dependencies";
import * as items from "./items";
import * as spaces from "./spaces";
import * as wormholes from "./wormholes";

// Only the application itself can end its objects.
if (testInfra.database) await initializeTestPlatform("spaces");

type Pending = { payload: { a?: true; d?: { type: string; itemId?: string } } };

// Publishing and reading the topic is covered by the platform's own live outbox test.
const suite = databaseSuite();
const spaceIds: string[] = [];
let userId = "";

beforeAll(async () => {
  if (!testInfra.database) return;
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`spaces-live-${crypto.randomUUID()}`}, 'local', 'user', 'Ada Example') RETURNING id`;
  userId = user!.id;
});

afterAll(async () => {
  if (!userId) return;
  if (spaceIds.length > 0) {
    await sql`DELETE FROM events.outbox WHERE app_id = 'spaces' AND ordering_key IN ${sql(spaceIds)}`;
    await sql`DELETE FROM spaces.spaces WHERE id IN ${sql(spaceIds)}`;
  }
  await sql`DELETE FROM auth.access WHERE user_id = ${userId}::uuid`;
  await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
});

const space = async (name: string) => {
  const created = await spaces.create({ data: { name, starter: "tasks", color: "#3b82f6" }, creatorId: userId });
  if (!created.ok) throw new Error(created.error);
  spaceIds.push(created.data.id);
  const [column] = await sql<
    { id: string }[]
  >`SELECT id FROM spaces.columns WHERE space_id = ${created.data.id}::uuid ORDER BY rank LIMIT 1`;
  return { id: created.data.id, columnId: column!.id };
};

const pendingFor = async (spaceId: string) =>
  (await sql<Pending[]>`SELECT payload FROM events.outbox WHERE app_id = 'spaces' AND ordering_key = ${spaceId} ORDER BY seq`).map((row) =>
    row.payload.a ? "access" : row.payload.d,
  );

const shortIdOf = async (itemId: string) =>
  (await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.items WHERE id = ${itemId}::uuid`)[0]!.short_id;

suite("Spaces live updates", () => {
  test("a write and its live update commit together, under the item's public ID", async () => {
    const board = await space("Live board");
    // The creator's grant is an access change of its own.
    expect(await pendingFor(board.id)).toEqual(["access", { type: "access.changed" }]);

    const created = await items.create({
      spaceId: board.id,
      data: { columnId: board.columnId, title: "Write the plan" },
      createdBy: userId,
    });
    if (!created.ok) throw new Error(created.error);
    const itemId = await shortIdOf(created.data.id);
    // A refused change announces nothing.
    expect((await items.move({ id: created.data.id, columnId: board.columnId, afterItemId: created.data.id })).ok).toBe(false);
    expect((await items.setCompleted({ id: created.data.id, completed: true })).ok).toBe(true);
    expect(
      await items.remove({ id: created.data.id, expectedSpaceId: board.id, access: testRequest(crypto.randomUUID()).authority }),
    ).toMatchObject({
      ok: false,
      status: 403,
    });
    expect((await items.remove({ id: created.data.id, expectedSpaceId: board.id, access: testRequest(userId).authority })).ok).toBe(true);

    expect((await pendingFor(board.id)).slice(2)).toEqual([
      { type: "item.created", itemId },
      { type: "item.completed", itemId },
      { type: "item.deleted", itemId },
    ]);
  });

  test("completing, reopening, deleting, or transferring a blocker also announces the tasks it blocks", async () => {
    const board = await space("Live blockers");
    const target = await space("Live blockers target");
    const actor = testRequest(userId);
    const wormhole = await wormholes.create({
      sourceSpaceId: board.id,
      data: { targetColumnId: target.columnId, color: "#6366f1" },
      actor,
    });
    if (!wormhole.ok) throw new Error(wormhole.error);
    const [wormholeRow] = await sql<{ id: string }[]>`SELECT id FROM spaces.wormholes WHERE source_space_id = ${board.id}::uuid`;
    const task = async (title: string) => {
      const created = await items.create({ spaceId: board.id, data: { columnId: board.columnId, title }, createdBy: userId });
      if (!created.ok) throw new Error(created.error);
      return { id: created.data.id, shortId: await shortIdOf(created.data.id) };
    };
    const blocker = await task("Book the venue");
    const dependent = await task("Send the invitations");
    const transferred = await task("Order the catering");
    expect((await itemDependencies.add({ spaceId: board.id, itemId: dependent.id, blockerItemId: blocker.id })).ok).toBe(true);
    expect((await itemDependencies.add({ spaceId: board.id, itemId: dependent.id, blockerItemId: transferred.id })).ok).toBe(true);
    const before = (await pendingFor(board.id)).length;

    expect((await items.setCompleted({ id: blocker.id, completed: true })).ok).toBe(true);
    // Repeating the state changes no dependent.
    expect((await items.setCompleted({ id: blocker.id, completed: true })).ok).toBe(true);
    expect((await items.move({ id: blocker.id, columnId: board.columnId })).ok).toBe(true);
    expect((await items.remove({ id: blocker.id, expectedSpaceId: board.id, access: actor.authority })).ok).toBe(true);
    expect((await wormholes.transfer({ sourceSpaceId: board.id, itemId: transferred.id, wormholeId: wormholeRow!.id, actor })).ok).toBe(
      true,
    );

    const changed = { type: "item.updated", itemId: dependent.shortId };
    expect((await pendingFor(board.id)).slice(before)).toEqual([
      { type: "item.completed", itemId: blocker.shortId },
      changed,
      { type: "item.completed", itemId: blocker.shortId },
      { type: "item.completed", itemId: blocker.shortId },
      changed,
      { type: "item.deleted", itemId: blocker.shortId },
      changed,
      changed,
      { type: "item.transferred", itemId: transferred.shortId },
    ]);
  });

  test("a transfer reaches both Spaces; a deleted Space is an access change", async () => {
    const source = await space("Live source");
    const target = await space("Live target");
    const actor = testRequest(userId);
    const wormhole = await wormholes.create({
      sourceSpaceId: source.id,
      data: { targetColumnId: target.columnId, color: "#6366f1" },
      actor,
    });
    if (!wormhole.ok) throw new Error(wormhole.error);
    const [wormholeRow] = await sql<{ id: string }[]>`SELECT id FROM spaces.wormholes WHERE source_space_id = ${source.id}::uuid`;
    const created = await items.create({ spaceId: source.id, data: { columnId: source.columnId, title: "Hand over" }, createdBy: userId });
    if (!created.ok) throw new Error(created.error);
    const itemId = await shortIdOf(created.data.id);

    const moved = await wormholes.transfer({ sourceSpaceId: source.id, itemId: created.data.id, wormholeId: wormholeRow!.id, actor });
    expect(moved.ok).toBe(true);
    expect(await items.remove({ id: created.data.id, expectedSpaceId: source.id, access: actor.authority })).toMatchObject({
      ok: false,
      status: 404,
    });
    expect((await items.get({ id: created.data.id }))?.spaceId).toBe(target.id);
    expect((await pendingFor(source.id)).slice(2)).toEqual([
      { type: "wormhole.created" },
      { type: "item.created", itemId },
      { type: "item.transferred", itemId },
    ]);
    expect((await pendingFor(target.id)).slice(2)).toEqual([{ type: "item.transferred", itemId }]);

    const [{ shortId }] = await sql<[{ shortId: string }]>`SELECT short_id AS "shortId" FROM spaces.spaces WHERE id = ${target.id}::uuid`;
    const account = await serviceAccounts.createResourceBound({
      name: "Import",
      appId: "spaces",
      resourceType: "space",
      resourceId: shortId,
    });
    if (!account.ok) throw new Error(account.error.message);
    // Its own account may manage it, because the application names the object.
    const principal = { type: "service_account" as const, serviceAccountId: account.data.id };
    const granted = await grantSpaceAccess({ spaceId: target.id, principal, permission: "admin" });
    if (!granted.ok) throw new Error(granted.error.message);
    const managing = { spaceId: target.id, accessId: granted.data.id, permission: "admin" as const };
    expect(await updateSpaceAccessPermission(managing)).toMatchObject({ ok: true });
    const before = (await pendingFor(target.id)).length;
    expect((await spaces.remove({ id: target.id })).ok).toBe(true);
    expect(await serviceAccounts.get({ id: account.data.id })).toBeNull();
    expect((await pendingFor(target.id)).slice(before)).toEqual(["access", { type: "space.deleted" }]);
  });
});
