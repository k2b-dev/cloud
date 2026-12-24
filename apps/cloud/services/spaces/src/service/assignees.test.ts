import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { spaceRule } from "../permissions";
import { testRequest } from "../permissions.test-fixture";
import { deleteExpiredCreateRequests } from "./item-create-retention";
import { create, get, listAssignableUsers, setAssignees, setTags, update } from "./items";
import { list as listSpaces } from "./spaces";

type Fixture = {
  spaceId: string;
  columnId: string;
  userIds: {
    direct: string;
    group: string;
    nested: string;
    outside: string;
  };
  groupIds: {
    parent: string;
    child: string;
  };
  tagIds: {
    first: string;
    second: string;
  };
  accessIds: string[];
};

/** Reported as skipped rather than silently passing when the backing service is absent. */
const suite = databaseSuite();

const insertUser = async (suffix: string, label: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (${`spaces-assignee-${label}-${suffix}`}, 'local', 'user', ${`Spaces ${label}`}, ${`${label}.${suffix}@example.test`})
    RETURNING id
  `;
  return row!.id;
};

const insertGroup = async (suffix: string, label: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, provider, name, description)
    VALUES (${`spaces-assignee-${label}-${suffix}`}, 'local', ${`Spaces ${label}`}, ${`Spaces ${label} test group`})
    RETURNING id
  `;
  return row!.id;
};

const grantUser = async (spaceId: string, userId: string) => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission)
    VALUES (${userId}::uuid, 'write')
    RETURNING id
  `;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
  return access!.id;
};

const grantGroup = async (spaceId: string, groupId: string) => {
  const [access] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (group_id, permission)
    VALUES (${groupId}::uuid, 'admin')
    RETURNING id
  `;
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access!.id}::uuid)`;
  return access!.id;
};

const insertTag = async (spaceId: string, suffix: string, label: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO spaces.tags (short_id, space_id, name, color)
    VALUES (${newShortId()}, ${spaceId}::uuid, ${`Tag ${label} ${suffix}`}, '#3b82f6')
    RETURNING id
  `;
  return row!.id;
};

const createFixture = async (): Promise<Fixture> => {
  const suffix = crypto.randomUUID();
  const directUserId = await insertUser(suffix, "direct");
  const groupUserId = await insertUser(suffix, "group");
  const nestedUserId = await insertUser(suffix, "nested");
  const outsideUserId = await insertUser(suffix, "outside");
  const parentGroupId = await insertGroup(suffix, "parent");
  const childGroupId = await insertGroup(suffix, "child");

  await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${groupUserId}::uuid, ${parentGroupId}::uuid)`;
  await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${nestedUserId}::uuid, ${childGroupId}::uuid)`;
  await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parentGroupId}::uuid, ${childGroupId}::uuid)`;

  const [space] = await sql<{ id: string }[]>`
    INSERT INTO spaces.spaces (short_id, name, description, color)
    VALUES (${newShortId()}, ${`Assignee Test ${suffix}`}, 'assignee access test', '#3b82f6')
    RETURNING id
  `;
  const [column] = await sql<{ id: string }[]>`
    INSERT INTO spaces.columns (short_id, space_id, name, rank)
    VALUES (${newShortId()}, ${space!.id}::uuid, 'To Do', 1024)
    RETURNING id
  `;
  const firstTagId = await insertTag(space!.id, suffix, "first");
  const secondTagId = await insertTag(space!.id, suffix, "second");

  const directAccessId = await grantUser(space!.id, directUserId);
  const groupAccessId = await grantGroup(space!.id, parentGroupId);

  return {
    spaceId: space!.id,
    columnId: column!.id,
    userIds: {
      direct: directUserId,
      group: groupUserId,
      nested: nestedUserId,
      outside: outsideUserId,
    },
    groupIds: {
      parent: parentGroupId,
      child: childGroupId,
    },
    tagIds: {
      first: firstTagId,
      second: secondTagId,
    },
    accessIds: [directAccessId, groupAccessId],
  };
};

const cleanupFixture = async (fixture: Fixture) => {
  await sql`DELETE FROM spaces.spaces WHERE id = ${fixture.spaceId}::uuid`;
  for (const accessId of fixture.accessIds) {
    await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
  }
  for (const groupId of Object.values(fixture.groupIds)) {
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${groupId}::uuid OR child_group_id = ${groupId}::uuid`;
    await sql`DELETE FROM auth.user_groups_v2 WHERE group_id = ${groupId}::uuid`;
  }
  for (const groupId of Object.values(fixture.groupIds)) {
    await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
  }
  for (const userId of Object.values(fixture.userIds)) {
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  }
};

suite("Spaces assignable users", () => {
  test("lists only users with effective space access and rejects invalid assignees", async () => {
    const fixture = await createFixture();
    try {
      const nestedSpaces = await listSpaces({ subject: { type: "user", userId: fixture.userIds.nested } });
      const outsideSpaces = await listSpaces({
        subject: { type: "user", userId: fixture.userIds.outside },
      });
      expect(nestedSpaces.map((space) => space.id)).toContain(fixture.spaceId);
      expect(outsideSpaces.map((space) => space.id)).not.toContain(fixture.spaceId);
      const nested = testRequest(fixture.userIds.nested).permissions;
      expect((await nested.require(spaceRule, fixture.spaceId, "admin")).ok).toBe(true);
      expect((await testRequest(fixture.userIds.outside).permissions.require(spaceRule, fixture.spaceId, "read")).ok).toBe(false);

      const users = await listAssignableUsers({ spaceId: fixture.spaceId, limit: 20 });
      const ids = users.map((user) => user.id);

      expect(ids).toContain(fixture.userIds.direct);
      expect(ids).toContain(fixture.userIds.group);
      expect(ids).toContain(fixture.userIds.nested);
      expect(ids).not.toContain(fixture.userIds.outside);

      const usersById = new Map(users.map((user) => [user.id, user]));
      expect(usersById.get(fixture.userIds.direct)?.description).toContain("direct access");
      expect(usersById.get(fixture.userIds.group)?.description).toContain("via Spaces parent");
      expect(usersById.get(fixture.userIds.nested)?.description).toContain("via Spaces parent");
      expect(usersById.get(fixture.userIds.nested)?.description).not.toContain("Spaces child");

      const nestedSearch = await listAssignableUsers({
        spaceId: fixture.spaceId,
        search: "nested",
        limit: 20,
      });
      expect(nestedSearch.map((user) => user.id)).toEqual([fixture.userIds.nested]);

      const groupPathSearch = await listAssignableUsers({
        spaceId: fixture.spaceId,
        search: "parent",
        limit: 20,
      });
      expect(groupPathSearch.map((user) => user.id)).toContain(fixture.userIds.nested);

      const invalid = await create({
        spaceId: fixture.spaceId,
        createdBy: fixture.userIds.direct,
        data: {
          columnId: fixture.columnId,
          title: "Invalid assignment",
          assigneeIds: [fixture.userIds.outside],
        },
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.status).toBe(400);
        expect(invalid.error).toContain("access to this space");
      }
    } finally {
      await cleanupFixture(fixture);
    }
  });

  test("item writes keep the admitted Space and deny before validating the request key", async () => {
    const fixture = await createFixture();
    try {
      const input = {
        spaceId: fixture.spaceId,
        createdBy: fixture.userIds.direct,
        access: testRequest(fixture.userIds.direct).authority,
        data: { columnId: fixture.columnId, title: "Admitted target" },
      };
      const pending = create(input);
      input.spaceId = crypto.randomUUID();
      expect(await pending).toMatchObject({ ok: true, data: { spaceId: fixture.spaceId } });
      expect(
        await create({
          ...input,
          spaceId: fixture.spaceId,
          access: testRequest(fixture.userIds.outside).authority,
          data: { ...input.data, requestKey: " " },
        }),
      ).toMatchObject({ ok: false, status: 403, error: "Access denied" });
    } finally {
      await cleanupFixture(fixture);
    }
  });

  test("keeps item assignees and tags consistent across create and replacement writes", async () => {
    const fixture = await createFixture();
    try {
      const created = await create({
        spaceId: fixture.spaceId,
        createdBy: fixture.userIds.direct,
        data: {
          columnId: fixture.columnId,
          title: "Relation consistency",
          assigneeIds: [fixture.userIds.direct],
          tagIds: [fixture.tagIds.first],
        },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error(created.error);

      expect(created.data.assignees?.map((assignee) => assignee.id)).toEqual([fixture.userIds.direct]);
      expect(created.data.tags?.map((tag) => tag.id)).toEqual([fixture.tagIds.first]);

      const invalidTagId = crypto.randomUUID();
      const invalidUpdate = await update({
        id: created.data.id,
        data: {
          assigneeIds: [fixture.userIds.group],
          tagIds: [invalidTagId],
        },
      });
      expect(invalidUpdate.ok).toBe(false);

      const afterInvalidUpdate = await get({ id: created.data.id });
      expect(afterInvalidUpdate?.assignees?.map((assignee) => assignee.id)).toEqual([fixture.userIds.direct]);
      expect(afterInvalidUpdate?.tags?.map((tag) => tag.id)).toEqual([fixture.tagIds.first]);

      const assignees = await setAssignees({
        id: created.data.id,
        userIds: [fixture.userIds.group, fixture.userIds.nested],
      });
      expect(assignees.ok).toBe(true);

      const tags = await setTags({
        id: created.data.id,
        tagIds: [fixture.tagIds.second],
      });
      expect(tags.ok).toBe(true);

      const finalItem = await get({ id: created.data.id });
      expect(finalItem?.assignees?.map((assignee) => assignee.id).sort()).toEqual([fixture.userIds.group, fixture.userIds.nested].sort());
      expect(finalItem?.tags?.map((tag) => tag.id)).toEqual([fixture.tagIds.second]);
    } finally {
      await cleanupFixture(fixture);
    }
  });
  test("concurrent assignee deltas keep independent additions and removals", async () => {
    const fixture = await createFixture();
    try {
      const result = await create({
        spaceId: fixture.spaceId,
        data: { columnId: fixture.columnId, title: "Concurrent assignments", assigneeIds: [fixture.userIds.direct] },
        createdBy: fixture.userIds.direct,
      });
      expect(result.ok).toBeTrue();
      if (!result.ok) return;
      const id = result.data.id;
      const additions = await Promise.all([
        update({ id, data: { addAssigneeIds: [fixture.userIds.group] } }),
        update({ id, data: { addAssigneeIds: [fixture.userIds.nested] } }),
      ]);
      expect(additions.every((result) => result.ok)).toBeTrue();
      expect((await get({ id }))?.assignees?.map((a) => a.id).sort()).toEqual(
        [fixture.userIds.direct, fixture.userIds.group, fixture.userIds.nested].sort(),
      );
      const changes = await Promise.all([
        update({ id, data: { removeAssigneeIds: [fixture.userIds.direct] } }),
        update({ id, data: { removeAssigneeIds: [fixture.userIds.group] } }),
      ]);
      expect(changes.every((result) => result.ok)).toBeTrue();
      const mixed = await Promise.all([
        update({ id, data: { addAssigneeIds: [fixture.userIds.direct] } }),
        update({ id, data: { removeAssigneeIds: [fixture.userIds.nested] } }),
      ]);
      expect(mixed.every((result) => result.ok)).toBeTrue();
      expect((await get({ id }))?.assignees?.map((a) => a.id)).toEqual([fixture.userIds.direct]);
    } finally {
      await cleanupFixture(fixture);
    }
  });

  test("title preconditions reject stale writes before changing any field", async () => {
    const fixture = await createFixture();
    try {
      const result = await create({
        spaceId: fixture.spaceId,
        data: { columnId: fixture.columnId, title: "Original" },
        createdBy: fixture.userIds.direct,
      });
      if (!result.ok) throw new Error(result.error);
      const id = result.data.id;
      const changes = await Promise.all([
        update({ id, data: { title: "First", expectedTitle: "Original" } }),
        update({ id, data: { title: "Second", expectedTitle: "Original" } }),
      ]);
      expect(changes.filter((r) => r.ok)).toHaveLength(1);
      expect(changes.find((r) => !r.ok)).toMatchObject({ ok: false, status: 409, code: "TITLE_CONFLICT" });
      expect(
        await update({ id, data: { title: "Stale", expectedTitle: "Original", addAssigneeIds: [fixture.userIds.group] } }),
      ).toMatchObject({ ok: false, code: "TITLE_CONFLICT" });
      expect((await get({ id }))?.assignees).toEqual([]);
    } finally {
      await cleanupFixture(fixture);
    }
  });

  test("create receipts commit once, replay the first result, isolate actors and expire", async () => {
    const fixture = await createFixture();
    const actor = { kind: "user" as const, id: fixture.userIds.direct };
    const data = { columnId: fixture.columnId, title: "Create once", requestKey: "same-request", checklist: ["Review"] };
    try {
      const params = { spaceId: fixture.spaceId, data, createdBy: actor.id, actor };
      const attempts = await Promise.all(Array.from({ length: 12 }, () => create(params)));
      const first = attempts[0]!;
      const retry = attempts[1]!;
      expect(attempts.every((result) => result.ok)).toBeTrue();
      expect(first.ok).toBeTrue();
      expect(retry).toEqual(first);
      expect(attempts).toEqual(Array.from({ length: 12 }, () => first));
      if (!first.ok) return;
      const [receipt] = await sql`
        SELECT jsonb_typeof(request) AS request_type, jsonb_typeof(response) AS response_type,
          jsonb_typeof(public_response) AS public_response_type
        FROM spaces.item_create_requests WHERE item_id = ${first.data.id}::uuid
      `;
      expect(receipt).toEqual({ request_type: "object", response_type: "object", public_response_type: "object" });
      expect(
        await create({
          ...params,
          data: { checklist: ["Review"], requestKey: "same-request", title: "Create once", columnId: fixture.columnId },
        }),
      ).toEqual(first);
      await update({ id: first.data.id, data: { title: "Changed afterwards" } });
      expect(await create(params)).toEqual(first);
      expect(await create({ ...params, data: { ...data, title: "Different" } })).toMatchObject({
        ok: false,
        code: "IDEMPOTENCY_CONFLICT",
        status: 409,
      });
      const other = await create({ ...params, actor: { kind: "user", id: fixture.userIds.group }, createdBy: fixture.userIds.group });
      expect(other.ok).toBeTrue();
      if (other.ok) expect(other.data.id).not.toBe(first.data.id);
      const [count] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM spaces.items WHERE space_id = ${fixture.spaceId}::uuid`;
      expect(count?.count).toBe(2);
      await sql`UPDATE spaces.item_create_requests SET expires_at = now() - interval '1 second' WHERE item_id = ${first.data.id}::uuid`;
      expect(await deleteExpiredCreateRequests()).toBeGreaterThanOrEqual(1);
      const expired = await create(params);
      expect(expired.ok).toBeTrue();
      if (expired.ok) expect(expired.data.id).not.toBe(first.data.id);
      if (other.ok) {
        await sql`DELETE FROM spaces.items WHERE id = ${other.data.id}::uuid`;
        expect(
          await create({ ...params, actor: { kind: "user", id: fixture.userIds.group }, createdBy: fixture.userIds.group }),
        ).toMatchObject({ ok: false, code: "CREATE_RESULT_GONE" });
      }
    } finally {
      await cleanupFixture(fixture);
    }
  });
});
