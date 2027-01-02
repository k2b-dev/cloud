import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { migrate as migrateAuth } from "../../core/src/migrate/core/auth";
import { migrate as convertAccounts } from "../../core/src/migrate/core/service-account-changeover";
import { toReleaseSchema } from "../../core/test/service-account-release.test-fixture";
import { newShortId } from "./lib/short-id";
import { backfillClaimAssignees } from "./migrate";

const database = testInfra.database ? await useMigratedDatabase("spaces_claims_before") : undefined;
afterAll(async () => {
  await database?.drop();
});

databaseSuite()("claims from before the accounts were converted", () => {
  test("a start of Spaces after the conversion assigns the person whose program took the task", async () => {
    await toReleaseSchema();
    const personId = crypto.randomUUID();
    const accountId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name) VALUES (${personId}::uuid, 'ada', 'local', 'user', 'Ada')`;
    // Before, one account carried all keys of a person. The conversion gives each key an account of its own.
    await sql`INSERT INTO auth.service_accounts (id, name, kind, delegated_user_id)
      VALUES (${accountId}::uuid, 'Personal API keys', 'user_delegated', ${personId}::uuid)`;
    for (const name of ["Laptop", "Server"])
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes)
        VALUES (${accountId}::uuid, ${name}, 'api_token', ${name}, ${`sha256:${name}`}, '{}')`;
    const [space] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, 'Claims') RETURNING id`;
    const [column] = await sql<{ id: string }[]>`INSERT INTO spaces.columns (short_id, space_id, name)
      VALUES (${newShortId()}, ${space!.id}::uuid, 'Open') RETURNING id`;
    const [item] = await sql<{ id: string }[]>`INSERT INTO spaces.items (short_id, space_id, column_id, title)
      VALUES (${newShortId()}, ${space!.id}::uuid, ${column!.id}::uuid, 'Taken before') RETURNING id`;
    const claim = { id: crypto.randomUUID(), actor: { kind: "service_account", id: accountId }, claimedAt: "2026-10-01T09:00:00.000Z" };
    await sql`INSERT INTO spaces.task_work (item_id, claim) VALUES (${item!.id}::uuid, ${claim}::jsonb)`;

    await migrateAuth();
    await convertAccounts();
    expect(await sql`SELECT 1 FROM auth.service_accounts WHERE account_access = 'owner'`).toHaveLength(2);
    for (const added of [1, 0]) {
      expect(await backfillClaimAssignees()).toBe(added);
      expect(
        await sql<{ user_id: string; service_account_id: string | null }[]>`
          SELECT user_id, service_account_id FROM spaces.item_assignees WHERE item_id = ${item!.id}::uuid`,
      ).toEqual([{ user_id: personId, service_account_id: null }]);
    }
  }, 60_000);
});
