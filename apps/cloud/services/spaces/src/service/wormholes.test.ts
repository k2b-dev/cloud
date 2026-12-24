import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { PermissionLevel } from "@k2b/cloud/server";
import { createPermissionContext } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { testAuthority, testRequest } from "../permissions.test-fixture";
import * as columns from "./columns";
import * as spaces from "./spaces";
import { create, listDestinations, remove, reorder, transfer, update, type WormholeActor } from "./wormholes";

type Fixture = {
  sourceSpaceId: string;
  targetSpaceId: string;
  sourceColumnId: string;
  targetColumnId: string;
  actorUserId: string;
  keptUserId: string;
  removedUserId: string;
  accessIds: string[];
};

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

const insertUser = async (suffix: string, label: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (${`spaces-wormhole-${label}-${suffix}`}, 'local', 'user', ${`Wormhole ${label}`}, ${`${label}.${suffix}@example.test`})
    RETURNING id
  `;
  return row!.id;
};

const grant = async (spaceId: string, userId: string, permission: PermissionLevel) => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id
  `;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
  return access!.id;
};

const createFixture = async (targetPermission: PermissionLevel = "admin"): Promise<Fixture> => {
  const suffix = crypto.randomUUID();
  const actorUserId = await insertUser(suffix, "actor");
  const keptUserId = await insertUser(suffix, "kept");
  const removedUserId = await insertUser(suffix, "removed");
  const [source] = await sql<{ id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name, color) VALUES (${newShortId()}, ${`Source ${suffix}`}, '#3b82f6') RETURNING id
  `;
  const [target] = await sql<{ id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name, color) VALUES (${newShortId()}, ${`Target ${suffix}`}, '#10b981') RETURNING id
  `;
  const [sourceColumn] = await sql<{ id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank) VALUES (${newShortId()}, ${source!.id}::uuid, 'To do', 1024) RETURNING id
  `;
  const [targetColumn] = await sql<{ id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done) VALUES (${newShortId()}, ${target!.id}::uuid, 'Done', 1024, true) RETURNING id
  `;
  const accessIds = [
    await grant(source!.id, actorUserId, "admin"),
    await grant(target!.id, actorUserId, targetPermission),
    await grant(target!.id, keptUserId, "read"),
  ];
  return {
    sourceSpaceId: source!.id,
    targetSpaceId: target!.id,
    sourceColumnId: sourceColumn!.id,
    targetColumnId: targetColumn!.id,
    actorUserId,
    keptUserId,
    removedUserId,
    accessIds,
  };
};

const cleanup = async (fixture: Fixture) => {
  await sql`DELETE FROM spaces.spaces WHERE id IN (${fixture.sourceSpaceId}::uuid, ${fixture.targetSpaceId}::uuid)`;
  await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(fixture.accessIds)}::uuid[])`;
  await sql`
    DELETE FROM auth.users
    WHERE id IN (${fixture.actorUserId}::uuid, ${fixture.keptUserId}::uuid, ${fixture.removedUserId}::uuid)
  `;
};

const actorFor = (fixture: Fixture): WormholeActor => testRequest(fixture.actorUserId);

suite("Spaces wormholes", () => {
  test("destination columns keep their payload and order in a constant read budget (DATA-13)", async () => {
    const fixture = await createFixture();
    const extraIds: string[] = [];
    const meter = await meterSql();
    try {
      await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank, color)
        VALUES (${newShortId()}, ${fixture.targetSpaceId}::uuid, 'First', 4, '#ef4444'),
          (${newShortId()}, ${fixture.targetSpaceId}::uuid, 'Last', 10240, '#22c55e')`;
      const read = () => listDestinations({ sourceSpaceId: fixture.sourceSpaceId, actor: actorFor(fixture) });
      const one = await meter.during(read);
      for (const [index, permission] of ["admin", "admin", "admin", "read", null].entries()) {
        const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name, color)
          VALUES (${newShortId()}, ${`Destination ${index}`}, '#3b82f6') RETURNING id`;
        extraIds.push(space!.id);
        await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank)
          VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024)`;
        if (permission === "admin" || permission === "read")
          fixture.accessIds.push(await grant(space!.id, fixture.actorUserId, permission));
      }
      const several = await meter.during(read);
      console.log(`wormhole destinations: one=${one.length}, several=${several.length} statements`);
      expect(one).toHaveLength(3);
      expect(several.length).toBe(one.length);
      const destinations = await read();
      if (!destinations.ok) throw new Error(destinations.error);
      const reachable = (
        await spaces.listPage({
          subject: actorFor(fixture).authority.accessSubject,
          requiredLevel: "admin",
          pagination: { page: 1, perPage: 50 },
        })
      ).items.filter((space) => space.id !== fixture.sourceSpaceId);
      expect(destinations.data).toEqual(
        await Promise.all(
          reachable.map(async (space) => ({
            spaceId: space.id,
            spaceName: space.name,
            spaceColor: space.color,
            columns: await columns.list({ spaceId: space.id }),
          })),
        ),
      );
      expect(destinations.data).toHaveLength(4);
      expect(destinations.data.some((destination) => extraIds.slice(3).includes(destination.spaceId))).toBe(false);
      expect(
        destinations.data.find((destination) => destination.spaceId === fixture.targetSpaceId)?.columns.map((column) => column.name),
      ).toEqual(["First", "Done", "Last"]);

      // #5130: one read is a page, whatever the actor administers: the first `limit` by name, a search, or one Space
      // named by its ID; each in the same statements.
      const page = (params: { query?: string; spaceShortIds?: string[]; limit?: number }) =>
        listDestinations({ sourceSpaceId: fixture.sourceSpaceId, actor: actorFor(fixture), ...params });
      const names = async (params: Parameters<typeof page>[0]) => {
        const result = await page(params);
        if (!result.ok) throw new Error(result.error);
        return result.data.map((destination) => destination.spaceName);
      };
      expect(await names({ limit: 2 })).toEqual(reachable.slice(0, 2).map((space) => space.name));
      expect(await names({ query: "Destination 1" })).toEqual(["Destination 1"]);
      const [named] = await sql<{ short_id: string }[]>`SELECT short_id FROM spaces.spaces WHERE id = ${extraIds[2]!}::uuid`;
      expect(await names({ spaceShortIds: [named!.short_id] })).toEqual(["Destination 2"]);
      expect(await names({ query: "Destination 3" })).toEqual([]);
      expect((await meter.during(() => page({ limit: 2 }))).length).toBe(one.length);
      expect((await meter.during(() => page({ query: "Destination" }))).length).toBe(one.length);
    } finally {
      await meter.close();
      await sql`DELETE FROM spaces.spaces WHERE id = ANY(${toPgUuidArray(extraIds)}::uuid[])`;
      await cleanup(fixture);
    }
  });

  test("an update keeps the original actor, wormhole and changes while awaiting Admin", async () => {
    const fixture = await createFixture();
    try {
      const { sourceSpaceId, targetColumnId } = fixture;
      const actor = actorFor(fixture);
      const [other] = await sql<{ id: string }[]>`
        INSERT INTO spaces.columns (short_id, space_id, name, rank)
        VALUES (${newShortId()}, ${fixture.targetSpaceId}::uuid, 'Other', 2048) RETURNING id
      `;
      const first = await create({ sourceSpaceId, actor, data: { targetColumnId, color: "#6366f1" } });
      const second = await create({ sourceSpaceId, actor, data: { targetColumnId: other!.id, color: "#6366f1" } });
      if (!first.ok || !second.ok) throw new Error("Expected two wormholes");
      const input = { actor, sourceSpaceId, id: first.data.id, data: { targetColumnId, color: "#22c55e" } };
      const pending = update(input);
      input.id = second.data.id;
      input.actor = testRequest(fixture.keptUserId);
      actor.authority.accessSubject = input.actor.authority.accessSubject;
      input.data.targetColumnId = other!.id;
      input.data.color = "#ef4444";
      expect(await pending).toMatchObject({
        ok: true,
        data: { id: first.data.id, target: { columnId: targetColumnId }, color: "#22c55e" },
      });
    } finally {
      await cleanup(fixture);
    }
  });

  test("reordering uses the original Space and order even if the caller changes both", async () => {
    const fixture = await createFixture();
    try {
      const actor = actorFor(fixture);
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor,
      });
      if (!created.ok) throw new Error(created.error);
      const input = { actor, sourceSpaceId: fixture.sourceSpaceId, wormholeIds: [created.data.id] };
      const pending = reorder(input);
      input.sourceSpaceId = fixture.targetSpaceId;
      input.wormholeIds[0] = fixture.targetColumnId;
      expect((await pending).ok).toBe(true);
    } finally {
      await cleanup(fixture);
    }
  });

  test("deletion keeps the requested row and rechecks Admin after waiting for its lock", async () => {
    const fixture = await createFixture();
    try {
      const actor = actorFor(fixture);
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor,
      });
      if (!created.ok) throw new Error(created.error);
      const input = { actor, sourceSpaceId: fixture.sourceSpaceId, id: created.data.id };
      const { pending } = await sql.begin(async (tx) => {
        const [owner] = await tx<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid FROM spaces.wormholes WHERE id=${input.id}::uuid FOR UPDATE`;
        const pending = remove(input);
        const deadline = Date.now() + 2000;
        while (true) {
          const [waiting] = await sql`SELECT 1 FROM pg_stat_activity WHERE ${owner!.pid}::int=ANY(pg_blocking_pids(pid))`;
          if (waiting) break;
          if (Date.now() >= deadline) throw new Error("Deletion did not wait for the wormhole");
          await Bun.sleep(10);
        }
        await tx`UPDATE auth.access SET permission='write' WHERE id=${fixture.accessIds[0]!}::uuid`;
        return { pending };
      });
      expect(await pending).toMatchObject({ ok: false, status: 403 });
      await sql`UPDATE auth.access SET permission='admin' WHERE id=${fixture.accessIds[0]!}::uuid`;
      const deleting = remove(input);
      input.id = crypto.randomUUID();
      input.sourceSpaceId = fixture.targetSpaceId;
      expect((await deleting).ok).toBe(true);
    } finally {
      await cleanup(fixture);
    }
  });

  test("does not grant implicit destination access", async () => {
    const fixture = await createFixture("none");
    const actor = actorFor(fixture);
    try {
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor,
      });
      expect(created.ok).toBe(false);
      if (!created.ok) expect(created.status).toBe(403);
    } finally {
      await cleanup(fixture);
    }
  });

  test("rejects a wormhole back into its source Space", async () => {
    const fixture = await createFixture();
    try {
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.sourceColumnId, color: "#6366f1" },
        actor: actorFor(fixture),
      });
      expect(created.ok).toBe(false);
      if (!created.ok) {
        expect(created.status).toBe(400);
        expect(created.error).toBe("A wormhole must lead to another space");
      }
    } finally {
      await cleanup(fixture);
    }
  });

  test("atomically transfers one item and cleans source-scoped relations", async () => {
    const fixture = await createFixture();
    try {
      const [item] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, description, rank)
        VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, ${fixture.sourceColumnId}::uuid, 'Transfer me', 'Keep this', 1024)
        RETURNING id
      `;
      const [tag] = await sql<{ id: string }[]>`
        INSERT INTO spaces.tags (short_id, space_id, name, color)
        VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, 'Source only', '#ef4444') RETURNING id
      `;
      await sql`INSERT INTO spaces.item_tags (item_id, tag_id) VALUES (${item!.id}::uuid, ${tag!.id}::uuid)`;
      await sql`
        INSERT INTO spaces.item_assignees (item_id, user_id)
        VALUES (${item!.id}::uuid, ${fixture.keptUserId}::uuid), (${item!.id}::uuid, ${fixture.removedUserId}::uuid)
      `;
      await sql`INSERT INTO spaces.comments (short_id, item_id, user_id, content) VALUES (${newShortId()}, ${item!.id}::uuid, ${fixture.actorUserId}::uuid, 'Keep me')`;
      const [blocker] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank)
        VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, ${fixture.sourceColumnId}::uuid, 'Source blocker', 512)
        RETURNING id
      `;
      await sql`
        INSERT INTO spaces.item_dependencies (item_id, blocker_item_id)
        VALUES (${item!.id}::uuid, ${blocker!.id}::uuid)
      `;

      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor: actorFor(fixture),
      });
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error(created.error);

      const result = await transfer({
        sourceSpaceId: fixture.sourceSpaceId,
        itemId: item!.id,
        wormholeId: created.data.id,
        actor: actorFor(fixture),
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      expect(result.data.item.id).toBe(item!.id);
      expect(result.data.item.spaceId).toBe(fixture.targetSpaceId);
      expect(result.data.item.columnId).toBe(fixture.targetColumnId);
      expect(result.data.item.completedAt).not.toBeNull();
      expect(result.data.item.tags).toEqual([]);
      expect(result.data.item.assignees?.map((assignee) => assignee.id)).toEqual([fixture.keptUserId]);
      expect(result.data.removedTagCount).toBe(1);
      expect(result.data.removedAssigneeCount).toBe(1);
      expect(result.data.removedDependencyCount).toBe(1);

      const [dependencyCount] = await sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM spaces.item_dependencies
        WHERE item_id = ${item!.id}::uuid OR blocker_item_id = ${item!.id}::uuid
      `;
      expect(dependencyCount?.count).toBe(0);

      const [commentCount] = await sql<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM spaces.comments WHERE item_id = ${item!.id}::uuid
      `;
      expect(commentCount?.count).toBe(1);

      const [authenticatedAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id
      `;
      await sql`
        INSERT INTO spaces.space_access (space_id, access_id)
        VALUES (${fixture.targetSpaceId}::uuid, ${authenticatedAccess!.id}::uuid)
      `;
      fixture.accessIds.push(authenticatedAccess!.id);
      const [broadAccessItem] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank)
        VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, ${fixture.sourceColumnId}::uuid, 'Keep authenticated assignee', 2048)
        RETURNING id
      `;
      await sql`
        INSERT INTO spaces.item_assignees (item_id, user_id)
        VALUES (${broadAccessItem!.id}::uuid, ${fixture.removedUserId}::uuid)
      `;
      const broadAccessResult = await transfer({
        sourceSpaceId: fixture.sourceSpaceId,
        itemId: broadAccessItem!.id,
        wormholeId: created.data.id,
        actor: actorFor(fixture),
      });
      expect(broadAccessResult.ok).toBe(true);
      if (!broadAccessResult.ok) throw new Error(broadAccessResult.error);
      expect(broadAccessResult.data.item.assignees?.map((assignee) => assignee.id)).toEqual([fixture.removedUserId]);
      expect(broadAccessResult.data.removedAssigneeCount).toBe(0);
    } finally {
      await cleanup(fixture);
    }
  });

  test("requires target admin permission for configuration and rejects resource-bound crossings", async () => {
    const fixture = await createFixture("write");
    try {
      const denied = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor: actorFor(fixture),
      });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.status).toBe(403);

      const authority = testAuthority({ type: "service_account", serviceAccountId: crypto.randomUUID() }, fixture.sourceSpaceId);
      const resourceBound = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor: { authority, permissions: createPermissionContext(authority) },
      });
      expect(resourceBound.ok).toBe(false);
      if (!resourceBound.ok) expect(resourceBound.status).toBe(403);
    } finally {
      await cleanup(fixture);
    }
  });

  test("ends a claim with the transfer: the holder names it, anyone else takes it over", async () => {
    const fixture = await createFixture();
    try {
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor: actorFor(fixture),
      });
      if (!created.ok) throw new Error(created.error);
      const transferring = { sourceSpaceId: fixture.sourceSpaceId, wormholeId: created.data.id, actor: actorFor(fixture) };
      const me = { kind: "user" as const, id: fixture.actorUserId };
      const colleague = { kind: "user" as const, id: fixture.keptUserId };
      const claimedTask = async (title: string, holder: typeof me) => {
        const [item] = await sql<{ id: string }[]>`
          INSERT INTO spaces.items (short_id, space_id, column_id, title, rank)
          VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, ${fixture.sourceColumnId}::uuid, ${title}, 1024)
          RETURNING id
        `;
        const claim = { id: crypto.randomUUID(), actor: holder, claimedAt: new Date().toISOString() };
        await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${item!.id}::uuid, ${claim}::jsonb)`;
        return { itemId: item!.id, claimId: claim.id };
      };
      const placeOf = async (itemId: string) => {
        const [row] = await sql<{ space_id: string; claim: unknown }[]>`
          SELECT i.space_id, w.claim FROM spaces.items i LEFT JOIN spaces.task_work w ON w.item_id = i.id WHERE i.id = ${itemId}::uuid
        `;
        return row;
      };
      const takeOvers = (itemId: string) => sql<{ space_id: string; actor_id: string; metadata: { from: unknown } }[]>`
        SELECT space_id, actor_id, metadata FROM spaces.activity_events WHERE item_id = ${itemId}::uuid AND action = 'task.taken_over'
      `;

      // The holder transfers its own claimed task with its claim ID; the claim ends with the move.
      const own = await claimedTask("Own claim", me);
      expect(await transfer({ ...transferring, itemId: own.itemId, workActor: me })).toMatchObject({
        ok: false,
        status: 409,
        error: "Task is claimed; release its current claim before changing ownership or completing it",
      });
      expect(await placeOf(own.itemId)).toMatchObject({ space_id: fixture.sourceSpaceId, claim: { id: own.claimId } });
      expect((await transfer({ ...transferring, itemId: own.itemId, workActor: me, claimId: own.claimId })).ok).toBe(true);
      expect(await placeOf(own.itemId)).toEqual({ space_id: fixture.targetSpaceId, claim: null });
      expect(await takeOvers(own.itemId)).toEqual([]);

      // Someone else's claim is taken over by its exact ID, and the source Space's activity says from whom.
      const foreign = await claimedTask("Foreign claim", colleague);
      expect(await transfer({ ...transferring, itemId: foreign.itemId, workActor: me })).toMatchObject({ ok: false, status: 409 });
      expect(
        await transfer({ ...transferring, itemId: foreign.itemId, workActor: me, claimId: crypto.randomUUID(), force: true }),
      ).toMatchObject({
        ok: false,
        status: 409,
        error: "Task claim changed; read its current state before taking it over",
      });
      expect(await placeOf(foreign.itemId)).toMatchObject({ space_id: fixture.sourceSpaceId, claim: { id: foreign.claimId } });
      const takenOver = await transfer({ ...transferring, itemId: foreign.itemId, workActor: me, claimId: foreign.claimId, force: true });
      expect(takenOver.ok && takenOver.data.item.claim).toBeNull();
      expect(await placeOf(foreign.itemId)).toEqual({ space_id: fixture.targetSpaceId, claim: null });
      expect(await takeOvers(foreign.itemId)).toEqual([
        { space_id: fixture.sourceSpaceId, actor_id: fixture.actorUserId, metadata: expect.objectContaining({ from: colleague }) },
      ]);
    } finally {
      await cleanup(fixture);
    }
  });

  test("rejects recurring items without modifying them", async () => {
    const fixture = await createFixture();
    try {
      const [item] = await sql<{ id: string }[]>`
        INSERT INTO spaces.items (short_id, space_id, column_id, title, rank, recurrence_rrule, recurrence_dtstart)
        VALUES (${newShortId()}, ${fixture.sourceSpaceId}::uuid, ${fixture.sourceColumnId}::uuid, 'Recurring', 1024, 'FREQ=DAILY', now())
        RETURNING id
      `;
      const created = await create({
        sourceSpaceId: fixture.sourceSpaceId,
        data: { targetColumnId: fixture.targetColumnId, color: "#6366f1" },
        actor: actorFor(fixture),
      });
      if (!created.ok) throw new Error(created.error);
      const result = await transfer({
        sourceSpaceId: fixture.sourceSpaceId,
        itemId: item!.id,
        wormholeId: created.data.id,
        actor: actorFor(fixture),
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe(400);
      const [unchanged] = await sql<{ space_id: string; column_id: string }[]>`
        SELECT space_id, column_id FROM spaces.items WHERE id = ${item!.id}::uuid
      `;
      expect(unchanged).toEqual({ space_id: fixture.sourceSpaceId, column_id: fixture.sourceColumnId });
    } finally {
      await cleanup(fixture);
    }
  });
});
