import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { compileCapabilities, invokeCompiledCapability } from "../../_internal/capabilities";
import { isSignInAccountOfApp } from "../../access/service-account-facts";
import { aiModelAccess } from "../../ai/model-access";
import { aiProjects } from "../../ai/projects";
import { aiSkills } from "../../ai/skills";
import { appAccess, compileAppAccess } from "../../contracts/app-access";
import { defineCapabilities, type ResourcePrincipal } from "../../contracts/capabilities";
import type { PermissionLevel } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import * as connectionState from "../../runtime/connections";
import { signInAccountOfAppSql } from "../../services/accounts/group-sql";
import { canUseApp, usableAppIds } from "../../services/app-access";
import { resolveInvocationAuthority } from "../../services/identity/invocation-actor";
import { authorityFromParentInvocation, invocationAuthorityFromRequest } from "../../services/identity/invocation-authority";
import { signInvocationToken } from "../../services/identity/invocation-token";
import { nestedInvocationLeases } from "../../services/identity/nested-invocation";
import { ensureManagedServiceAccount } from "../../services/object-service-accounts";
import { toPgUuidArray } from "../../services/postgres";
import { createApiToken } from "../../services/service-account-credentials";
import { serviceAccounts } from "../../services/service-accounts";
import { objectOfAccount } from "../caller";
import { type AuthContext, auth, type RequestAuthority } from "../middleware/auth";
import {
  accessAtRest,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  buildAccessServiceAccountCondition,
  createAccess,
  deleteAccess,
  getAccess,
  getEffectivePermission,
  getEffectivePermissions,
  getMemberPermission,
  renewAccess,
  updateAccess,
} from "./access";
import { createPermissionContext, grantRule } from "./permission-context";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("app_sign_in_account");
  afterAll(() => database.drop());
}

const LEVELS = ["read", "write", "admin"] as const satisfies readonly PermissionLevel[];
const REFUSED = { ok: false, error: { code: "ACCOUNT_ONLY_SIGNS_APP_IN", status: 403 } };
/** The app whose accounts ask, and the app whose notes they ask for. */
const APP = "greenhouse";
const NOTES = "sign-in-notes";
const LISTED = { id: "sign-in-listed", access: compileAppAccess(appAccess.grants()) };
const ENTERED = { id: "sign-in-entered", access: compileAppAccess(appAccess.signedIn()) };
const MODEL = "sign-in-model";

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
/** Written past `createAccess()`: the question is what an entry gives, not whether it can be made. */
const addEntry = async (serviceAccountId: string | null, permission: PermissionLevel) =>
  idOf(await sql`INSERT INTO auth.access (service_account_id, permission) VALUES (${serviceAccountId}::uuid, ${permission}) RETURNING id`);

const notes = new Map<string, string[]>();
const addNote = (...entries: string[]) => {
  const id = crypto.randomUUID();
  notes.set(id, entries);
  return id;
};
const noteRule = grantRule({ name: "sign-in-notes.note", accessIds: (id) => notes.get(id) ?? [], binding: () => true });
const levelFor = (authority: RequestAuthority, id: string) => createPermissionContext(authority, { app: NOTES }).level(noteRule, id);
const compiled = compileCapabilities(
  NOTES,
  defineCapabilities({
    protocolVersion: 2,
    types: { note: { title: "Note", description: "A place of events.", reader: "note.read" } },
    events: {
      changed: { title: "Changed", description: "Changed.", version: 1, subject: "note", place: "note", schema: z.strictObject({}) },
    },
    queries: {
      "note.read": {
        title: "Read",
        description: "Read with ordinary access.",
        openWorld: false,
        input: z.strictObject({ id: z.string().describe("ID.") }),
        data: z.strictObject({ level: z.string() }),
        run: async ({ id }, { authority }) => {
          const level = authority ? await levelFor(authority, id) : "none";
          return level === "none"
            ? { ok: false as const, error: { code: "NOT_FOUND" as const, message: "Not found", status: 404 as const } }
            : { ok: true as const, data: { data: { level } } };
        },
      },
    },
  }),
);
/** Whether an event at this note reaches the account. */
const hears = async (id: string, principal: ResourcePrincipal) => {
  const check = compiled.queries.get("note.readable");
  if (!check) throw new Error("The check is missing");
  const answer = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: "note.readable",
    expectedSchemaHash: check.manifest.schemaHash,
    input: { id, principals: [principal] },
    context: {
      actor: { kind: "app", appId: "sign-in-caller" },
      accessSubject: { type: "none" },
      user: null,
      locale: "en",
      requestId: "sign-in",
      origin: "app",
      signal: new AbortController().signal,
    },
  });
  if (!answer.ok) throw new Error(answer.error.code);
  return z.object({ readable: z.array(z.unknown()) }).parse(answer.data.data).readable.length === 1;
};

const columns = () => ({
  userId: sql`a.user_id`,
  groupId: sql`a.group_id`,
  serviceAccountId: sql`a.service_account_id`,
  authenticatedOnly: sql`a.authenticated_only`,
  basisId: sql`a.basis_id`,
  basisInherited: sql`a.basis_inherited`,
  permission: sql`a.permission`,
});

/** The level that `account` gets out of these entries, asked in every way that needs no key. */
const everyWay = async (account: string, entries: string[]) => {
  const subject = { type: "service_account" as const, serviceAccountId: account };
  const note = addNote(...entries);
  const all = toPgUuidArray(entries);
  const listed = await sql<{ level: PermissionLevel }[]>`
    SELECT ${buildAccessPrincipalPermission({ subject, columns: columns() })} AS level FROM auth.access a
    WHERE a.id = ANY(${all}::uuid[]) AND ${buildAccessPrincipalCondition({ subject, columns: columns() })} ORDER BY level DESC LIMIT 1`;
  const [many, none] = await getEffectivePermissions({
    resources: [
      { subject, accessIds: entries },
      { subject, accessIds: [] },
    ],
  });
  expect(none).toBe("none");
  return {
    one: await getEffectivePermission({ accessIds: entries, subject }),
    many,
    list: listed[0]?.level ?? "none",
    event: await hears(note, subject),
  };
};

/** What another app sees that is asked with a key of this account: directly, and after a call through two apps. */
const authoritiesOf = async (account: string) => {
  const key = await createApiToken({ serviceAccountId: account, name: "Key", scopes: ["read", "write"] });
  if (!key.ok) throw new Error(key.error.message);
  const seen: RequestAuthority[] = [];
  const app = new Hono<AuthContext>().get("/note", auth.requireRole("*"), (c) => {
    if (c.get("actor")) seen.push(auth.getAuthority(c));
    return c.body(null, 204);
  });
  await app.request("/note", { headers: { authorization: `Bearer ${key.data.token}` } });
  const [direct] = seen;
  const passedOn = direct && invocationAuthorityFromRequest(direct);
  if (!passedOn) throw new Error("The key does not sign in");
  const call = { operation: "capability.query:note.read", schemaHash: null };
  const first = await signInvocationToken({ ...call, targetAppId: "sign-in-second", callingAppId: "sign-in-first", authority: passedOn });
  await nestedInvocationLeases.create(first.claims, {
    appId: "sign-in-second",
    deadline: first.claims.exp * 1_000,
    origin: "http",
  });
  const second = await signInvocationToken({
    ...call,
    targetAppId: NOTES,
    callingAppId: "sign-in-second",
    authority: authorityFromParentInvocation(first.claims),
    parent: first.claims,
  });
  const throughTwoApps = await resolveInvocationAuthority(second.claims);
  if (!throughTwoApps) throw new Error("The call through two apps has no authority");
  return { direct, throughTwoApps };
};

const atCloudApp = async (name: string, resourceId: string) => {
  const account = await serviceAccounts.createResourceBound({ name, appId: APP, resourceType: "cloud.app", resourceId });
  if (!account.ok) throw new Error(account.error.message);
  return account.data.id;
};
/** The account that the app keeps for its work. */
const forWork = async () => {
  const own = connectionState.connections();
  const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId: APP });
  try {
    const account = await ensureManagedServiceAccount({
      owner: { type: `${APP}.bed`, id: "one" },
      for: { type: `${APP}.rule`, id: "watering" },
      name: "Watering",
    });
    if (!account.ok) throw new Error(account.error.message);
    return account.data.id;
  } finally {
    spy.mockRestore();
  }
};

const SIGN_IN = ["the account with which the app signs in", "another account with which the app signs in"] as const;
const OTHERS = [
  "the Code of the app",
  "the account that the app keeps for its work",
  "an account of the app at the ID of another app",
  "an account of the organization",
] as const;

suiteFor(
  "database",
  "nats",
  "valkey",
)("the account with which an app signs in", () => {
  const accounts = {} as Record<(typeof SIGN_IN)[number] | (typeof OTHERS)[number], string>;
  beforeAll(async () => {
    accounts["the account with which the app signs in"] = await atCloudApp("Greenhouse", APP);
    accounts["another account with which the app signs in"] = await atCloudApp("Greenhouse, second", APP);
    accounts["the Code of the app"] = (await insertCodeAccount(`app:${APP}`)).id;
    accounts["the account that the app keeps for its work"] = await forWork();
    accounts["an account of the app at the ID of another app"] = await atCloudApp("Elsewhere", "orchard");
    accounts["an account of the organization"] = idOf(
      await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('Reports', 'standalone') RETURNING id`,
    );
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${LISTED.id}, '2026-01-01T00:00:00Z')`;
    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES (${MODEL})`;
    for (const account of Object.values(accounts)) {
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${LISTED.id}, ${await addEntry(account, "read")}::uuid)`;
      await sql`INSERT INTO ai.model_access (model_id, access_id) VALUES (${MODEL}, ${await addEntry(account, "read")}::uuid)`;
    }
  });

  test("a query and a loaded account answer the same question the same way", async () => {
    const answers = await sql<{ id: string; signs_in: boolean }[]>`
      SELECT sa.id, ${signInAccountOfAppSql()} AS signs_in FROM auth.service_accounts sa WHERE sa.id = ANY(${toPgUuidArray(Object.values(accounts))}::uuid[])`;
    expect(answers).toHaveLength(SIGN_IN.length + OTHERS.length);
    const signIn = SIGN_IN.map((name) => accounts[name]);
    for (const { id, signs_in } of answers) {
      const account = await serviceAccounts.get({ id });
      if (!account) throw new Error("The fixture account is missing");
      expect([signs_in, isSignInAccountOfApp(account)], account.name).toEqual([signIn.includes(id), signIn.includes(id)]);
    }
  });

  describe.each([...SIGN_IN])("%s", (name) => {
    test("gets nothing through shares, and only what is public", async () => {
      const account = accounts[name];
      const subject = { type: "service_account" as const, serviceAccountId: account };
      const nothing = { one: "none", many: "none", list: "none", event: false } as const;
      const shares = [await addEntry(account, "read"), await addEntry(account, "write")];
      for (const share of shares) expect(await everyWay(account, [share])).toEqual(nothing);
      for (const level of ["read", "write"] as const) {
        const open = await addEntry(null, level);
        const publicly = { one: level, many: level, list: level, event: true };
        expect(await everyWay(account, [open])).toEqual(publicly);
        expect(await everyWay(account, [...shares, open])).toEqual(publicly);
      }
      expect(await getMemberPermission({ accessIds: shares, subject })).toBe("none");
      // A query over accounts, such as everyone who can be assigned.
      expect(
        await sql`SELECT 1 FROM auth.service_accounts sa JOIN auth.access a ON a.id = ANY(${toPgUuidArray(shares)}::uuid[])
          WHERE sa.id = ${account}::uuid AND ${buildAccessServiceAccountCondition({ serviceAccountId: sql`sa.id`, columns: columns() })}`,
      ).toHaveLength(0);
    });

    test("opens with its key, and through two apps, only what is public", async () => {
      const account = accounts[name];
      const shared = addNote(await addEntry(account, "write"));
      const open = addNote(await addEntry(null, "read"));
      for (const [way, authority] of Object.entries(await authoritiesOf(account))) {
        expect([await levelFor(authority, shared), await levelFor(authority, open)], way).toEqual(["none", "read"]);
        expect([await canUseApp(authority, LISTED), await canUseApp(authority, ENTERED)], way).toEqual([false, true]);
        expect([...(await usableAppIds(authority, [LISTED, ENTERED]))], way).toEqual([ENTERED.id]);
      }
    });

    test("needs a rule that admits it, and then gets the level of what is public", async () => {
      const open = addNote(await addEntry(null, "write"));
      const rules = {
        withoutBinding: grantRule({ name: "sign-in-notes.default", accessIds: (id) => notes.get(id) ?? [] }),
        closed: grantRule({ name: "sign-in-notes.closed", accessIds: (id) => notes.get(id) ?? [], binding: () => false }),
        // As in the guide, for accounts that stay at their object.
        ownObject: grantRule({
          name: "sign-in-notes.own",
          accessIds: (id) => notes.get(id) ?? [],
          binding: (authority, id) => {
            const object = objectOfAccount(authority);
            return object?.type === `${NOTES}.note` && object.id === id;
          },
        }),
      };
      for (const [way, authority] of Object.entries(await authoritiesOf(accounts[name]))) {
        const context = createPermissionContext(authority, { app: NOTES });
        for (const [rule, denies] of Object.entries(rules)) expect(await context.level(denies, open), `${way}, ${rule}`).toBe("none");
        expect(await context.level(noteRule, open), way).toBe("write");
      }
    });

    test("may use no AI model that is shared with it", async () => {
      const models = [{ id: "listed", modelId: MODEL }];
      expect(await aiModelAccess.filterModels(models, { type: "service_account", serviceAccountId: accounts[name] })).toEqual([]);
    });

    test("cannot get a share, and the answer says what to do", async () => {
      const principal = { type: "service_account" as const, serviceAccountId: accounts[name] };
      const own = await addEntry(accounts[name], "read");
      for (const permission of LEVELS) {
        const created = await createAccess({ principal, permission });
        expect(created, permission).toMatchObject(REFUSED);
        if (!created.ok) expect(created.error.message).toContain("ensureManagedServiceAccount()");
        expect(await updateAccess({ id: own, permission }), permission).toMatchObject(REFUSED);
        expect(
          await renewAccess({ id: own, permission, resourceAccess: { own: [own], inherited: null }, requestedBy: null }),
          permission,
        ).toMatchObject(REFUSED);
      }
      // The object at which the account stands changes nothing.
      expect(await createAccess({ principal, permission: "admin", object: { type: "cloud.app", id: APP } })).toMatchObject(REFUSED);
      expect((await getAccess({ id: own }))?.permission).toBe("read");
    });

    test("can lose a share, and the entry says that it does not count", async () => {
      const principal = { type: "service_account" as const, serviceAccountId: accounts[name] };
      const [first, second] = [await addEntry(accounts[name], "write"), await addEntry(accounts[name], "write")];
      expect(await getAccess({ id: first })).toMatchObject({ permission: "write", atRest: true });
      const [row] = await sql<{ at_rest: boolean }[]>`SELECT ${accessAtRest()} AS at_rest FROM auth.access a WHERE a.id = ${first}::uuid`;
      expect(row?.at_rest).toBe(true);
      expect(await updateAccess({ id: first, permission: "none" })).toMatchObject({ ok: true });
      expect((await getAccess({ id: first }))?.permission).toBe("none");
      const resourceAccess = { own: [second], inherited: null };
      expect(await renewAccess({ id: second, permission: "none", resourceAccess, requestedBy: null })).toMatchObject({ ok: true });
      expect((await getAccess({ id: second }))?.permission).toBe("none");
      for (const id of [first, second]) {
        expect(await deleteAccess({ id })).toMatchObject({ ok: true });
        expect(await getAccess({ id })).toBeNull();
      }
      const nothing = await createAccess({ principal, permission: "none" });
      expect(nothing).toMatchObject({ ok: true });
    });
  });

  test.each([...OTHERS])("%s keeps what is shared with it", async (name) => {
    const account = accounts[name];
    const principal = { type: "service_account" as const, serviceAccountId: account };
    for (const level of ["read", "write"] as const) {
      const created = await createAccess({ principal, permission: level });
      if (!created.ok) throw new Error(created.error.message);
      const { id } = created.data;
      expect(await everyWay(account, [id])).toEqual({ one: level, many: level, list: level, event: true });
      expect(await getMemberPermission({ accessIds: [id], subject: principal })).toBe(level);
      expect((await getAccess({ id }))?.atRest).toBeUndefined();
      expect(await updateAccess({ id, permission: "write" })).toMatchObject({ ok: true });
      expect(await getEffectivePermission({ accessIds: [id], subject: principal })).toBe("write");
    }
    const models = [{ id: "listed", modelId: MODEL }];
    expect(await aiModelAccess.filterModels(models, principal)).toEqual(models);
  });

  test("the lists of AI models, Projects and Skills say which entry does not count", async () => {
    const project = idOf(await sql`INSERT INTO ai.projects (short_id, name) VALUES ('SgnPrj', 'Watering plan') RETURNING id`);
    const skill = idOf(
      await sql`INSERT INTO ai.skills (short_id, name, description, instructions)
        VALUES ('SgnSkl', 'watering', 'Watering', 'Water the beds.') RETURNING id`,
    );
    for (const [index, account] of Object.values(accounts).entries()) {
      const shortId = `Sgn${index}aa`;
      await sql`INSERT INTO ai.project_access (project_id, access_id, short_id) VALUES (${project}::uuid, ${await addEntry(account, "read")}::uuid, ${shortId})`;
      await sql`INSERT INTO ai.skill_access (skill_id, access_id, short_id) VALUES (${skill}::uuid, ${await addEntry(account, "read")}::uuid, ${shortId})`;
    }
    const paused = SIGN_IN.map((name) => accounts[name]).sort();
    const lists = {
      models: (await aiModelAccess.listForAdmin())[MODEL]?.entries,
      projects: await aiProjects.admin.listAccess(project),
      skills: await aiSkills.admin.listAccess(skill),
    };
    for (const [list, entries] of Object.entries(lists)) {
      expect(entries, list).toHaveLength(SIGN_IN.length + OTHERS.length);
      const resting = (entries ?? []).filter((entry) => entry.atRest === true);
      expect(
        resting.flatMap(({ principal }) => (principal.type === "service_account" ? [principal.serviceAccountId] : [])).sort(),
        list,
      ).toEqual(paused);
    }
  });

  test("another account at an app opens what is shared with it with its key, through two apps, and in the list of an app", async () => {
    const account = accounts["an account of the app at the ID of another app"];
    const shared = addNote(await addEntry(account, "write"));
    for (const [way, authority] of Object.entries(await authoritiesOf(account))) {
      expect(await levelFor(authority, shared), way).toBe("write");
      expect(await canUseApp(authority, LISTED), way).toBe(true);
    }
  });
});
