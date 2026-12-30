import { afterAll, beforeAll, expect, test } from "bun:test";
import { getEffectivePermission, updateAccess } from "@k2b/cloud/server";
import { authenticateAppProof } from "@k2b/cloud/services/app-bootstrap";
import { getInstallationId } from "@k2b/cloud/services/app-keys";
import { runCoreSetup } from "../../../../apps/cloud/services/core/src/runtime-helpers";
import { APP_KEY_FIXTURES } from "../../../../scripts/fixtures/app-key-fixtures";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { signAppProof } from "../../src/runtime/bootstrap-protocol";
import { sql } from "../../src/runtime/clients";

const APP = "inventory";
const [{ publicKey, seed, fingerprint }] = APP_KEY_FIXTURES;

databaseSuite()("the access of an account that an app looks after", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("managed_account_access");
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test("an app signs in after every start of Core, and nothing can be shared with its account", async () => {
    const [accountId, keyId, accessId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE auth.service_accounts DISABLE TRIGGER USER`.simple();
      await tx`ALTER TABLE auth.access DISABLE TRIGGER USER`.simple();
      await tx`INSERT INTO auth.service_accounts (id, name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access)
        VALUES (${accountId}::uuid, 'Inventory', 'resource_bound', ${APP}, 'cloud.app', ${APP}, 'cloud.app', ${APP}, 'own')`;
      await tx`INSERT INTO auth.service_account_credentials (id, service_account_id, name, kind, public_key, fingerprint)
        VALUES (${keyId}::uuid, ${accountId}::uuid, 'Example', 'app_key', ${publicKey}, ${fingerprint})`;
      await tx`INSERT INTO auth.access (id, service_account_id, permission) VALUES (${accessId}::uuid, ${accountId}::uuid, 'admin')`;
      await tx`ALTER TABLE auth.access ENABLE TRIGGER USER`.simple();
      await tx`ALTER TABLE auth.service_accounts ENABLE TRIGGER USER`.simple();
    });

    const request = { method: "POST", path: "/_internal/example", body: new TextEncoder().encode("{}") };
    const row = async () => {
      const [found] = await sql<{ status: string; managed_by_app: string | null; permission: string; basis_id: string | null }[]>`
        SELECT account.status, account.managed_by_app, entry.permission, entry.basis_id
        FROM auth.access entry JOIN auth.service_accounts account ON account.id = entry.service_account_id WHERE entry.id = ${accessId}::uuid`;
      return found;
    };
    const works = async (note: string) => {
      const proof = await signAppProof({ appId: APP, keyId, installationId: await getInstallationId(), seed }, request);
      expect((await authenticateAppProof(proof, request)).identity, note).toMatchObject({ appId: APP, keyId });
      expect(
        await getEffectivePermission({ accessIds: [accessId], subject: { type: "service_account", serviceAccountId: accountId } }),
        note,
      ).toBe("none");
      expect(await row(), note).toMatchObject({ status: "active", managed_by_app: APP, permission: "admin", basis_id: null });
    };

    // The first start converts the accounts, and the next one finds that done.
    await sql`DELETE FROM auth.service_account_changeover`;
    for (const start of ["first start", "next start"]) {
      await runCoreSetup();
      await works(start);
    }

    const refused = async () => {
      for (const permission of ["read", "write", "admin"] as const)
        expect(await updateAccess({ id: accessId, permission }), permission).toMatchObject({
          ok: false,
          error: { status: 403, code: "ACCOUNT_ONLY_SIGNS_APP_IN" },
        });
      for (const write of [
        sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${accessId}::uuid`,
        sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'admin')`,
      ])
        await expect(write.execute()).rejects.toMatchObject({ errno: "23514" });
    };
    await refused();
    await works("after the refusals");
    expect(await updateAccess({ id: accessId, permission: "none" })).toMatchObject({ ok: true });
    await refused();
    expect((await row())?.permission).toBe("none");
  }, 120_000);
});
