import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accountSource } from "@k2b/cloud/services";
import { switchSourceOwner } from "@k2b/cloud/services/account-source/owner";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { readCodePolicyGroupsOf } from "./policy";

// The account source preview keeps its own copy of how the code policy counts FreeIPA groups; this binds the two.
suiteFor("database", "valkey")("account source preview and the code policy", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("policy_source_preview");
  });
  afterEach(() => clearProcessApplicationId());
  afterAll(async () => {
    await database?.drop();
  });

  test("a snapshot of exactly the FreeIPA groups the code policy reads shows no code policy difference", async () => {
    await switchSourceOwner("freeipa", false);
    await sql`INSERT INTO auth.users (uid, source, profile, external_id) VALUES ('ada', 'freeipa', 'user', 'e-ada'),
      ('bob', 'freeipa', 'user', 'e-bob')`;
    await sql`INSERT INTO auth.groups (cn, name, source, external_id) VALUES ('dev', 'dev', 'freeipa', 'g-dev'),
      ('ops', 'ops', 'freeipa', 'g-ops'), ('staff', 'staff', 'freeipa', 'g-staff'), ('extra', 'extra', 'freeipa', 'g-extra')`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) SELECT u.id, g.id FROM auth.users u, auth.groups g
      WHERE (u.uid, g.cn) IN (('ada', 'dev'), ('bob', 'staff'))`;
    // Access follows Core's nesting; the code policy reads the stored effective groups instead, here also one that a
    // group the operator excluded bridges.
    // dev is nested in extra too, which no effective group names: the code policy must not follow that nesting.
    await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id)
      SELECT p.id, c.id FROM auth.groups p, auth.groups c WHERE p.cn IN ('ops', 'extra') AND c.cn = 'dev'`;
    await sql`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name)
      SELECT id, name FROM auth.users, unnest(ARRAY['dev', 'ops', 'staff']) AS name WHERE uid = 'ada'`;

    const people = await sql<{ id: string; uid: string; external_id: string }[]>`SELECT id, uid, external_id FROM auth.users
      WHERE source = 'freeipa' ORDER BY uid`;
    const groups = await sql<{ id: string; cn: string; external_id: string; provider: string }[]>`SELECT id, cn, external_id, provider
      FROM auth.groups WHERE source = 'freeipa'`;
    const external = new Map(groups.map((group) => [group.id, group.external_id]));
    const policy = await readCodePolicyGroupsOf(people.map((person) => person.id));
    const memberships = people.flatMap((person) =>
      (policy.get(person.id)?.groups ?? [])
        .filter((group) => group.provider === "ipa")
        .map((group) => ({ account: person.external_id, group: external.get(group.id) ?? "" })),
    );
    expect(memberships).toHaveLength(4);

    bindProcessApplicationId("freeipa", ["accounts:source"]);
    const preview = await accountSource.preview({
      accounts: people.map((person) => ({
        externalId: person.external_id,
        handle: person.uid,
        profile: "user",
        givenName: person.uid,
        familyName: "Example",
        displayName: person.uid,
        email: null,
        expiresAt: null,
        locked: false,
        admin: false,
      })),
      groups: groups.map((group) => ({ externalId: group.external_id, handle: group.cn, label: null, description: null })),
      memberships,
    });
    expect(preview).toMatchObject({ ok: true, data: { codePolicy: [], conflicts: [] } });
    // The same snapshot differs for access, so the comparison above is not empty by accident.
    expect(preview).toMatchObject({ ok: true, data: { access: [{ handle: "ada", added: ["staff"], removed: ["extra"] }] } });
  });
});
