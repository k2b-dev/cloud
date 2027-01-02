import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts, accountsAppService, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { z } from "zod";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { firstKeyPage } from "../frontend/service-accounts/account-keys.server";
import { searchAccounts } from "../search";
import routes from "./service-accounts";

const context = { locale: "en", timeZone: "UTC" };
const Answer = z.object({
  credentials: z.array(z.looseObject({ id: z.string(), serviceAccount: z.looseObject({ id: z.string() }) })),
  pagination: z.object({ total: z.number() }),
});

type KeyFilters = NonNullable<NonNullable<Parameters<typeof serviceAccountCredentials.listOverview>[0]>["filter"]>;
type NeverFinding = "serviceAccountKind" | "appId" | "resourceType" | "resourceId";

const suite = suiteFor("database", "nats", "valkey");
suite("the accounts of people with rights of their own", () => {
  test("an administrator sees and stops them in the administration, and nobody finds them anywhere else", async () => {
    const suffix = crypto.randomUUID();
    const person = async (name: string, admin = false) => {
      const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,display_name,admin)
        VALUES (${`${name}-${suffix}`},'local','user',${name},${admin}) RETURNING id`;
      return row!.id;
    };
    const [administrator, mia, stranger] = [await person("ada", true), await person("mia"), await person("tom")];
    const name = `Backup ${suffix}`;
    const own = await serviceAccounts.createOwnOfPerson({ name, userId: mia, createdBy: mia });
    if (!own.ok) throw new Error(own.error.message);
    const accountId = own.data.id;
    const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Nightly", scopes: null });
    if (!key.ok) throw new Error(key.error.message);
    const keyId = key.data.credential.id;
    const asked = async (userId: string, path: string, method = "GET") =>
      routes.request(path, {
        method,
        headers: { cookie: `session_token=${await createTestSession(userId)}`, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" },
      });
    try {
      // The list of keys, whole and by its filters, and the record of the person show it.
      for (const query of [`userId=${mia}&owner=person&status=active`, `owner=person&search=${suffix}`, `serviceAccountId=${accountId}`]) {
        const answer = Answer.parse(await (await asked(administrator, `/?${query}`)).json());
        expect(answer.pagination.total, query).toBe(1);
        expect(answer.credentials[0], query).toMatchObject({
          id: keyId,
          name: "Nightly",
          status: "active",
          serviceAccount: { id: accountId, name, status: "active" },
          owner: { kind: "person", userId: mia, name: "mia" },
        });
      }
      const record = await firstKeyPage({ kind: "person", userId: mia }, context, keyId);
      expect(record).toMatchObject({ total: 1, keys: [{ id: keyId }], open: { id: keyId, account: { id: accountId } } });
      expect(await firstKeyPage({ kind: "person", userId: stranger }, context, keyId)).toMatchObject({ total: 0, open: null });

      // Whoever does not ask for them gets a list without them, whichever filter it uses. A new filter that is not tried
      // here is a type error.
      const finding: Record<Exclude<keyof KeyFilters, NeverFinding | "ownAccountsOfPeople">, KeyFilters[]> = {
        search: [{ search: suffix }, { search: name }, { search: key.data.credential.tokenPrefix }],
        automatic: [{ automatic: "hide" }, { automatic: "include" }],
        owner: [{ owner: "person" }],
        credentialStatus: [{ credentialStatus: "active" }],
        userId: [{ userId: mia }],
        serviceAccountId: [{ serviceAccountId: accountId }],
      };
      // Such an account has none of the stored kinds and no app or object, so these never show it, also with the option.
      const neverFinding: Record<NeverFinding, KeyFilters[]> = {
        serviceAccountKind: [{ serviceAccountKind: ["user_delegated", "resource_bound", "standalone", "agent", "code"] }],
        appId: [{ appId: "accounts" }],
        resourceType: [{ resourceType: "space" }],
        resourceId: [{ resourceId: accountId }],
      };
      // The newest keys come first, so the first page holds the key as soon as a list may show it.
      const lists = async (filter: KeyFilters) =>
        (await serviceAccountCredentials.listOverview({ pagination: { page: 1, perPage: 500 }, filter })).items.some(
          (entry) => entry.serviceAccountId === accountId,
        );
      const all = { search: suffix, owner: "person", credentialStatus: "active", userId: mia, serviceAccountId: accountId } as const;
      for (const filter of [{}, all, ...Object.values(finding).flat()]) {
        expect(await lists(filter), `${JSON.stringify(filter)} without the option`).toBe(false);
        expect(await lists({ ...filter, ownAccountsOfPeople: "include" }), `${JSON.stringify(filter)} with the option`).toBe(true);
      }
      for (const filter of Object.values(neverFinding).flat())
        for (const option of [{}, { ownAccountsOfPeople: "include" as const }])
          expect(await lists({ ...filter, ...option }), JSON.stringify({ ...filter, ...option })).toBe(false);

      // No search, no picker and no list of accounts finds it, not even for an administrator.
      for (const userId of [administrator, stranger]) {
        const user = await accounts.users.get({ id: userId });
        if (!user) throw new Error("Fixture person missing");
        const actor = { userId, uid: user.uid, roles: user.roles, provider: user.provider };
        for (const wanted of [{ search: name }, { serviceAccountIds: [accountId] }])
          expect((await accountsAppService.entity.list({ actor, kinds: ["service_account"], ...wanted })).total).toBe(0);
        const found = await searchAccounts(
          { query: name, tags: [], limit: 10 },
          {
            locale: "en",
            authority: {
              actor: { kind: "user", user },
              accessSubject: { type: "user", userId },
              credentialKind: "session",
              scopes: [],
            },
          },
          accountsAppService.entity.list,
        );
        expect(found.ok).toBe(true);
        expect(JSON.stringify(found)).not.toContain(accountId);
      }
      const listed = await accountsAppService.account.directory({
        actor: { userId: administrator, uid: "fixture", roles: ["user", "admin"], provider: "local" },
        search: name,
      });
      expect(listed.ok && listed.data.total).toBe(0);

      // Somebody without the role reads nothing and stops nothing.
      expect((await asked(stranger, `/?userId=${mia}`)).status).toBe(403);
      expect((await asked(stranger, `/credentials/${keyId}`, "DELETE")).status).toBe(403);
      expect((await asked(mia, `/?userId=${mia}`)).status).toBe(403);
      expect((await serviceAccountCredentials.getOverview({ id: keyId }))?.status).toBe("active");

      expect((await asked(administrator, `/credentials/${keyId}`, "DELETE")).status).toBe(200);
      expect((await serviceAccountCredentials.getOverview({ id: keyId }))?.status).toBe("revoked");
      expect(
        await sql`SELECT 1 FROM audit.events WHERE target_id=${keyId} AND action='service_account_credential.revoke' AND outcome='allowed'`,
      ).toHaveLength(1);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${accountId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id IN (${administrator}::uuid,${mia}::uuid,${stranger}::uuid)`;
    }
  });
});
