import { beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import { databaseSuite, initializeTestPlatform } from "../../../../../../scripts/fixtures/test-infra";
import { machineScope, userScope } from "./access.test-fixture";
import { seedActiveBaseStore } from "./base-store.test-fixture";
import "../../../../../../scripts/fixtures/authorization-preload";
import { newShortId } from "../lib/short-id";
import { authorizeBase, baseLevel, listBaseIdsVisibleTo, type ResourceScope } from "./access-control";
import { grantBaseAccess, listBaseAccess } from "./base-management";
import { removeSource, resolveIngestSource } from "./source-management";

const suite = databaseSuite();

const insertUser = async (suffix: string): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail)
    VALUES (${`pulse-access-${suffix}`}, 'local', 'user', 'Pulse access test', ${`pulse-access-${suffix}@example.test`})
    RETURNING id
  `;
  return row!.id;
};

const insertGroup = async (suffix: string, label: string): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.groups (cn, provider, name, description)
    VALUES (${`pulse-access-${label}-${suffix}`}, 'local', ${`Pulse ${label}`}, 'Pulse access test')
    RETURNING id
  `;
  return row!.id;
};

const insertServiceAccount = async (params: { suffix: string; resourceType: string; resourceId: string }): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (
      ${`Pulse ${params.resourceType} ${params.suffix}`},
      'resource_bound',
      'pulse',
      ${params.resourceType},
      ${params.resourceId}
    )
    RETURNING id
  `;
  return row!.id;
};

const resourceScope = (params: { serviceAccountId: string; resourceType: string; resourceId: string; scopes: string[] }): ResourceScope =>
  machineScope(params.serviceAccountId, "resource_bound", params.scopes, params);
suite("Pulse base access", () => {
  // Only Pulse itself can end the accounts of its objects.
  beforeAll(() => initializeTestPlatform("pulse"));
  test("uses effective groups and rejects unsupported resource service-account scopes", async () => {
    const suffix = crypto.randomUUID();
    const baseId = crypto.randomUUID();
    const baseShortId = newShortId();
    const noneBaseId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    const sourceShortId = newShortId();
    const userId = await insertUser(suffix);
    const user = userScope(userId);
    const parentGroupId = await insertGroup(suffix, "parent");
    const childGroupId = await insertGroup(suffix, "child");
    const baseServiceAccountId = await insertServiceAccount({ suffix, resourceType: "base", resourceId: baseShortId });
    const sourceServiceAccountId = crypto.randomUUID();
    const accessIds: string[] = [];

    try {
      await sql`
        INSERT INTO pulse.bases (id, short_id, name)
        VALUES (${baseId}::uuid, ${baseShortId}, 'Pulse access test'), (${noneBaseId}::uuid, ${newShortId()}, 'Pulse none access test')
      `;
      await seedActiveBaseStore(baseId, noneBaseId);
      await sql`
        INSERT INTO pulse.sources (id, short_id, base_id, kind, name)
        VALUES (${sourceId}::uuid, ${sourceShortId}, ${baseId}::uuid, 'http_ingest'::pulse.source_kind, 'Pulse access source')
      `;
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${childGroupId}::uuid)`;
      await sql`
        INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id)
        VALUES (${parentGroupId}::uuid, ${childGroupId}::uuid)
      `;

      const [groupAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (group_id, permission) VALUES (${parentGroupId}::uuid, 'write') RETURNING id
      `;
      const [authenticatedAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (authenticated_only, permission) VALUES (TRUE, 'read') RETURNING id
      `;
      const [publicAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (permission) VALUES ('read') RETURNING id
      `;
      accessIds.push(groupAccess!.id, authenticatedAccess!.id, publicAccess!.id);
      await sql`
        INSERT INTO pulse.base_access (base_id, access_id)
        VALUES
          (${baseId}::uuid, ${groupAccess!.id}::uuid),
          (${baseId}::uuid, ${authenticatedAccess!.id}::uuid),
          (${baseId}::uuid, ${publicAccess!.id}::uuid)
      `;

      const [noneAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'none') RETURNING id
      `;
      accessIds.push(noneAccess!.id);
      await sql`
        INSERT INTO pulse.base_access (base_id, access_id)
        VALUES (${noneBaseId}::uuid, ${noneAccess!.id}::uuid)
      `;

      expect((await authorizeBase(baseId, userScope(userId), "write")).ok).toBe(true);
      expect(await listBaseIdsVisibleTo(userScope(userId))).not.toContain(noneBaseId);

      // Every request reads the access again, and one scope stands for one request.
      const nextRequest = () =>
        resourceScope({ serviceAccountId: baseServiceAccountId, resourceType: "base", resourceId: baseShortId, scopes: ["read"] });
      const readableBaseAccount = nextRequest();
      expect(await baseLevel(baseId, readableBaseAccount)).toBe("read");
      expect((await authorizeBase(baseId, readableBaseAccount, "write")).ok).toBe(false);
      expect(await listBaseIdsVisibleTo(readableBaseAccount)).toEqual([baseId]);
      // The object of an account opens nothing by itself: without the public entry only shares count.
      await sql`UPDATE auth.access SET permission = 'none' WHERE id = ${publicAccess!.id}::uuid`;
      expect(await baseLevel(baseId, nextRequest())).toBe("none");
      expect(await listBaseIdsVisibleTo(nextRequest())).toEqual([]);
      await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${publicAccess!.id}::uuid`;

      const sourceAccount = (resourceType: string, resourceId: string) =>
        resourceScope({ serviceAccountId: sourceServiceAccountId, resourceType, resourceId, scopes: ["admin"] });
      const ofSource = sourceAccount("source", sourceShortId);
      expect((await authorizeBase(baseId, ofSource, "read")).ok).toBe(false);
      expect(await listBaseIdsVisibleTo(ofSource)).toEqual([]);
      expect(await resolveIngestSource(ofSource.authority)).toEqual({ ok: true, data: { id: sourceId, baseId } });
      expect((await resolveIngestSource(sourceAccount("source", sourceId).authority)).ok).toBe(false);
      for (const other of [sourceAccount("base", sourceShortId), machineScope(sourceServiceAccountId, "standalone", ["admin"]), user])
        expect(await resolveIngestSource(other.authority)).toMatchObject({ ok: false, error: { status: 403, code: "FORBIDDEN" } });

      const [adminAccess] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, 'admin') RETURNING id
      `;
      accessIds.push(adminAccess!.id);
      await sql`
        INSERT INTO pulse.base_access (base_id, access_id)
        VALUES (${baseId}::uuid, ${adminAccess!.id}::uuid)
      `;

      const granted = await grantBaseAccess({
        baseId,
        user,
        principal: { type: "service_account", serviceAccountId: baseServiceAccountId },
        permission: "read",
      });
      expect(granted.ok).toBe(true);
      if (granted.ok) accessIds.push(granted.data.id);
      await sql`UPDATE auth.access SET permission = 'none' WHERE id = ${publicAccess!.id}::uuid`;
      expect(await baseLevel(baseId, nextRequest())).toBe("read");
      expect(await listBaseIdsVisibleTo(nextRequest())).toEqual([baseId]);

      const entries = await listBaseAccess(baseId, userScope(userId));
      expect(entries.ok).toBe(true);
      if (entries.ok) {
        expect(
          entries.data.some(
            (entry) => entry.principal.type === "service_account" && entry.principal.serviceAccountId === baseServiceAccountId,
          ),
        ).toBe(true);
      }

      // The account of a source ends with it.
      const boundAccount = await insertServiceAccount({ suffix, resourceType: "source", resourceId: sourceShortId });
      const removedSource = await removeSource({ baseId, sourceId, user });
      if (!removedSource.ok) throw new Error(removedSource.error.message);
      expect(await sql`SELECT 1 FROM auth.service_accounts WHERE id = ${boundAccount}::uuid`).toHaveLength(0);
    } finally {
      await sql`DELETE FROM pulse.bases WHERE id IN (${baseId}::uuid, ${noneBaseId}::uuid)`;
      await sql`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(accessIds)}::uuid[])`;
      await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${parentGroupId}::uuid OR child_group_id = ${childGroupId}::uuid`;
      await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${userId}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id IN (${parentGroupId}::uuid, ${childGroupId}::uuid)`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${baseServiceAccountId}::uuid, ${sourceServiceAccountId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
