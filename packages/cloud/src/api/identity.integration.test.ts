import { expect, test } from "bun:test";
import { withAdminOAuth } from "../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { identityRoutes } from "./identity";

suiteFor(
  "database",
  "nats",
  "valkey",
)("server-verified self identity", () => {
  test("real OAuth and browser credentials return the same person", () =>
    withAdminOAuth(async ({ userId, readHeaders, sessionHeaders }) => {
      for (const headers of [readHeaders, sessionHeaders]) {
        const response = await identityRoutes.request("/", { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ kind: "user", id: userId });
      }
    }));

  for (const kind of ["agent", "standalone"] as const)
    test(`a real ${kind} key reports its own account and stops working on disable`, async () => {
      const account = await serviceAccounts.createStandalone({ name: `Self identity ${crypto.randomUUID()}` });
      if (!account.ok) throw new Error("Fixture account failed");
      await sql`UPDATE auth.service_accounts SET kind = ${kind} WHERE id = ${account.data.id}::uuid`;
      try {
        const key = await serviceAccountCredentials.createApiToken({
          serviceAccountId: account.data.id,
          name: "Self identity",
          scopes: ["read"],
        });
        if (!key.ok) throw new Error("Fixture key failed");
        const headers = { authorization: `Bearer ${key.data.token}` };
        const response = await identityRoutes.request("/", { headers });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          kind: "service_account",
          id: account.data.id,
          name: account.data.name,
          serviceAccountOwner: "organization",
          serviceAccountAccess: "own",
        });
        const disabled = await serviceAccounts.setStatus({ id: account.data.id, status: "disabled" });
        expect(disabled.ok).toBe(true);
        expect((await identityRoutes.request("/", { headers })).status).toBe(401);
      } finally {
        await sql`DELETE FROM auth.service_accounts WHERE id=${account.data.id}::uuid`;
      }
    });
});
