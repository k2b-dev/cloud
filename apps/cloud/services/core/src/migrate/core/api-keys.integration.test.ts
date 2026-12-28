import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { migrate } from "./api-keys";

const PERSON = "10000000-0000-4000-8000-000000000001";
const ACCOUNT = "10000000-0000-4000-8000-000000000002";

const secondAccount = () => sql`INSERT INTO auth.service_accounts(name, kind, delegated_user_id)
  VALUES ('Backup', 'user_delegated', ${PERSON}::uuid)`;

databaseSuite()("API keys without scopes", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;

  /** The two tables as an installation from before has them, with a personal key without a limit. */
  beforeAll(async () => {
    database = await useMigratedDatabase("api_keys");
    await sql`ALTER TABLE auth.service_account_credentials ALTER COLUMN scopes SET NOT NULL`.simple();
    await sql`CREATE UNIQUE INDEX uniq_service_accounts_user_delegated ON auth.service_accounts(delegated_user_id)
      WHERE kind = 'user_delegated'`.simple();
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${PERSON}::uuid, 'example-person', 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, delegated_user_id)
      VALUES (${ACCOUNT}::uuid, 'Personal API keys', 'user_delegated', ${PERSON}::uuid)`;
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      VALUES (${ACCOUNT}::uuid, 'Before', 'api_token', 'cld_before', 'sha256:before', ARRAY[]::text[])`;
  });
  afterAll(async () => {
    await database?.drop();
  });

  test("a person may have several accounts afterwards, and an empty list from before stays an empty list", async () => {
    await expect(secondAccount().execute()).rejects.toThrow("uniq_service_accounts_user_delegated");
    await migrate();
    await secondAccount();
    await sql`INSERT INTO auth.service_account_credentials(service_account_id, name, kind, token_prefix, secret_hash, scopes)
      SELECT id, 'New', 'api_token', 'cld_new', 'unscoped:sha256:new', NULL FROM auth.service_accounts WHERE name = 'Backup'`;
    expect(
      await sql<{ name: string; scopes: string[] | null }[]>`SELECT name, scopes FROM auth.service_account_credentials ORDER BY name`,
    ).toEqual([
      { name: "Before", scopes: [] },
      { name: "New", scopes: null },
    ]);
  });

  test("a second start finds nothing to do and takes no lock on the tables", async () => {
    const begin = spyOn(sql, "begin");
    try {
      await migrate();
      expect(begin).not.toHaveBeenCalled();
    } finally {
      begin.mockRestore();
    }
  });
});
