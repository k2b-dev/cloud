import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { mandates, serviceAccounts } from "@k2b/cloud/services";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./owner-mandate-rules";

// The changes here are written by hand: the rules hold for every writer. `owner-account.integration.test.ts` of
// `@k2b/cloud` covers the functions, real calls, and two changes at the same time.
databaseSuite()("a mandate for an account with all rights of its person, whoever writes", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let count = 0;
  const idOf = (rows: { id: string }[]) => {
    const id = rows[0]?.id;
    if (!id) throw new Error("The row is missing");
    return id;
  };
  const addPerson = async () =>
    idOf(
      await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
        VALUES (${`owner-rules-${++count}`}, 'local', 'user', 'Example Person') RETURNING id`,
    );
  const addAccount = async (person: string) => {
    const created = await serviceAccounts.createUserDelegated({ name: "Personal", delegatedUserId: person });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.id;
  };
  const addMandate = async (account: string, creator: string | null) =>
    idOf(
      await sql`INSERT INTO auth.mandates
        (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${account}::uuid, 'inventory', 'inventory.job', ${`job-${++count}`},
          '{"version": 1, "apps": ["mail"], "operations": ["search.query"], "actions": "deny"}'::jsonb, ${creator}::uuid) RETURNING id`,
    );
  const stateOf = async (id: string) =>
    (await sql<{ state: string; revision: string }[]>`SELECT state, revision FROM auth.mandates WHERE id = ${id}::uuid`)[0];
  const refused = { errno: "23514" };
  beforeAll(async () => {
    database = await useMigratedDatabase("owner_mandate_rules");
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test("only the owner is written as the creator, and only while both are active", async () => {
    const person = await addPerson();
    const account = await addAccount(person);
    for (const creator of [await addPerson(), null]) await expect(addMandate(account, creator)).rejects.toMatchObject(refused);
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${person}::uuid`;
    await expect(addMandate(account, person)).rejects.toMatchObject(refused);
    await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${person}::uuid`;
    await addMandate(account, person);
  });

  test("a change that keeps the person active pauses nothing", async () => {
    const person = await addPerson();
    const mandate = await addMandate(await addAccount(person), person);
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${person}::uuid`;
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 year', display_name = 'New Name' WHERE id = ${person}::uuid`;
    await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${person}::uuid`;
    expect(await stateOf(mandate)).toEqual({ state: "active", revision: "1" });
  });

  test("a person who is removed from the source, and an account that changes its owner or its rights, pause it", async () => {
    const person = await addPerson();
    const removed = await addMandate(await addAccount(person), person);
    await sql`UPDATE auth.users SET status = 'removed' WHERE id = ${person}::uuid`;
    expect(await stateOf(removed)).toEqual({ state: "paused", revision: "2" });
    const [entry] = await sql`SELECT reason, metadata->>'ownerAppId' AS app FROM audit.events WHERE target_id = ${removed}`;
    expect(entry).toEqual({ reason: "The person was removed from their account source", app: "inventory" });

    const [first, second] = [await addPerson(), await addPerson()];
    const account = await addAccount(first);
    const moved = await addMandate(account, first);
    await sql`UPDATE auth.service_accounts SET delegated_user_id = ${second}::uuid, owned_by_user_id = ${second}::uuid WHERE id = ${account}::uuid`;
    expect(await stateOf(moved)).toEqual({ state: "paused", revision: "2" });
  });

  test("a version that does not check who widens cannot change the policy; the functions of this one can", async () => {
    const person = await addPerson();
    const mandate = await addMandate(await addAccount(person), person);
    await expect(
      sql`UPDATE auth.mandates SET policy = jsonb_set(policy, '{actions}', '"preapproved"') WHERE id = ${mandate}::uuid`.execute(),
    ).rejects.toMatchObject(refused);
    const policy = { version: 1 as const, apps: ["mail"], operations: ["search.query", "widget.read:weather"], actions: "deny" as const };
    const authority = { kind: "interactive" as const, userId: person };
    expect(await mandates.updatePolicy({ mandateId: mandate, expectedRevision: 1, authority, policy })).toMatchObject({ ok: true });
  });

  test("a stricter transaction is refused only where a mandate could be missed", async () => {
    const [person, other] = [await addPerson(), await addPerson()];
    await addMandate(await addAccount(person), person);
    const lock = (id: string) =>
      sql.begin("ISOLATION LEVEL REPEATABLE READ", async (tx) => tx`UPDATE auth.users SET status = 'locked' WHERE id = ${id}::uuid`);
    await expect(lock(person)).rejects.toMatchObject({ errno: "25000" });
    await sql`UPDATE auth.users SET display_name = 'Other Name' WHERE id = ${other}::uuid`;
  });

  test("a second start changes nothing", async () => {
    const triggers = () => sql`SELECT oid::text, tgname FROM pg_trigger WHERE tgname LIKE 'owner\\_mandate%' ORDER BY tgname`.execute();
    const before = await triggers();
    expect(before.map((row: { tgname: string }) => row.tgname)).toEqual([
      "owner_mandate_active",
      "owner_mandate_policy",
      "owner_mandates_with_account",
      "owner_mandates_with_person",
    ]);
    await migrate();
    expect([...(await triggers())]).toEqual([...before]);
  });
});
