// Who finds recipients for an access list with `entities.search`: a person, and a program with all rights of this person,
// which gets exactly the same pages. Every account with rights of its own finds nobody.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { SignJWT } from "jose";
import { z } from "zod";
import { capabilityHttp } from "../../../../../scripts/fixtures/capability-http";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("recipient_search");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
const { sql } = await import("@k2b/cloud");
const { migrateCloudAi } = await import("@k2b/cloud/ai");
const { serviceAccounts, serviceAccountCredentials } = await import("@k2b/cloud/services");
const { useRegisteredTestApp } = await import("@k2b/cloud/services/identity/application.test-fixture");
const { createTestSession } = await import("@k2b/cloud/services/session/session.test-fixture");
const { useTestSettings } = await import("@k2b/cloud/services/settings/settings.test-fixture");
const { prepareIdentitySigner } = await import("@k2b/cloud/services/identity/key-ring");
const { getIdentityRuntimeConfig } = await import("@k2b/cloud/services/identity/runtime-config");
const { aiCapabilities } = await import("./capabilities");

const http = capabilityHttp("core", aiCapabilities);
type Headers = Record<string, string>;
type Person = { id: string; name: string; session: Headers };

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const addPerson = async (name: string, options: { guest?: boolean; admin?: boolean } = {}): Promise<Person> => {
  const id = idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`recipient-${crypto.randomUUID()}`}, 'local', ${options.guest ? "guest" : "user"}, ${name}, ${options.admin ?? false}) RETURNING id`,
  );
  const session = {
    cookie: `session_token=${await createTestSession(id)}`,
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    origin: "http://cloud.test",
  };
  return { id, name, session };
};
const keyOf = async (serviceAccountId: string, scopes: string[] | null = null): Promise<Headers> => ({
  authorization: `Bearer ${valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes })).token}`,
});
const ownAccount = async (person: Person, name: string) =>
  valueOf(await serviceAccounts.createOwnOfPerson({ name, userId: person.id, createdBy: person.id })).id;
const allRights = async (person: Person) =>
  valueOf(
    await serviceAccounts.createUserDelegated({ name: `All rights of ${person.name}`, delegatedUserId: person.id, createdBy: person.id }),
  ).id;
/** What a program gets when the person signs in to it. */
const signedIn = async (person: Person, scope: string): Promise<Headers> => {
  const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${person.id}::uuid`;
  const signer = await prepareIdentitySigner("oauth");
  const { issuer } = await getIdentityRuntimeConfig();
  const claims = { token_use: "access", client_id: "cloud-cli", id: person.id, auth_epoch: Number(row?.auth_epoch), scope };
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience("cloud")
    .setSubject(person.id)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signer.key);
  return { authorization: `Bearer ${token}` };
};

const Page = z.object({
  data: z.array(z.object({ label: z.string() }).loose()),
  page: z.object({ nextCursor: z.string().optional() }).loose(),
});
const ask = async (headers: Headers, input: Record<string, unknown>) => {
  const response = await http.request("/api/capabilities/v1/queries/core/entities.search", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ input }),
  });
  return { status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) };
};
/** Every page, one after the other, as a caller reads them. */
const pages = async (headers: Headers, input: Record<string, unknown> = {}) => {
  const read: z.infer<typeof Page>["data"][] = [];
  let cursor: string | undefined;
  do {
    const answer = await ask(headers, { ...input, limit: 3, ...(cursor ? { cursor } : {}) });
    expect(answer.status).toBe(200);
    const page = Page.parse(answer.body);
    read.push(page.data);
    cursor = page.page.nextCursor;
  } while (cursor);
  return read;
};
const labels = async (headers: Headers, input?: Record<string, unknown>) => (await pages(headers, input)).flat().map((row) => row.label);

suiteFor(
  "database",
  "valkey",
  "nats",
)("the search for recipients", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  let people: { anna: Person; ben: Person; guest: Person; admin: Person };
  let accounts: { ofAnna: string; ofBen: string; organization: string; agent: string; object: string; app: string; code: string };

  beforeAll(async () => {
    await migrateCloudAi();
    people = {
      anna: await addPerson("Anna Example"),
      ben: await addPerson("Ben Example"),
      guest: await addPerson("Gina Guest", { guest: true }),
      admin: await addPerson("Ada Admin", { admin: true }),
    };
    const team = idOf(
      await sql`INSERT INTO auth.groups (cn, name, provider) VALUES ('example-team', 'example-team', 'local') RETURNING id`,
    );
    await sql`INSERT INTO auth.groups (cn, name, provider) VALUES ('other-team', 'other-team', 'local')`;
    for (const person of [people.anna, people.guest])
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${person.id}::uuid, ${team}::uuid)`;
    accounts = {
      ofAnna: await ownAccount(people.anna, "Night script of Anna"),
      ofBen: await ownAccount(people.ben, "Night script of Ben"),
      organization: valueOf(await serviceAccounts.createStandalone({ name: "Warehouse sync", createdBy: null })).id,
      agent: valueOf(await serviceAccounts.createStandalone({ name: "Release agent", createdBy: null })).id,
      object: idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Mailbox key', 'resource_bound', 'mail', 'mailbox', 'inbox') RETURNING id`,
      ),
      app: idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Sign-in of inventory', 'resource_bound', 'inventory', 'cloud.app', 'inventory') RETURNING id`,
      ),
      code: (await insertCodeAccount("inventory.item:item-1", { title: "Stock report" })).id,
    };
    // Older accounts of the organization are still stored as `standalone`.
    await sql`UPDATE auth.service_accounts SET kind = 'standalone' WHERE id = ${accounts.organization}::uuid`;
  });

  for (const name of ["anna", "guest", "admin"] as const)
    test(`a program with all rights of a person gets the pages of this person: ${name}`, async () => {
      const person = people[name];
      const account = await allRights(person);
      const programs = {
        "a key without scopes": await keyOf(account),
        "a key that only reads": await keyOf(await allRights(person), ["read"]),
        "a sign-in that only reads": await signedIn(person, "read"),
        "a sign-in that may write": await signedIn(person, "read write"),
      };
      for (const input of [{}, { query: "example" }, { types: ["service_account"] }]) {
        const expected = await pages(person.session, input);
        for (const [program, headers] of Object.entries(programs)) expect(await pages(headers, input), program).toEqual(expected);
      }

      // A sign-in that may not read finds nobody.
      expect((await ask(await signedIn(person, "openid"), {})).status).toBe(403);
      expect((await ask(await keyOf(await allRights(person), []), {})).status).toBe(403);
      // And none at all as soon as the account is disabled.
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`;
      expect((await ask(programs["a key without scopes"], {})).status).toBe(401);
    });

  test("the program of a guest sees only this guest and the groups of this guest", async () => {
    const { anna, guest } = people;
    expect((await labels(await keyOf(await allRights(guest)))).sort()).toEqual(["Gina Guest", "example-team"]);
    expect(await labels(await keyOf(await allRights(anna)))).toEqual(expect.arrayContaining(["Ben Example", "example-team", "other-team"]));
  });

  test("only the owner finds an account with rights of its own, and nobody learns of the others", async () => {
    const { anna, ben, guest, admin } = people;
    for (const headers of [anna.session, await keyOf(await allRights(anna)), await signedIn(anna, "read")])
      expect(await labels(headers, { query: "Night script of Anna" })).toEqual(["Night script of Anna"]);

    for (const person of [ben, guest, admin]) {
      const program = await keyOf(await allRights(person));
      const nothing = await ask(program, { query: "No such account" });
      expect(nothing).toMatchObject({ status: 200, body: { data: [] } });
      for (const query of ["Night script of Anna", accounts.ofAnna, accounts.ofAnna.toUpperCase(), `All rights of ${anna.name}`])
        expect(await ask(program, { query }), query).toEqual(nothing);
    }
  });

  test("an account with rights of its own finds nobody", async () => {
    const refused = { status: 403, body: { code: "FORBIDDEN", message: "Recipient search requires a user." } };
    for (const name of ["ofAnna", "organization", "agent"] as const)
      expect(await ask(await keyOf(accounts[name]), { query: "Anna" }), name).toMatchObject(refused);
    for (const name of ["object", "app"] as const) {
      const answer = await ask(await keyOf(accounts[name], name === "app" ? ["admin"] : null), { query: "Anna" });
      expect(answer.status, name).toBe(403);
      expect(JSON.stringify(answer.body), name).not.toContain(people.anna.id);
    }

    // The search itself refuses each of them too, whatever let the request in.
    for (const [name, id] of Object.entries(accounts)) {
      const serviceAccount = await serviceAccounts.get({ id });
      if (!serviceAccount) throw new Error(`The account ${name} is missing`);
      const actor = { kind: "service_account" as const, serviceAccount, delegatedUser: null, scopes: [], unscoped: true as const };
      const accessSubject = { type: "service_account" as const, serviceAccountId: id };
      const answer = await aiCapabilities.queries["entities.search"].run(
        { query: "", limit: 20 },
        {
          authority: { actor, accessSubject, credentialKind: "api_key", scopes: [] },
          actor,
          accessSubject,
          user: null,
          locale: "en",
          requestId: crypto.randomUUID(),
          origin: "http",
          signal: new AbortController().signal,
        },
      );
      expect(answer, name).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    }
  });
});
