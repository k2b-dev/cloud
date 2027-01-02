// The account of a person on the access list of an app, through the routes that Cloud adds to every app and through `cld`:
// who can add it, what everybody else reads, and which accounts the search offers before anyone types.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { z } from "zod";
import { firstPartyModuleSource, installModules } from "../../../apps/cloud/cli/test/fixtures/first-party";
import { appAccessManagementPath } from "../../../packages/cloud/src/_internal/app-access-path";
import { migrateCloudAi } from "../../../packages/cloud/src/ai/migrate";
import { aiProjectsRoutes } from "../../../packages/cloud/src/ai/projects-routes";
import { aiSkillsRoutes } from "../../../packages/cloud/src/ai/skills-routes";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import { createAppAccessRoutes, createOwnedAppAccessRoutes } from "../../../packages/cloud/src/api/app-access";
import type { AppMeta } from "../../../packages/cloud/src/contracts/app";
import { appAccess, compileAppAccess } from "../../../packages/cloud/src/contracts/app-access";
import { AccessEntrySchema } from "../../../packages/cloud/src/contracts/shared";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import type { AuthContext } from "../../../packages/cloud/src/server";
import { useRegisteredTestApp } from "../../../packages/cloud/src/services/identity/application.test-fixture";
import { prepareIdentitySigner } from "../../../packages/cloud/src/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../../packages/cloud/src/services/identity/runtime-config";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("own_account_sharing");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const APP = "ownaccountlist";
const access = compileAppAccess(appAccess.grants());
const meta: AppMeta = {
  id: APP,
  name: "Fictional app",
  icon: "ti ti-box",
  description: "Integration fixture",
  routes: [`/api/${APP}`],
  access,
};
const ORIGIN = "http://cloud.test";
const app = new Hono<AuthContext>()
  .route("/api/accounts", createAccountsEntitiesRoutes())
  .route("/api/ai/skills", aiSkillsRoutes)
  .route("/api/ai/projects", aiProjectsRoutes)
  .route("/_cloud/app-access", createAppAccessRoutes())
  .route(appAccessManagementPath(meta), createOwnedAppAccessRoutes(meta));

type Headers = Record<string, string>;
let count = 0;
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const addPerson = async (name: string, options: { profile?: "user" | "guest"; admin?: boolean } = {}) => {
  const id = idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`sharing-${++count}`}, 'local', ${options.profile ?? "user"}, ${name}, ${options.admin ?? false}) RETURNING id`,
  );
  const session: Headers = {
    cookie: `session_token=${await createTestSession(id)}`,
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    origin: ORIGIN,
  };
  return { id, session };
};
type Person = Awaited<ReturnType<typeof addPerson>>;
const addAccount = async (person: Person, name: string) =>
  valueOf(await serviceAccounts.createOwnOfPerson({ name, userId: person.id, createdBy: person.id })).id;
const addAllRights = async (person: Person, name: string) =>
  valueOf(await serviceAccounts.createUserDelegated({ name, delegatedUserId: person.id, createdBy: person.id })).id;
const tokenOf = async (serviceAccountId: string, scopes: string[] | null) =>
  valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes })).token;
const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}`, "x-forwarded-for": uniqueCallerAddress() });
/** What a program gets when the person signs in to it, such as `cld login`. */
const signedInProgram = async (person: Person) => {
  const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${person.id}::uuid`;
  const signer = await prepareIdentitySigner("oauth");
  const { issuer } = await getIdentityRuntimeConfig();
  const claims = { token_use: "access", client_id: "cloud-cli", id: person.id, auth_epoch: Number(row?.auth_epoch), scope: "read write" };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience("cloud")
    .setSubject(person.id)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signer.key);
};
const disable = (id: string) => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;

const Entries = z.array(AccessEntrySchema);
const list = async (headers: Headers) => {
  const answer = await app.request(appAccessManagementPath(meta), { headers });
  if (answer.status !== 200) return { status: answer.status, entries: [], text: await answer.text() };
  const body: unknown = await answer.json();
  return { status: 200, entries: z.object({ entries: Entries }).parse(body).entries, text: JSON.stringify(body) };
};
const change = async (headers: Headers, body: unknown, path = appAccessManagementPath(meta)) => {
  const answer = await app.request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: answer.status,
    body: z
      .object({ code: z.string().optional(), message: z.string().optional() })
      .loose()
      .parse(await answer.json()),
  };
};
const grant = (headers: Headers, serviceAccountId: string, permission: "read" | "admin" = "read", path?: string) =>
  change(headers, { action: "grant", principal: { type: "service_account", serviceAccountId }, permission }, path);
/** The entries of the list as they are stored; nobody but these people is on it. */
const startList = async (managers: Person[], users: Person[] = []) => {
  await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM auth.app_access WHERE app_id = ${APP})`;
  await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${APP}, now()) ON CONFLICT DO NOTHING`;
  for (const [people, permission] of [
    [managers, "admin"],
    [users, "read"],
  ] as const)
    for (const person of people) {
      const id = idOf(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${person.id}::uuid, ${permission}) RETURNING id`);
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${APP}, ${id}::uuid)`;
    }
};
const entryOf = async (headers: Headers, id: string) => {
  const { entries } = await list(headers);
  return entries.find(({ principal }) =>
    principal.type === "user" ? principal.userId === id : principal.type === "service_account" && principal.serviceAccountId === id,
  );
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("the account of a person on the list of an app", () => {
  useRegisteredTestApp(APP, access);
  useRegisteredTestApp("core", { kind: "signedIn" });
  let [anna, ben, reader, administrator]: Person[] = [];
  const people = () => {
    if (!anna || !ben || !reader || !administrator) throw new Error("The people are missing");
    return { anna, ben, reader, administrator };
  };
  beforeAll(async () => {
    anna = await addPerson("Anna Example");
    ben = await addPerson("Ben Example");
    reader = await addPerson("Rita Reader");
    administrator = await addPerson("Ada Administrator", { admin: true });
  });

  test("the person who owns it adds it; for everybody else it does not exist", async () => {
    const { anna, ben, reader, administrator } = people();
    await startList([anna, ben], [reader]);
    const [account, disabled, allRights] = [
      await addAccount(anna, "Night script"),
      await addAccount(anna, "Old script"),
      await addAllRights(anna, "Personal key"),
    ];
    await disable(disabled);

    const answer = await grant(ben.session, crypto.randomUUID());
    expect(answer).toMatchObject({ status: 400, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const permission of ["read", "admin"] as const) {
      for (const id of [account, disabled, allRights, crypto.randomUUID()])
        expect(await grant(ben.session, id, permission)).toEqual(answer);
      for (const id of [disabled, crypto.randomUUID()]) expect(await grant(anna.session, id, permission)).toEqual(answer);
    }
    expect(await grant(anna.session, allRights)).toMatchObject({ body: { code: "ACCOUNT_USES_RIGHTS_OF_ITS_PERSON" } });
    expect(await grant(anna.session, account, "admin")).toMatchObject({ body: { code: "BAD_INPUT" } });
    expect((await list(anna.session)).entries).toHaveLength(3);

    expect(await grant(anna.session, account)).toMatchObject({
      status: 200,
      body: { entry: { permission: "read", serviceAccountOwnerName: "Anna Example" } },
    });
    // Whoever manages the list reads whose account it is, and can remove it. Nobody else reads the list.
    const seen = await entryOf(ben.session, account);
    expect(seen).toMatchObject({ displayName: "Night script", serviceAccountOwnerName: "Anna Example" });
    for (const headers of [reader.session, administrator.session]) {
      const refused = await list(headers);
      expect(refused.status).toBe(403);
      expect(refused.text).not.toContain("Anna");
    }
    expect((await list(anna.session)).entries.filter((entry) => entry.serviceAccountOwnerName)).toHaveLength(1);
    expect((await change(ben.session, { action: "revoke", accessId: seen?.id })).status).toBe(200);
    expect(await entryOf(anna.session, account)).toBeUndefined();
    // Now it is an account that Ben never sees again.
    expect(await grant(ben.session, account)).toEqual(answer);
  });

  test("gives the same answer as for an account that does not exist", async () => {
    const { anna, ben } = people();
    await startList([anna, ben]);
    const account = await addAccount(anna, "Evening script");
    const answer = await grant(ben.session, crypto.randomUUID());
    expect(answer).toMatchObject({ status: 400, body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    for (const change of [
      (tx: typeof sql) => tx`UPDATE auth.users SET display_name = display_name WHERE id = ${anna.id}::uuid`,
      (tx: typeof sql) => tx`UPDATE auth.service_accounts SET name = name WHERE id = ${account}::uuid`,
    ])
      await sql.begin(async (tx) => {
        await change(tx);
        for (const id of [account, crypto.randomUUID()]) expect(await grant(ben.session, id)).toEqual(answer);
        expect(await grant(anna.session, account)).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
      });
    expect(await grant(anna.session, account)).toMatchObject({ status: 200 });

    // While its owner does not manage the list, the entry of the account is paused.
    const own = await entryOf(ben.session, anna.id);
    expect((await change(ben.session, { action: "update", accessId: own?.id, permission: "read" })).status).toBe(200);
    expect(await entryOf(ben.session, account)).toMatchObject({ atRest: true });
    await sql.begin(async (tx) => {
      await tx`UPDATE auth.service_accounts SET name = name WHERE id = ${account}::uuid`;
      expect(await grant(ben.session, account)).toEqual(answer);
    });
    expect(await entryOf(ben.session, account)).toMatchObject({ atRest: true });
  });

  test("a program with all rights of the person adds it, and no program with rights of its own does", async () => {
    const { anna, ben } = people();
    await startList([anna, ben]);
    const account = await addAccount(anna, "Program script");
    const organization = idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('Agent', 'agent') RETURNING id`);
    const ofObject = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Import', 'resource_bound', 'demo', 'item', 'one') RETURNING id`,
    );
    const code = (await insertCodeAccount(`demo.item:${crypto.randomUUID()}`)).id;
    // These accounts belong to nobody in person, so everybody who manages the list adds them as before.
    for (const id of [organization, ofObject, code]) expect(await grant(ben.session, id)).toMatchObject({ status: 200 });

    const answer = await grant(ben.session, crypto.randomUUID());
    // The account of the organization manages the list itself now, and still cannot add the account of a person.
    const entry = await entryOf(ben.session, organization);
    expect((await change(ben.session, { action: "update", accessId: entry?.id, permission: "admin" })).status).toBe(200);
    const agent = bearer(await tokenOf(organization, null));
    expect((await list(agent)).status).toBe(200);
    expect(await grant(agent, account)).toEqual(answer);
    for (const id of [account, ofObject])
      expect(await grant(bearer(await tokenOf(id, null)), account)).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });

    // A key with all rights of Ben is Ben, not the owner of the account.
    const keyOfBen = bearer(await tokenOf(await addAllRights(ben, "Key of Ben"), ["read", "write"]));
    expect(await grant(keyOfBen, account)).toEqual(answer);
    const programs = [
      bearer(await tokenOf(await addAllRights(anna, "Key of Anna"), ["read", "write"])),
      bearer(await signedInProgram(anna)),
    ];
    for (const program of programs) {
      expect(await grant(program, account)).toMatchObject({ status: 200 });
      const added = await entryOf(anna.session, account);
      expect((await change(anna.session, { action: "revoke", accessId: added?.id })).status).toBe(200);
    }
  });

  test("the account with which an app signs in is refused with its own reason, for whoever manages the list", async () => {
    const { anna, ben } = people();
    await startList([anna, ben]);
    const signIn = valueOf(
      await serviceAccounts.createResourceBound({
        name: "Other app",
        appId: "ownaccountother",
        resourceType: "cloud.app",
        resourceId: "ownaccountother",
      }),
    ).id;
    for (const { session } of [anna, ben])
      for (const permission of ["read", "admin"] as const)
        expect(await grant(session, signIn, permission)).toMatchObject({ status: 400, body: { code: "ACCOUNT_ONLY_SIGNS_APP_IN" } });
    expect(await grant(ben.session, await addAccount(anna, "Hidden script"))).toMatchObject({
      status: 400,
      body: { code: "ACCOUNT_NOT_AVAILABLE" },
    });
  });

  test("an administrator of Cloud cannot add an own account to a list that nobody shared with them", async () => {
    const { anna, administrator } = people();
    await startList([anna]);
    const account = await addAccount(administrator, "Script of the administrator");
    expect(await grant(administrator.session, account)).toMatchObject({ status: 403, body: { code: "FORBIDDEN" } });
    const repair = `/_cloud/app-access/${APP}?repair=1`;
    expect(await grant(administrator.session, account, "read", repair)).toMatchObject({ body: { code: "ACCOUNT_OWNER_DOES_NOT_MANAGE" } });
    const ofAnna = await addAccount(anna, "Not for the administrator");
    expect(await grant(administrator.session, ofAnna, "read", repair)).toMatchObject({ body: { code: "ACCOUNT_NOT_AVAILABLE" } });
    expect((await list(anna.session)).entries).toHaveLength(1);
  });

  test("the entry through which the person manages goes away while they add the account: nothing is left that counts", async () => {
    const { anna, ben } = people();
    for (let round = 0; round < 8; round++) {
      await startList([anna, ben]);
      const account = await addAccount(anna, `Race ${round}`);
      const manages = await entryOf(ben.session, anna.id);
      const [added, removed] = await Promise.all([
        grant(anna.session, account),
        change(ben.session, { action: "revoke", accessId: manages?.id }),
      ]);
      expect(removed.status).toBe(200);
      expect([200, 403]).toContain(added.status);
      expect((await list(ben.session)).entries.map((entry) => entry.principal)).toEqual([{ type: "user", userId: ben.id }]);
    }
  });

  describe("the search before anyone types", () => {
    const Answer = z.object({
      items: z.array(z.object({ kind: z.literal("service_account"), serviceAccount: z.object({ id: z.string() }) })),
      pagination: z.object({ total: z.number(), has_next: z.boolean() }),
    });
    const search = async (headers: Headers, query: Record<string, string> = {}) => {
      const params = new URLSearchParams({
        kinds: "service_account",
        service_account_owner: "me",
        service_account_status: "active",
        ...query,
      });
      const answer = await app.request(`/api/accounts/entities?${params}`, { headers });
      if (answer.status !== 200) return answer.status;
      const { items, pagination } = Answer.parse(await answer.json());
      return { ids: items.map((item) => item.serviceAccount.id), total: pagination.total, more: pagination.has_next };
    };
    const nothing = { ids: [], total: 0, more: false };

    test("everybody gets their own accounts, page by page, and nothing of anybody else", async () => {
      const [mia, otto, guest, ada] = [
        await addPerson("Mia Example"),
        await addPerson("Otto Example"),
        await addPerson("Gast Example", { profile: "guest" }),
        await addPerson("Ada Example", { admin: true }),
      ];
      const own = [await addAccount(mia, "A script"), await addAccount(mia, "B script"), await addAccount(mia, "C script")] as const;
      const ofOtto = await addAccount(otto, "D script");
      const ofGuest = await addAccount(guest, "E script");
      await disable(await addAccount(mia, "F disabled"));
      const allRights = await addAllRights(mia, "G personal key");
      await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('H organization', 'standalone')`;

      const programs = [mia.session, bearer(await tokenOf(allRights, ["read"])), bearer(await signedInProgram(mia))];
      for (const headers of programs) {
        expect(await search(headers)).toEqual({ ids: [...own], total: 3, more: false });
        expect(await search(headers, { page: "1", per_page: "2" })).toEqual({ ids: [own[0], own[1]], total: 3, more: true });
        expect(await search(headers, { page: "2", per_page: "2" })).toEqual({ ids: [own[2]], total: 3, more: false });
        // The accounts that are on the list already are left out, also from the total.
        expect(await search(headers, { exclude_service_account_ids: own[0] })).toMatchObject({ ids: [own[1], own[2]], total: 2 });
        // Nothing here changes with an account of somebody else.
        expect(await search(headers, { exclude_service_account_ids: ofOtto })).toMatchObject({ total: 3 });
        expect(await search(headers, { service_account_ids: ofOtto })).toEqual(nothing);
        expect(await search(headers, { service_account_ids: `${ofOtto},${own[1]}` })).toMatchObject({ ids: [own[1]], total: 1 });
        expect(await search(headers, { page: "3", per_page: "2" })).toMatchObject({ ids: [] });
      }
      expect(await search(otto.session)).toEqual({ ids: [ofOtto], total: 1, more: false });
      expect(await search(guest.session)).toEqual({ ids: [ofGuest], total: 1, more: false });
      expect(await search(ada.session)).toEqual(nothing);

      expect(await search(bearer(await tokenOf(own[0], null)))).toBe(403);
      // An account of the organization reads what is shared with it. The account of a person is never one of its own.
      const agent = idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('Directory agent', 'agent') RETURNING id`);
      await sql`INSERT INTO auth.directory_shares (recipient_id, service_account_id) VALUES (${agent}::uuid, ${own[0]}::uuid)`;
      expect(await search(bearer(await tokenOf(agent, null)))).toEqual(nothing);
    });
  });

  test("a key with all rights of a person finds in the directory search what that person finds", async () => {
    const [mia, otto] = [await addPerson("Mia Directory"), await addPerson("Otto Directory")];
    const own = await addAccount(mia, "Directory script");
    const callers = {
      person: mia.session,
      "key with all rights": bearer(await tokenOf(await addAllRights(mia, "Key of Mia"), ["read", "write"])),
      "key of the account with rights of its own": bearer(await tokenOf(own, null)),
      "second person": otto.session,
      "key with all rights of the second person": bearer(await tokenOf(await addAllRights(otto, "Key of Otto"), ["read", "write"])),
    };
    const answers: Record<string, unknown> = {};
    for (const [caller, headers] of Object.entries(callers)) {
      const answer = await app.request("/api/accounts/entities?kinds=service_account&per_page=100", { headers });
      const text = await answer.text();
      answers[caller] = { status: answer.status, finds: text.includes(own) && text.includes("Directory script") };
      if (caller === "key with all rights")
        expect(JSON.parse(text)).toEqual(
          await (await app.request("/api/accounts/entities?kinds=service_account&per_page=100", { headers: mia.session })).json(),
        );
    }
    expect(answers).toEqual({
      person: { status: 200, finds: true },
      "key with all rights": { status: 200, finds: true },
      "key of the account with rights of its own": { status: 403, finds: false },
      "second person": { status: 200, finds: false },
      "key with all rights of the second person": { status: 200, finds: false },
    });
  });

  describe("cld", () => {
    let home = "";
    let server: ReturnType<typeof Bun.serve> | undefined;
    beforeAll(async () => {
      home = await mkdtemp(join(tmpdir(), "cld-own-account-"));
      await installModules(home, {
        [APP]: new URL("../../fixtures/app-access-cli.ts", import.meta.url).pathname,
        assistant: firstPartyModuleSource("assistant"),
      });
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    });
    afterAll(async () => {
      await server?.stop(true);
      if (home) await rm(home, { recursive: true, force: true });
    });
    const entry = new URL("../../../apps/cloud/cli/src/index.ts", import.meta.url).pathname;
    const cld = async (token: string, ...args: string[]) => {
      const child = Bun.spawn({
        cmd: [process.execPath, "run", entry, "--server", `http://127.0.0.1:${server?.port}`, "--token", token, ...args],
        cwd: home,
        env: { ...process.env, CLD_LOCALE: "en", HOME: home, XDG_CONFIG_HOME: home },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { code, out, err };
    };

    test("the owner adds, renews and removes the account by name or ID; somebody else reads why not", async () => {
      const { anna, ben } = people();
      await startList([anna, ben]);
      const name = `Backup ${crypto.randomUUID()}`;
      const account = await addAccount(anna, name);
      const [asAnna, asBen] = [
        await tokenOf(await addAllRights(anna, "cld of Anna"), ["read", "write"]),
        await tokenOf(await addAllRights(ben, "cld of Ben"), ["read", "write"]),
      ];
      const use = ["--permission", "use"];
      const byName = ["--service-account", name];

      // Ben does not find the name, and the ID gets the answer of an account that does not exist.
      const unknownName = await cld(asBen, APP, "access", "grant", ...byName, ...use);
      expect(unknownName.code).not.toBe(0);
      expect(unknownName.err).toContain("You find no service account called");
      const [foreign, unknown] = [
        await cld(asBen, APP, "access", "grant", "--service-account", account, ...use),
        await cld(asBen, APP, "access", "grant", "--service-account", crypto.randomUUID(), ...use),
      ];
      expect(foreign).toEqual(unknown);
      expect(foreign.code).not.toBe(0);
      expect(foreign.err).toContain("Only the person who owns an account can add it");
      const german = await cld(asBen, "--locale", "de", APP, "access", "grant", "--service-account", account, ...use);
      expect(german.err).toContain("Das Konto einer Person kann nur diese Person hinzufügen");

      const added = await cld(asAnna, APP, "access", "grant", ...byName, ...use);
      expect(added).toMatchObject({ code: 0, err: "" });
      const manages = await cld(asAnna, APP, "access", "set", ...byName, "--permission", "manage");
      expect(manages.err).toContain("This service account cannot manage access.");
      const listed = await cld(asBen, APP, "access", "list");
      expect(listed.out).toMatch(new RegExp(`PRINCIPAL +TYPE +OWNER +PERMISSION[\\s\\S]*${name} +service account +Anna Example +read `));

      // Anna manages the list through a group now, so the entry rests until it is renewed.
      const group = idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, 'Editors', 'local') RETURNING id`);
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna.id}::uuid, ${group}::uuid)`;
      expect(await cld(asBen, APP, "access", "grant", "--group", group, "--permission", "manage")).toMatchObject({ code: 0 });
      expect(await cld(asBen, APP, "access", "set", "--user", anna.id, ...use)).toMatchObject({ code: 0 });
      const Listed = z.object({ entries: Entries });
      const resting = Listed.parse(JSON.parse((await cld(asBen, "--json", APP, "access", "list")).out)).entries.find((item) => item.atRest);
      expect(resting).toMatchObject({ displayName: name, serviceAccountOwnerName: "Anna Example", atRest: true });
      expect((await cld(asBen, APP, "access", "list")).out).toMatch(/read \(paused\)[\s\S]*Paused: this entry gives no access now/);

      const byBen = await cld(asBen, APP, "access", "set", "--access-id", resting?.id ?? "", ...use);
      expect(byBen).toMatchObject({ code: 0, out: expect.stringContaining("still paused") });
      const renewed = await cld(asAnna, APP, "access", "set", "--access-id", resting?.id ?? "", ...use);
      expect(renewed).toMatchObject({ code: 0, out: expect.stringContaining("Granted read") });
      expect(await entryOf(anna.session, account)).toMatchObject({ id: resting?.id, permission: "read" });
      expect((await entryOf(anna.session, account))?.atRest).toBeUndefined();

      const revoked = await cld(asBen, APP, "access", "revoke", "--access-id", resting?.id ?? "", "--yes");
      expect(revoked).toMatchObject({ code: 0 });
      expect(await entryOf(anna.session, account)).toBeUndefined();
    }, 120_000);

    test("only the owner makes a paused entry of a Skill count again; a Project takes no account of a person", async () => {
      await migrateCloudAi();
      const [anna, ben] = [await addPerson("Anna Example"), await addPerson("Ben Example")];
      const suffix = crypto.randomUUID().slice(0, 8);
      const [skill, project] = [`weekly-${suffix}`, `Release ${suffix}`];
      const account = await addAccount(anna, `Skill script ${suffix}`);
      const group = idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${suffix}, 'Writers', 'local') RETURNING id`);
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${anna.id}::uuid, ${group}::uuid)`;
      const create = (path: string, body: unknown) =>
        app.request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { ...anna.session, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      expect((await create("/api/ai/skills", { name: skill, description: "Fixture", instructions: "Use it." })).status).toBe(201);
      expect(
        (await create("/api/ai/projects", { name: project, description: "Fixture", icon: "ti ti-book", instructions: "Keep notes." }))
          .status,
      ).toBe(201);

      const [asAnna, asBen] = [
        await tokenOf(await addAllRights(anna, "cld of Anna"), ["read", "write", "admin"]),
        await tokenOf(await addAllRights(ben, "cld of Ben"), ["read", "write", "admin"]),
      ];
      const access = (token: string, kind: "skills" | "projects", action: string, ...args: string[]) =>
        cld(token, "assistant", kind, "access", action, kind === "skills" ? skill : project, ...args);
      // Entries of a Skill have short IDs.
      const Listed = z.array(AccessEntrySchema.extend({ id: z.string() }));
      const entryOfAccount = async () => {
        const { out } = await cld(asAnna, "--json", "assistant", "skills", "access", "list", skill);
        const entries = Listed.parse(JSON.parse(out).entries);
        return entries.find(({ principal }) => principal.type === "service_account" && principal.serviceAccountId === account);
      };
      const manage = ["--permission", "admin"];
      const read = ["--permission", "read"];
      expect(await access(asAnna, "skills", "grant", "--user", ben.id, ...manage)).toMatchObject({ code: 0 });
      expect(await access(asAnna, "skills", "grant", "--service-account", account, ...read)).toMatchObject({ code: 0 });
      // Anna manages the Skill through the group now.
      expect(await access(asBen, "skills", "grant", "--group", group, ...manage)).toMatchObject({ code: 0 });
      expect(await access(asBen, "skills", "set", "--user", anna.id, ...read)).toMatchObject({ code: 0 });
      const paused = await entryOfAccount();
      expect(paused).toMatchObject({ atRest: true, permission: "read" });

      const setEntry = ["--access-id", paused?.id ?? "", "--permission", "write"];
      expect(await access(asBen, "skills", "set", ...setEntry)).toMatchObject({ code: 0, out: expect.stringContaining("still paused") });
      expect(await entryOfAccount()).toMatchObject({ atRest: true, permission: "write" });
      const byBen = await access(asBen, "skills", "set", "--service-account", account, ...read);
      expect(byBen.code).not.toBe(0);
      expect(byBen.err).toContain("Only the person who owns an account can add it");
      expect(await access(asAnna, "skills", "set", ...setEntry)).toMatchObject({ code: 0, out: expect.stringContaining("Granted write") });
      const counts = await entryOfAccount();
      expect(counts).toMatchObject({ id: paused?.id, permission: "write" });
      expect(counts?.atRest).toBeUndefined();

      const inProject = await access(asAnna, "projects", "set", "--service-account", account, ...read);
      expect(inProject.code).not.toBe(0);
      expect(inProject.err).toContain("cannot be added here");
    }, 120_000);
  });
});
