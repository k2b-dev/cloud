import { expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { createAdminGroupRoutes } from "../../api/admin-groups";
import { BaseGroupSchema } from "../../contracts";
import { sql } from "../../runtime/clients";
import type { AuthContext } from "../../server";
import { resolveDisplayNames } from "../../server/services/access-display";
import { groupDisplayName, principalLabel } from "../../shared";
import { buildProjectedUser } from "../session/user";
import { accountsAppService } from "./app";
import { directoryShares } from "./directory-shares";
import * as entities from "./entities";
import * as groups from "./groups";
import * as localGroups from "./local-groups";

const suite = databaseSuite();
suite("Core group display labels", () => {
  test("API creation preserves text across reload, directory and shares while normalized identities still collide", async () => {
    const actorId = crypto.randomUUID();
    const recipientId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    const otherChildId = crypto.randomUUID();
    const suffix = actorId.slice(0, 8);
    const label = `büro Leitung IT ${suffix}`;
    const identifier = `bro-leitung-it-${suffix}`;
    await sql`INSERT INTO auth.users(id,uid,source,profile,admin) VALUES(${actorId}::uuid,${`label-admin-${suffix}`},'core','user',true)`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${recipientId}::uuid,${`label-reader-${suffix}`},'agent')`;
    const user = buildProjectedUser({
      id: actorId,
      uid: `label-admin-${suffix}`,
      provider: "local",
      profile: "user",
      effective_admin: true,
    });
    const actor = { userId: user.id, uid: user.uid, provider: user.provider, roles: user.roles };
    const gate: MiddlewareHandler<AuthContext> = async (c, next) => {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
      return next();
    };
    const app = createAdminGroupRoutes(accountsAppService, gate);
    const create = (name: string) =>
      app.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    let id: string | undefined;
    try {
      const response = await create(`  ${label.normalize("NFD").replace(" ", "\u00a0  ")}  `);
      expect(response.status).toBe(201);
      const made = BaseGroupSchema.parse(await response.json());
      id = made.id;
      expect(made).toMatchObject({ name: identifier, label });
      expect(
        (
          await sql`SELECT target_label FROM audit.events WHERE action='accounts.group.create' AND target_id=${id} ORDER BY created_at DESC LIMIT 1`
        )[0]?.target_label,
      ).toBe(label);
      expect((await sql`SELECT cn,name,label FROM auth.groups WHERE id=${id}::uuid`)[0]).toEqual({
        cn: `local:${identifier}`,
        name: identifier,
        label,
      });
      await sql`INSERT INTO auth.groups(id,cn,source,name,label) VALUES(${childId}::uuid,${`local:label-child-${suffix}`},'core',${`label-child-${suffix}`},'kleines Büro')`;
      await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${id}::uuid,${childId}::uuid)`;
      // Independent reads, including the SSR service, must not depend on dialog state.
      const reloaded = await app.request(`/${id}`);
      expect(reloaded.status).toBe(200);
      expect(await reloaded.json()).toMatchObject({
        name: identifier,
        label,
        inside: { items: [expect.objectContaining({ id: childId, label: "kleines Büro" })] },
      });
      expect(await groups.get({ id })).toMatchObject({ name: identifier, label });
      const directory = await app.request(`/?q=${encodeURIComponent(label)}`);
      expect(await directory.json()).toMatchObject({
        items: [
          expect.objectContaining({
            id,
            name: identifier,
            label,
            inside: { count: 1, first: `label-child-${suffix}`, label: "kleines Büro" },
          }),
        ],
      });
      const found = await entities.list({ visibility: { type: "directory" }, ownAccountsOf: null, search: label });
      expect(found.items).toContainEqual(
        expect.objectContaining({ kind: "group", group: expect.objectContaining({ id, name: identifier, label }) }),
      );
      const byIdentifier = await entities.list({ visibility: { type: "directory" }, ownAccountsOf: null, search: identifier });
      expect(byIdentifier.items).toContainEqual(expect.objectContaining({ kind: "group", group: expect.objectContaining({ id }) }));
      expect(await (await app.request(`/?q=${identifier}`)).json()).toMatchObject({ items: [expect.objectContaining({ id })] });
      await sql`INSERT INTO auth.groups(id,cn,source,name,label)
        VALUES(${otherChildId}::uuid,${`local:z-child-${suffix}`},'core',${`z-child-${suffix}`},'aaa Büro')`;
      await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${id}::uuid,${otherChildId}::uuid)`;
      const sorted = await (await app.request(`/${id}`)).json();
      expect(sorted.inside.items.map((item: { id: string }) => item.id)).toEqual([otherChildId, childId]);
      const entries = await resolveDisplayNames([{ principal: { type: "group" as const, groupId: id } }]);
      expect(entries[0]).toMatchObject({ displayName: label, groupLabel: label });
      expect(principalLabel(entries[0]!, "de")).toBe(label);
      expect(groupDisplayName(made, "de")).toBe(label);
      const shared = await directoryShares.grant({ actor: user, recipientId, principal: { type: "group", groupId: id } });
      expect(shared.ok).toBe(true);
      const shares = await directoryShares.list({ actor: user, recipientId, page: 1, perPage: 10 });
      expect(shares.ok && shares.data.items[0]?.label).toBe(label);
      const collision = await create(`bro Leitung IT ${suffix}`);
      expect(collision.status).toBe(409);
      expect(await collision.json()).toMatchObject({ message: expect.stringContaining("normalized name") });
      for (const equivalent of [label.normalize("NFD"), label.replace(" ", "  "), label.replace(" ", "\u00a0")]) {
        expect((await create(equivalent)).status).toBe(409);
        expect(await localGroups.create({ name: equivalent })).toMatchObject({ ok: false, status: 409 });
      }
      for (const invalid of ["\t", "\n", "\0", "\u0085", "\u200b", "\u202e", "\u2066"]) {
        expect((await create(`Büro${invalid}Leitung`)).status).toBe(400);
        expect(await localGroups.create({ name: `Büro${invalid}Leitung` })).toMatchObject({ ok: false, status: 400 });
        const rejected = await accountsAppService.group.create({ actor, provider: "local", name: `Büro${invalid}Leitung` });
        expect(rejected.ok).toBe(false);
        if (!rejected.ok) expect(rejected.error.status).toBe(400);
      }
      expect((await create("äöü!")).status).toBe(400);
      expect((await create("Büro\0 Leitung")).status).toBe(400);
      const denied = await accountsAppService.group.create({ actor: { ...actor, roles: ["user"] }, provider: "local", name: label });
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.error.status).toBe(403);
      // Legacy rows retain the exact stored name, with no rewritten identifier or invented label.
      await sql`UPDATE auth.groups SET label=NULL WHERE id=${id}::uuid`;
      expect(await groups.get({ id })).toMatchObject({ name: identifier });
      expect((await groups.get({ id }))?.label).toBeUndefined();
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${recipientId}::uuid`;
      if (id) await sql`DELETE FROM auth.groups WHERE id=${id}::uuid`;
      await sql`DELETE FROM auth.groups WHERE id IN (${childId}::uuid,${otherChildId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id=${actorId}::uuid`;
    }
  });
});
