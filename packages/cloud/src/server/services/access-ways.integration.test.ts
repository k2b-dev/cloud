import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import "../../../../../scripts/fixtures/authorization-preload";
import { createAppQueryRoutes } from "../../_internal/app-queries";
import { compileCapabilities, invokeCompiledCapability } from "../../_internal/capabilities";
import { dispatchCapability } from "../../api/capabilities";
import { defineCapabilities, type ResourcePrincipal } from "../../contracts/capabilities";
import type { PermissionLevel } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../services/identity/constants";
import { resolveInvocationAuthority } from "../../services/identity/invocation-actor";
import { authorityFromParentInvocation, invocationAuthorityFromRequest } from "../../services/identity/invocation-authority";
import { invocationAuthorityFromMandate } from "../../services/identity/invocation-mandate";
import { type InvocationAuthority, signInvocationToken } from "../../services/identity/invocation-token";
import { nestedInvocationLeases } from "../../services/identity/nested-invocation";
import { resolveResourceReaders } from "../../services/identity/resource-readers";
import { EMERGENCY_ADMIN_UID } from "../../services/providers/local/constants";
import { createApiToken } from "../../services/service-account-credentials";
import { serviceAccounts } from "../../services/service-accounts";
import { createTestSession } from "../../services/session/session.test-fixture";
import { loadCurrentUser } from "../../services/session/user";
import { type AuthContext, auth, type RequestAuthority } from "../middleware/auth";
import { createAccess, getEffectivePermissions } from "./access";
import { createPermissionContext, grantRule } from "./permission-context";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("access_ways");
  afterAll(() => database.drop());
}

/** The app that is asked. Its notes are places of events with the ordinary reader; its boards answer the check themselves. */
const APP = "ways-notes";
const entries = new Map<string, string[]>();
const accessIds = (id: string) => entries.get(id) ?? [];
const noteRule = grantRule({
  name: "ways-notes.note",
  accessIds,
  // The account of an object of this app stays at its object.
  binding: ({ actor }, id) =>
    actor.kind === "service_account" && (actor.serviceAccount.appId !== APP || actor.serviceAccount.resourceId === id),
});
const levelOf = (authority: RequestAuthority, id: string) => createPermissionContext(authority, { app: APP }).level(noteRule, id);

const read = {
  title: "Read",
  description: "Read with ordinary access.",
  openWorld: false,
  input: z.strictObject({ id: z.string().describe("ID.") }),
  data: z.strictObject({ level: z.string() }),
};
const compiled = compileCapabilities(
  APP,
  defineCapabilities({
    protocolVersion: 3,
    types: {
      note: { title: "Note", description: "A place of events.", reader: "note.read" },
      board: {
        title: "Board",
        description: "Answers the check itself.",
        reader: "note.read",
        access: {
          readable: async ({ id, principals }) => {
            const readers = await resolveResourceReaders(principals);
            const levels = await getEffectivePermissions({ accessIds: accessIds(id), subjects: readers.map(({ subject }) => subject) });
            return readers
              .filter(({ binding }, index) => levels[index] !== "none" && (binding?.appId !== APP || binding.resourceId === id))
              .map(({ principal }) => principal);
          },
        },
      },
    },
    events: {
      changed: { title: "Changed", description: "Changed.", version: 1, subject: "note", place: "note", schema: z.strictObject({}) },
    },
    queries: {
      "note.read": {
        ...read,
        run: async ({ id }, { authority }) => {
          const level = authority ? await levelOf(authority, id) : "none";
          return level === "none"
            ? { ok: false as const, error: { code: "NOT_FOUND" as const, message: "Not found", status: 404 as const } }
            : { ok: true as const, data: { data: { level } } };
        },
      },
    },
  }),
);

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
let count = 0;
const addUser = async (uid = `ways-person-${++count}`) =>
  idOf(await sql`INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${uid}, 'local', 'user', 'Example') RETURNING id`);
const share = async (id: string, target: { userId?: string; serviceAccountId?: string }, permission: PermissionLevel) => {
  const access = idOf(
    await sql`INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${target.userId ?? null}::uuid, ${target.serviceAccountId ?? null}::uuid, ${permission}) RETURNING id`,
  );
  entries.set(id, [...accessIds(id), access]);
  return access;
};
const tokenOf = async (serviceAccountId: string, scopes: string[] | null) => {
  const key = await createApiToken({ serviceAccountId, name: "Key", scopes });
  if (!key.ok) throw new Error(key.error.message);
  return key.data.token;
};

/** What an app sees that is asked directly with this token. */
const signIn = async (token: string): Promise<RequestAuthority | null> => {
  let seen: RequestAuthority | null = null;
  const app = new Hono<AuthContext>().get("/note", auth.requireRole("*"), (c) => {
    if (c.get("actor")) seen = auth.getAuthority(c);
    return c.body(null, 204);
  });
  await app.request("/note", { headers: { authorization: `Bearer ${token}` } });
  return seen;
};
const signed = (
  targetAppId: string,
  callingAppId: string,
  authority: InvocationAuthority,
  parent?: Parameters<typeof signInvocationToken>[0]["parent"],
) => signInvocationToken({ targetAppId, callingAppId, operation: "capability.query:note.read", schemaHash: null, authority, parent });
/** One app calls a second one, and the second one calls the notes: what the notes see then. */
const throughTwoApps = async (authority: InvocationAuthority): Promise<RequestAuthority | null> => {
  const first = await signed("ways-second", "ways-first", authority);
  await nestedInvocationLeases.create(first.claims, { appId: "ways-second", deadline: first.claims.exp * 1_000, origin: "http" });
  const second = await signed(APP, "ways-second", authorityFromParentInvocation(first.claims), first.claims);
  return resolveInvocationAuthority(second.claims);
};

const CALLER = "ways-caller";
let caller: { credentialId: string; serviceAccountId: string };
/** The check for an event as Core asks it. */
const mayRead = async (type: "note" | "board", id: string, principal: ResourcePrincipal): Promise<boolean> => {
  const routes = new Hono().route("/app-queries", createAppQueryRoutes(compiled));
  const answer = await dispatchCapability({
    request: new Request("http://core.test/invoke"),
    workload: { appId: CALLER, ...caller, scope: "identity:invoke" },
    kind: "queries",
    appId: APP,
    capabilityId: `${type}.readable`,
    input: { id, principals: [principal] },
    origin: "app",
    dependencies: {
      getApp: async (appId) => ({
        id: appId,
        name: appId,
        description: "",
        icon: "",
        routes: [],
        baseUrl: "http://caller.test",
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
        platformPermissions: ["resources:readers"],
      }),
      getCapability: async () => ({
        appId: APP,
        appName: "Notes",
        appDescription: "Fixture",
        appIcon: "ti ti-note",
        endpoint: "http://provider.test",
        manifest: compiled.manifest,
      }),
      fetch: async (input, init) => routes.fetch(new Request(input, init)),
    },
  });
  const body = z.object({ data: z.object({ readable: z.array(z.unknown()) }) }).parse(await answer.json());
  return body.data.readable.length === 1;
};
/** What the app itself answers to the same check. */
const appSays = async (type: "note" | "board", id: string, principal: ResourcePrincipal): Promise<boolean> => {
  const operation = compiled.queries.get(`${type}.readable`);
  if (!operation) throw new Error("The check is missing");
  const answer = await invokeCompiledCapability({
    compiled,
    kind: "query",
    localId: `${type}.readable`,
    expectedSchemaHash: operation.manifest.schemaHash,
    input: { id, principals: [principal] },
    context: {
      actor: { kind: "app", appId: CALLER },
      accessSubject: { type: "none" },
      user: null,
      locale: "en",
      requestId: "ways",
      origin: "app",
      signal: new AbortController().signal,
    },
  });
  if (!answer.ok) throw new Error(answer.error.code);
  return z.object({ readable: z.array(z.unknown()) }).parse(answer.data.data).readable.length === 1;
};

type Who = {
  principal: ResourcePrincipal;
  /** Whose entry at a note gives the access. */
  target: { userId?: string; serviceAccountId?: string };
  direct: () => Promise<RequestAuthority | null>;
  passedOn: () => Promise<InvocationAuthority | null>;
  /** The person whose rights or whose account it is. */
  person?: string;
};
const byToken = (token: string) => {
  const direct = () => signIn(token);
  return {
    direct,
    passedOn: async () => {
      const authority = await direct();
      return authority && invocationAuthorityFromRequest(authority);
    },
  };
};
const account = (id: string): ResourcePrincipal => ({ type: "service_account", serviceAccountId: id });
const addAccount = async (columns: string, values: string) =>
  idOf(await sql.unsafe<{ id: string }[]>(`INSERT INTO auth.service_accounts (${columns}) VALUES (${values}) RETURNING id`));

const ofPerson = async (sort: "person" | "owner" | "own", scopes: string[] | null): Promise<Who> => {
  const person = await addUser();
  if (sort === "person") {
    const principal: ResourcePrincipal = { type: "user", userId: person };
    if (!scopes) return { principal, target: { userId: person }, person, ...byToken(await createTestSession(person)) };
    const program = async (): Promise<RequestAuthority | null> => {
      const user = await loadCurrentUser({ userId: person });
      return (
        user && {
          actor: { kind: "user", user, oauthScopes: scopes },
          accessSubject: { type: "user", userId: person },
          credentialKind: "oauth",
          scopes,
        }
      );
    };
    return {
      principal,
      target: { userId: person },
      person,
      direct: program,
      passedOn: async () => {
        const authority = await program();
        return authority && invocationAuthorityFromRequest(authority);
      },
    };
  }
  if (sort === "owner") {
    const id = await addAccount("name, kind, delegated_user_id", `'Personal ${++count}', 'user_delegated', '${person}'`);
    return { principal: account(id), target: { userId: person }, person, ...byToken(await tokenOf(id, scopes)) };
  }
  const own = await serviceAccounts.createOwnOfPerson({ name: `Program ${++count}`, userId: person, createdBy: person });
  if (!own.ok) throw new Error(own.error.message);
  return {
    principal: account(own.data.id),
    target: { serviceAccountId: own.data.id },
    person,
    ...byToken(await tokenOf(own.data.id, scopes)),
  };
};
const byKey = async (id: string, scopes: string[] | null): Promise<Who> => ({
  principal: account(id),
  target: { serviceAccountId: id },
  ...byToken(await tokenOf(id, scopes)),
});
/** Code signs in nowhere: every call of it, also the first one, comes under its mandate. */
const ofCode = async (): Promise<Who> => {
  const { id } = await insertCodeAccount(`demo.item:${crypto.randomUUID()}`);
  const version = crypto.randomUUID();
  const mandate = idOf(
    await sql`INSERT INTO auth.mandates (subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, confirmed_at)
      VALUES ('service_account', ${id}::uuid, 'core', 'code.version', ${version}, '{"version":1}'::jsonb, now()) RETURNING id`,
  );
  const authority: InvocationAuthority = {
    ...invocationAuthorityFromMandate({
      subject: { type: "service_account", id },
      personId: null,
      mandateId: mandate,
      mandateRevision: 1,
      workloadType: "code.version",
      workloadId: version,
    }),
    workload_run: crypto.randomUUID(),
  };
  return {
    principal: account(id),
    target: { serviceAccountId: id },
    direct: async () => resolveInvocationAuthority((await signed(APP, "core", authority)).claims),
    passedOn: async () => authority,
  };
};

/** What is shared with it counts on no way, only what is public. */
const SIGN_IN = "the account with which an app signs in";
const SORTS: Record<string, { add: (scopes: string[] | null) => Promise<Who>; limited: boolean }> = {
  "a person": { add: (scopes) => ofPerson("person", scopes), limited: true },
  "an account with the rights of its person": { add: (scopes) => ofPerson("owner", scopes), limited: true },
  // Its keys have no scopes.
  "an account of a person with rights of its own": { add: (scopes) => ofPerson("own", scopes), limited: false },
  "the account of an object": {
    add: async (scopes) =>
      byKey(
        await addAccount(
          "name, kind, app_id, resource_type, resource_id",
          `'Object ${++count}', 'resource_bound', 'ways-files', 'file', '${count}'`,
        ),
        scopes,
      ),
    limited: true,
  },
  "the account of the organization": {
    add: async (scopes) => byKey(await addAccount("name, kind", `'Organization ${++count}', 'standalone'`), scopes),
    limited: true,
  },
  Code: { add: ofCode, limited: false },
  [SIGN_IN]: {
    add: async (scopes) => {
      const app = `ways-app-${++count}`;
      const id = await addAccount(
        "name, kind, app_id, resource_type, resource_id",
        `'${app}', 'resource_bound', '${app}', 'cloud.app', '${app}'`,
      );
      return byKey(id, scopes ?? ["read", "write"]);
    },
    limited: false,
  },
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("one account gets the same access on every way", () => {
  beforeAll(async () => {
    const id = await addAccount(
      "name, kind, app_id, resource_type, resource_id",
      `'App', 'resource_bound', '${CALLER}', 'cloud.app', '${CALLER}'`,
    );
    const credential = idOf(
      await sql`INSERT INTO auth.service_account_credentials (service_account_id, name, kind, token_prefix, secret_hash, scopes)
        VALUES (${id}::uuid, 'Runtime', 'api_token', ${testShortId(8)}, ${"0".repeat(64)}, ARRAY['identity:invoke']) RETURNING id`,
    );
    caller = { credentialId: credential, serviceAccountId: id };
  });

  /** All ways at once. The check for an event says only whether somebody may read. */
  const ways = async (who: Who, id: string, before?: InvocationAuthority | null) => {
    const direct = await who.direct();
    const passedOn = before ?? (await who.passedOn());
    const relayed = passedOn && (await throughTwoApps(passedOn));
    return {
      direct: direct ? await levelOf(direct, id) : "none",
      throughTwoApps: relayed ? await levelOf(relayed, id) : "none",
      event: await mayRead("note", id, who.principal),
      eventOfHook: await mayRead("board", id, who.principal),
      appNote: await appSays("note", id, who.principal),
      appBoard: await appSays("board", id, who.principal),
    };
  };
  const expected = (level: PermissionLevel) => ({
    direct: level,
    throughTwoApps: level,
    event: level !== "none",
    eventOfHook: level !== "none",
    appNote: level !== "none",
    appBoard: level !== "none",
  });

  describe.each(Object.entries(SORTS))("%s", (name, { add, limited }) => {
    const own = name === "an account of a person with rights of its own";
    const addNote = async (who: Who, level: PermissionLevel) => {
      const id = crypto.randomUUID();
      if (!own) {
        await share(id, who.target, level);
        return { id, basis: null };
      }
      const { person } = who;
      const basis = await share(id, { userId: person }, "admin");
      const { serviceAccountId } = who.target;
      if (!person || !serviceAccountId || (level !== "read" && level !== "write")) throw new Error("fixture");
      const added = await createAccess({
        principal: { type: "service_account", serviceAccountId },
        permission: level,
        resourceAccess: { own: accessIds(id), inherited: null },
        requestedBy: { type: "user", userId: person },
      });
      if (!added.ok) throw new Error(added.error.message);
      entries.set(id, [...accessIds(id), added.data.id]);
      return { id, basis };
    };

    test("with access, without access, and with what is public", async () => {
      const who = await add(null);
      const { id } = await addNote(who, "write");
      expect(await ways(who, id)).toEqual(expected(name === SIGN_IN ? "none" : "write"));
      const foreign = crypto.randomUUID();
      await share(foreign, { userId: await addUser() }, "admin");
      expect(await ways(who, foreign)).toEqual(expected("none"));
      const open = crypto.randomUUID();
      await share(open, {}, "read");
      expect(await ways(who, open)).toEqual(expected("read"));
    });

    if (own)
      test("with access at rest", async () => {
        const who = await add(null);
        const { id, basis } = await addNote(who, "write");
        const before = await who.passedOn();
        await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${basis}::uuid`;
        expect(await ways(who, id, before)).toEqual(expected("none"));
        await sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${basis}::uuid`;
        expect(await ways(who, id, before)).toEqual(expected("write"));
        await sql`DELETE FROM auth.access WHERE id = ${basis}::uuid`;
        expect(await ways(who, id, before)).toEqual(expected("none"));
      });

    if (limited)
      test("a sign-in gets no more on any way than it allows, and one that may not read gets nothing", async () => {
        for (const [scopes, level] of [
          [["read"], "read"],
          [["read", "write"], "write"],
        ] as const) {
          const who = await add([...scopes]);
          const { id } = await addNote(who, "admin");
          expect(await ways(who, id)).toEqual(expected(level));
        }
        // The check for an event is about the account, because nobody signs in there.
        const other = await add(["ways-other:read"]);
        const { id: second } = await addNote(other, "admin");
        expect(await ways(other, second)).toEqual({ ...expected("read"), direct: "none", throughTwoApps: "none" });
      });

    test("nobody gets anything while the person or the account may not sign in", async () => {
      const who = await add(null);
      const { id } = await addNote(who, "write");
      const open = crypto.randomUUID();
      await share(open, {}, "read");
      const before = await who.passedOn();
      if (who.person) await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${who.person}::uuid`;
      else if (who.principal.type === "service_account")
        await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${who.principal.serviceAccountId}::uuid`;
      for (const note of [id, open]) expect(await ways(who, note, before)).toEqual(expected("none"));
    });
  });

  test("the account of an object stays at its object, also where the app keeps it for something", async () => {
    const [mine, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const id = await addAccount(
      "name, kind, app_id, resource_type, resource_id",
      `'Note key', 'resource_bound', '${APP}', 'note', '${mine}'`,
    );
    const who = await byKey(id, null);
    for (const note of [mine, other]) await share(note, { serviceAccountId: id }, "write");
    expect(await ways(who, mine)).toEqual(expected("write"));
    expect(await ways(who, other)).toEqual(expected("none"));
  });

  test("the accounts of the emergency administrator get nothing on any way", async () => {
    const person = await addUser(EMERGENCY_ADMIN_UID);
    const note = crypto.randomUUID();
    await share(note, { userId: person }, "admin");
    const id = await addAccount("name, kind, delegated_user_id", `'Emergency', 'user_delegated', '${person}'`);
    const own = await addAccount("name, owned_by_user_id, account_access", `'Emergency program', '${person}', 'own'`);
    const open = crypto.randomUUID();
    await share(open, {}, "read");
    for (const [principal, at] of [
      [account(id), note],
      [account(own), open],
    ] as const) {
      expect(await mayRead("note", at, principal)).toBe(false);
      expect(await mayRead("board", at, principal)).toBe(false);
      expect(await appSays("note", at, principal)).toBe(false);
      expect(await appSays("board", at, principal)).toBe(false);
    }
  });
});
