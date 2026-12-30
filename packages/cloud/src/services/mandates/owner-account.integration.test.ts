// A mandate for an account that acts with all rights of its person: real calls to an application, and everything that ends it.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { probeAuthority } from "../../_internal/app-access-resources";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../_internal/process-identity";
import * as registry from "../../_internal/registry";
import { prepareAgents } from "../../ai/agents/agents.test-fixture";
import { type CapabilityDispatchParams, dispatchCapability } from "../../api/capabilities";
import { createIdentityChildInvocationRoutes } from "../../api/identity-child-invocation";
import { createMeMandateRoutes } from "../../api/me";
import { compileCapabilityManifest } from "../../capabilities/testing";
import { appAccess } from "../../contracts/app-access";
import { sql } from "../../runtime/clients";
import { withRequestSql } from "../../runtime/request-sql";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  createAccess,
  getEffectivePermission,
  type RequestAuthority,
  requireInvocation,
  resolveHistoryActors,
  type SignInLimit,
} from "../../server";
import { historyActorLabel } from "../../shared";
import { authorizeResourceEvent, subscribeResourceEvent } from "../app-events/resources";
import { audit } from "../audit";
import { personServiceAccounts } from "../person-service-accounts";
import { EMERGENCY_ADMIN_UID } from "../providers/local/constants";
import { serviceAccounts } from "../service-accounts";
import { createTestBrowserSignIn } from "../session/session.test-fixture";
import { loadCurrentUser } from "../session/user";
import * as settings from "../settings";
import { type Mandate, mandates } from ".";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("owner_mandates");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

/** Owns the work, passes a call on, and has the objects. */
const [WORK, MIDDLE, BOXES] = ["workshop", "passingon", "boxes"] as const;
const READ = "capability.query:box.read";
const PASS = "capability.query:pass";

suiteFor(
  "database",
  "valkey",
  "nats",
)("a mandate for an account that acts with all rights of its person", () => {
  const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  let count = 0;
  const addPerson = async (name: string, uid = `owner-mandate-${++count}`) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${uid}, 'local', 'user', ${name}) RETURNING id`;
    return row!.id;
  };
  const accountOf = async (person: string, name = "Night work") =>
    valueOf(await serviceAccounts.createUserDelegated({ name, delegatedUserId: person })).id;

  // The application with the objects. A box has a list of grants, and who acts comes only from the call.
  const grants = new Map<string, string[]>();
  const addBox = async (...principals: Parameters<typeof createAccess>[0]["principal"][]) => {
    const box = `box-${++count}`;
    const ids = await Promise.all(principals.map(async (principal) => valueOf(await createAccess({ principal, permission: "write" })).id));
    grants.set(box, ids);
    return box;
  };
  const opened: { box: string; authority: RequestAuthority }[] = [];
  const manifests = {
    [BOXES]: compileCapabilityManifest(BOXES, {
      protocolVersion: 2,
      types: { box: { title: "Box", description: "A box.", reader: "box.read" } },
      queries: {
        "box.read": {
          title: "Read a box",
          description: "Reads one box.",
          openWorld: false,
          input: z.strictObject({ id: z.string().describe("The box to read") }),
          data: z.object({}),
          run: async () => ({ ok: true, data: { data: {} } }),
        },
      },
    }),
    [MIDDLE]: compileCapabilityManifest(MIDDLE, {
      protocolVersion: 2,
      types: {},
      queries: {
        pass: {
          title: "Pass on",
          description: "Asks the other application for a box.",
          openWorld: false,
          input: z.strictObject({ id: z.string().describe("The box to read") }),
          data: z.object({}),
          run: async () => ({ ok: true, data: { data: {} } }),
        },
      },
    }),
  };
  const provider = async (appId: string) =>
    appId !== BOXES && appId !== MIDDLE
      ? null
      : {
          appId,
          appName: appId,
          appIcon: "ti ti-box",
          appDescription: "Fixture",
          endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
          manifest: manifests[appId],
        };
  const invoked = (appId: typeof BOXES | typeof MIDDLE, operation: string) =>
    requireInvocation(() => ({ targetAppId: appId, operation, schemaHash: manifests[appId].queries[0]!.schemaHash }));
  const input = async (request: Request) => z.object({ input: z.object({ id: z.string() }) }).parse(await request.json()).input;
  const boxes = new Hono<AuthContext>().post(
    "/api/_internal/capabilities/v1/queries/box.read",
    auth.readOnly,
    invoked(BOXES, READ),
    async (c) => {
      const { id } = await input(c.req.raw);
      const authority = auth.getAuthority(c);
      const level = await getEffectivePermission({ accessIds: grants.get(id) ?? [], subject: authority.accessSubject });
      if (level === "none") return c.json({ code: "NOT_FOUND", message: "Box not found" }, 404);
      opened.push({ box: id, authority });
      const { actor } = authority;
      const person = actor.kind === "user" ? actor.user : actor.delegatedUser;
      await audit.record({ action: "test.box.read", outcome: "allowed", actor: { userId: person?.id }, target: { type: "box", id } });
      return c.json({ data: {} });
    },
  );
  const middle = new Hono<AuthContext>().post(
    "/api/_internal/capabilities/v1/queries/pass",
    auth.readOnly,
    invoked(MIDDLE, PASS),
    async (c) => {
      await core.request("/invoke-child", {
        method: "POST",
        headers: { authorization: c.req.header("authorization") ?? "", "content-type": "application/json" },
        body: JSON.stringify({ targetApp: BOXES, capabilityId: "box.read", input: await input(c.req.raw) }),
      });
      return c.json({ data: {} });
    },
  );
  /** Runs after Core has issued the call for the application with the boxes, and before it arrives there. */
  let onTheWay: (() => Promise<unknown>) | undefined;
  /** What Core issued for this application, also if it is refused there. */
  let issued = 0;
  const deliver = async (request: Request): Promise<Response> => {
    if (new URL(request.url).hostname === `${MIDDLE}.test`) return middle.fetch(request);
    issued++;
    await onTheWay?.();
    return withRequestSql(request, async () => boxes.fetch(request));
  };
  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: provider,
    fetch: (url, init) => deliver(new Request(url, init)),
  };
  const core = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });
  const dispatch = (mandate: Mandate, appId: string, capabilityId: string, box: string, signInLimit?: SignInLimit) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "app",
      appId,
      capabilityId,
      input: { id: box },
      mandate: { mandateId: mandate.id, mandateRevision: mandate.revision, ownerAppId: mandate.ownerAppId, signInLimit },
      dependencies,
    });
  const ways: Record<string, (mandate: Mandate, box: string) => Promise<unknown>> = {
    directly: (mandate, box) => dispatch(mandate, BOXES, "box.read", box),
    "through another application": (mandate, box) => dispatch(mandate, MIDDLE, "pass", box),
    "for an event at the object": async (mandate, box) => {
      const place = { type: `${BOXES}.box`, id: box };
      const binding = {
        consumer: "fixture",
        key: crypto.randomUUID(),
        revision: "v1",
        mandateId: mandate.id,
        mandateRevision: mandate.revision,
        mandateOwnerAppId: mandate.ownerAppId,
        place,
      };
      const envelope = {
        id: crypto.randomUUID(),
        type: `${BOXES}.changed`,
        source: BOXES,
        version: 1,
        time: new Date().toISOString(),
        subject: place,
        place,
        data: {},
      };
      // The event has arrived, and the application is about to handle it. Cloud asks for the object only during that time.
      const subscription = await sql.begin((tx) => subscribeResourceEvent(tx, { appId: WORK, type: envelope.type, version: 1, binding }));
      await sql`INSERT INTO events.app_events (id, type, version, source, subject_key, envelope, state)
        VALUES (${envelope.id}::uuid, ${envelope.type}, 1, ${BOXES}, ${box}, ${JSON.stringify(envelope)}::text::jsonb, 'accepted')`;
      await sql`INSERT INTO events.app_deliveries (id, subscription_id, event_id, subject_key, claimed_until)
        VALUES (gen_random_uuid(), ${subscription}, ${envelope.id}::uuid, ${box}, now() + interval '1 minute')`;
      const real = globalThis.fetch;
      const lookup = spyOn(registry, "getCapability").mockImplementation(provider);
      const send = spyOn(globalThis, "fetch").mockImplementation((async (url: string | URL | Request, init?: RequestInit) =>
        String(url).startsWith(`http://${BOXES}.test`) ? deliver(new Request(url, init)) : real(url, init)) as typeof fetch);
      try {
        await authorizeResourceEvent(WORK, binding, envelope).catch((error) => {
          // The application refuses a call that is no longer valid. Cloud then tries the event again later.
          if (!String(error).includes("UNAUTHORIZED")) throw error;
        });
      } finally {
        send.mockRestore();
        lookup.mockRestore();
      }
    },
  };
  /** Tries every way, and says for which of them the application opened the box. */
  const opens = async (mandate: Mandate, box: string) => {
    const result: Record<string, boolean> = {};
    for (const [way, call] of Object.entries(ways)) {
      const before = opened.length;
      await call(mandate, box);
      result[way] = opened.length > before;
    }
    return result;
  };
  const every = (value: boolean) => Object.fromEntries(Object.keys(ways).map((way) => [way, value]));

  // Cloud stores the operations in this order.
  const policy = (operations = [READ, PASS]) => ({ version: 1 as const, apps: [MIDDLE, BOXES], operations, actions: "deny" as const });
  const order = (account: string, operations?: string[]) => ({
    subject: { type: "service_account" as const, id: account },
    ownerAppId: WORK,
    workloadType: "workshop.job",
    workloadId: `job-${++count}`,
    policy: policy(operations),
  });
  const as = (userId: string) => ({ kind: "interactive" as const, userId });
  const asAdmin = (userId: string) => ({ kind: "admin" as const, userId });
  const asApp = (ownerAppId: string) => ({ kind: "workload" as const, ownerAppId });
  const create = async (person: string, account: string, operations?: string[]) =>
    valueOf(await mandates.create({ ...order(account, operations), authority: as(person) }));
  const current = async (mandate: Mandate) => {
    const found = await mandates.get(mandate.id);
    if (!found) throw new Error("The mandate is gone");
    return found;
  };
  const change = <Authority>(mandate: Mandate, authority: Authority) => ({
    mandateId: mandate.id,
    expectedRevision: mandate.revision,
    authority,
  });
  const reasons = async (mandate: Mandate) =>
    (
      await sql<{ reason: string }[]>`SELECT reason FROM audit.events
        WHERE action = 'mandate.pause' AND target_id = ${mandate.id} AND metadata->>'automatic' = 'true' ORDER BY id`
    ).map(({ reason }) => reason);
  const setStatus = async (id: string, status: "active" | "disabled") => {
    valueOf(await serviceAccounts.setStatus({ id, status }));
  };

  let anna = "";
  let ben = "";
  let admin = "";
  beforeAll(async () => {
    for (const id of ["core", WORK, MIDDLE, BOXES])
      await registry.appRegistry().upsert({
        key: `apps/${id}`,
        value: {
          id,
          name: id,
          icon: "ti ti-box",
          description: "Fixture",
          baseUrl: `http://${id}.test`,
          routes: [`/api/${id}`],
          access: appAccess.signedIn(),
        },
      });
    anna = await addPerson("Anna Berger");
    ben = await addPerson("Ben Weber");
    admin = await addPerson("Ada Muster");
  });
  afterEach(() => {
    onTheWay = undefined;
  });

  test("what Anna may do works in every way, and the history names Anna and the account", async () => {
    const mandate = await create(anna, await accountOf(anna));
    expect(mandate.personId).toBe(anna);
    const box = await addBox({ type: "user", userId: anna });
    expect(await opens(mandate, box)).toEqual(every(true));
    const seen = opened.filter((entry) => entry.box === box);
    expect(seen).toHaveLength(3);
    for (const { authority } of seen) {
      expect(authority.scopes).toEqual([]);
      // The policy is the limit, so an application that asks for the level gets the highest one.
      expect(actorCredentialScopeCeiling(authority, BOXES)).toBe("admin");
      if (authority.actor.kind !== "service_account") throw new Error("Not the account acted");
      expect(authority.actor.scopes).toEqual([]);
      expect(probeAuthority(authority)).toMatchObject({ credential_kind: "mandate", scopes: [], delegated_user_id: anna });
    }
    const history = (await audit.list({ filter: { action: "test.box.read" }, pagination: { page: 1, perPage: 100 } })).items.filter(
      (entry) => entry.target?.id === box,
    );
    expect(history).toHaveLength(3);
    for (const { actor } of history) {
      const [named] = await resolveHistoryActors([{ account: actor.account, personId: actor.userId }], { locale: "en" });
      expect(historyActorLabel(named!, "en")).toBe("Anna Berger via Night work");
    }
  });

  test("what Anna may not do, or the policy does not name, is refused", async () => {
    const account = await accountOf(anna);
    const mandate = await create(anna, account);
    expect(await opens(mandate, await addBox({ type: "user", userId: ben }))).toEqual(every(false));
    // A grant to the account itself gives nothing: the account has the access of Anna and no other.
    expect(await opens(mandate, await addBox())).toEqual(every(false));

    const box = await addBox({ type: "user", userId: anna });
    const narrow = await create(anna, account, [PASS]);
    const before = issued;
    expect(await opens(narrow, box)).toMatchObject({ directly: false, "through another application": false });
    // Core issues nothing for the box. Only the check whether an event may be seen does not ask the policy, as for every mandate.
    expect(issued - before).toBe(1);
  });

  describe("who may", () => {
    test("create: only the person who owns the account", async () => {
      const account = await accountOf(anna);
      const refused = { ok: false, error: { status: 403, message: "Cannot create a mandate for this subject" } };
      for (const authority of [as(ben), asAdmin(admin), asAdmin(ben)])
        for (const kind of ["create", "createPending"] as const)
          expect(await mandates[kind]({ ...order(account), authority })).toMatchObject(refused);
      expect((await mandates.create({ ...order(account), authority: as(anna) })).ok).toBe(true);
      const pending = valueOf(await mandates.createPending({ ...order(account), authority: as(anna) }));
      expect((await mandates.confirm(change(pending, asApp(WORK)))).ok).toBe(true);
      // An administrator is a person too.
      const own = await accountOf(admin);
      for (const authority of [as(admin), asAdmin(admin)]) expect((await mandates.create({ ...order(own), authority })).ok).toBe(true);
    });

    test("widen and resume: only this person. Pause, narrow and revoke: also administrators and the app that owns the work", async () => {
      const account = await accountOf(anna);
      const who = {
        Anna: [as(anna), true, true],
        Ben: [as(ben), false, false],
        administrator: [asAdmin(admin), true, false],
        "app that owns the work": [asApp(WORK), true, false],
        "another app": [asApp(BOXES), false, false],
      } as const;
      for (const [name, [authority, takes, gives]] of Object.entries(who)) {
        let mandate = await create(anna, account, [PASS]);
        const statusOf = (result: { ok: boolean; error?: { status: number } }) => (result.ok ? 200 : result.error?.status);
        const wide = await mandates.updatePolicy({ ...change(mandate, authority), policy: policy() });
        expect(statusOf(wide), `${name} widens`).toBe(gives ? 200 : 403);
        expect((await current(mandate)).policy?.operations, name).toEqual(gives ? [READ, PASS] : [PASS]);
        mandate = await current(mandate);
        const narrow = await mandates.updatePolicy({ ...change(mandate, authority), policy: { ...policy([PASS]), apps: [MIDDLE] } });
        expect(statusOf(narrow), `${name} narrows`).toBe(takes ? 200 : 403);
        mandate = await current(mandate);
        expect(statusOf(await mandates.pause(change(mandate, authority))), `${name} pauses`).toBe(takes ? 200 : 403);
        if (!takes) valueOf(await mandates.pause(change(mandate, as(anna))));
        mandate = await current(mandate);
        // The types already say that an application resumes nothing.
        if (authority.kind !== "workload")
          expect(statusOf(await mandates.resume(change(mandate, authority))), `${name} resumes`).toBe(gives ? 200 : 403);
        expect((await current(mandate)).state, name).toBe(gives ? "active" : "paused");
        mandate = await current(mandate);
        expect(statusOf(await mandates.revoke({ ...change(mandate, authority), reason: "Not needed" })), `${name} revokes`).toBe(
          takes ? 200 : 403,
        );
      }
    });

    test("an administrator does everything with the mandate of an account of their own", async () => {
      let mandate = await create(admin, await accountOf(admin), [PASS]);
      mandate = valueOf(await mandates.updatePolicy({ ...change(mandate, asAdmin(admin)), policy: policy() }));
      mandate = valueOf(await mandates.pause(change(mandate, asAdmin(admin))));
      mandate = valueOf(await mandates.resume(change(mandate, asAdmin(admin))));
      expect((await mandates.revoke({ ...change(mandate, asAdmin(admin)), reason: "Not needed" })).ok).toBe(true);
    });

    test("only Core creates, widens and resumes; an application still pauses", async () => {
      const account = await accountOf(anna);
      const active = await create(anna, account, [PASS]);
      const paused = valueOf(await mandates.pause(change(await create(anna, account), as(anna))));
      clearProcessApplicationId();
      bindProcessApplicationId(WORK);
      try {
        const refused = "only in Core";
        for (const kind of ["create", "createPending"] as const)
          await expect(mandates[kind]({ ...order(account), authority: as(anna) })).rejects.toThrow(refused);
        await expect(mandates.updatePolicy({ ...change(active, as(anna)), policy: policy() })).rejects.toThrow(refused);
        await expect(mandates.resume(change(paused, as(anna)))).rejects.toThrow(refused);
        expect((await current(active)).revision).toBe(active.revision);
        expect((await current(paused)).state).toBe("paused");
        // A mandate for the person directly is created in applications as before.
        expect((await mandates.create({ ...order(account), subject: { type: "user", id: anna }, authority: as(anna) })).ok).toBe(true);
        expect((await mandates.pause(change(active, asApp(WORK)))).ok).toBe(true);
      } finally {
        clearProcessApplicationId();
        bindProcessApplicationId("core");
      }
    });

    test("Anna sees the mandates of her accounts, Ben does not", async () => {
      const mandate = await create(anna, await accountOf(anna));
      const listed = async (person: string) => {
        const user = await loadCurrentUser({ userId: person });
        if (!user) throw new Error("The person is missing");
        const routes = createMeMandateRoutes(mandates, async (c, next) => {
          c.set("user", user);
          await next();
        });
        const page = z.object({ items: z.array(z.object({ id: z.string() })) }).parse(await (await routes.request("/mandates")).json());
        return page.items.map(({ id }) => id);
      };
      expect(await listed(anna)).toContain(mandate.id);
      expect(await listed(ben)).not.toContain(mandate.id);
    });
  });

  /** Each of these ends what the mandate may do, and `undo` takes the cause away again. */
  const ends = {
    "Anna is locked": {
      stop: (person: string) => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`,
      undo: (person: string) => sql`UPDATE auth.users SET status = 'active' WHERE id = ${person}::uuid`,
      reason: "The person was locked",
    },
    "the account of Anna expires": {
      stop: (person: string) => sql`UPDATE auth.users SET account_expires = now() - interval '1 minute' WHERE id = ${person}::uuid`,
      undo: (person: string) => sql`UPDATE auth.users SET account_expires = now() + interval '1 year' WHERE id = ${person}::uuid`,
      reason: "The account of the person has expired",
    },
    "the service account is disabled": {
      stop: (_person: string, account: string) => setStatus(account, "disabled"),
      undo: (_person: string, account: string) => setStatus(account, "active"),
      reason: "The service account was disabled",
    },
  };
  describe.each(Object.entries(ends))("%s", (_name, { stop, undo, reason }) => {
    test("no call works any more, and none works again until Anna resumes the mandate", async () => {
      const person = await addPerson("Anna Berger");
      const account = await accountOf(person);
      const box = await addBox({ type: "user", userId: person });
      const mandate = await create(person, account);
      const other = await create(ben, await accountOf(ben));
      expect(await opens(mandate, box)).toEqual(every(true));

      await stop(person, account);
      const before = issued;
      expect(await opens(mandate, box)).toEqual(every(false));
      expect(issued).toBe(before);
      const paused = await current(mandate);
      expect(paused).toMatchObject({ state: "paused", revision: mandate.revision + 1 });
      expect(await reasons(mandate)).toEqual([reason]);
      for (const authority of [as(person), asAdmin(person), asAdmin(admin)])
        expect((await mandates.resume(change(paused, authority))).ok).toBe(false);
      expect((await mandates.create({ ...order(account), authority: as(person) })).ok).toBe(false);

      await undo(person, account);
      expect(await opens(mandate, box)).toEqual(every(false));
      expect(await opens(paused, box)).toEqual(every(false));
      expect(issued).toBe(before);
      expect((await mandates.resume(change(paused, asAdmin(admin)))).ok).toBe(false);
      const resumed = valueOf(await mandates.resume(change(await current(mandate), as(person))));
      expect(await opens(resumed, box)).toEqual(every(true));
      // A worker that still has the old revision stays refused.
      expect(await opens(mandate, box)).toEqual(every(false));
      expect((await current(other)).state).toBe("active");
    });

    test.each(Object.entries(ways))("a call %s that Core has issued is refused, also if the cause is gone again", async (_way, call) => {
      const person = await addPerson("Anna Berger");
      const account = await accountOf(person);
      const box = await addBox({ type: "user", userId: person });
      for (const quickly of [false, true]) {
        const mandate = await create(person, account);
        const before = { opened: opened.length, issued };
        onTheWay = async () => {
          await stop(person, account);
          if (quickly) await undo(person, account);
        };
        await call(mandate, box);
        expect({ opened: opened.length, issued }).toEqual({ opened: before.opened, issued: before.issued + 1 });
        onTheWay = undefined;
        if (!quickly) await undo(person, account);
      }
    });
  });

  test("the account of Anna runs out by itself: more time does not start the mandate again", async () => {
    const person = await addPerson("Anna Berger");
    const mandate = await create(person, await accountOf(person));
    const box = await addBox({ type: "user", userId: person });
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${person}::uuid`;
    expect(await opens(mandate, box)).toEqual(every(true));
    expect((await current(mandate)).revision).toBe(mandate.revision);
    // What time does: the date lies in the past, and no change of the row says so.
    await sql.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE auth.users SET account_expires = now() - interval '1 second' WHERE id = ${person}::uuid`;
    });
    expect(await opens(mandate, box)).toEqual(every(false));
    expect((await current(mandate)).state).toBe("active");
    await sql`UPDATE auth.users SET account_expires = now() + interval '1 day' WHERE id = ${person}::uuid`;
    expect(await opens(mandate, box)).toEqual(every(false));
    expect(await reasons(mandate)).toEqual(["The account of the person had expired"]);
    const resumed = valueOf(await mandates.resume(change(await current(mandate), as(person))));
    expect(await opens(resumed, box)).toEqual(every(true));
  });

  test("the service account or Anna is deleted: the mandate is gone, also for a call that is on its way", async () => {
    const removals = {
      account: (_person: string, account: string) => sql`DELETE FROM auth.service_accounts WHERE id = ${account}::uuid`,
      person: (person: string) => sql`DELETE FROM auth.users WHERE id = ${person}::uuid`,
    };
    for (const remove of Object.values(removals))
      for (const [way, call] of Object.entries(ways)) {
        const person = await addPerson("Anna Berger");
        const account = await accountOf(person);
        const box = await addBox({ type: "user", userId: person }, { type: "user", userId: ben });
        const mandate = await create(person, account);
        const before = { opened: opened.length, issued };
        onTheWay = async () => {
          await remove(person, account);
        };
        await call(mandate, box);
        expect({ opened: opened.length, issued }, way).toEqual({ opened: before.opened, issued: before.issued + 1 });
        onTheWay = undefined;
        expect(await mandates.get(mandate.id)).toBeNull();
        expect(await opens(mandate, box), way).toEqual(every(false));
        expect((await mandates.resume(change(mandate, as(person)))).ok).toBe(false);
      }
  });

  test("Anna replaces and removes the key of the account: the mandate goes on. She deletes the account: it is gone at once", async () => {
    const id = await addPerson("Anna Berger");
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("Anna cannot sign in");
    const caller = { user, browserSignIn: await createTestBrowserSignIn(id) };
    const made = valueOf(await personServiceAccounts.create(caller, { access: "owner", name: "Night work", key: { expiresAt: null } }));
    const mandate = await create(id, made.account.id);
    const box = await addBox({ type: "user", userId: id });
    const replaced = valueOf(await personServiceAccounts.addKey(caller, made.account.id, { replaces: made.account.key!.id }));
    expect(await opens(mandate, box)).toEqual(every(true));
    valueOf(await personServiceAccounts.removeKey(caller, made.account.id, replaced.key.id));
    expect(await opens(mandate, box)).toEqual(every(true));
    expect(await current(mandate)).toMatchObject({ state: "active", revision: mandate.revision });

    // The call is on its way when she deletes the account.
    const before = { opened: opened.length, issued };
    onTheWay = async () => {
      valueOf(await personServiceAccounts.remove(caller, made.account.id));
    };
    await ways.directly!(mandate, box);
    onTheWay = undefined;
    expect({ opened: opened.length, issued }).toEqual({ opened: before.opened, issued: before.issued + 1 });
    expect(await mandates.get(mandate.id)).toBeNull();
    expect(await opens(mandate, box)).toEqual(every(false));
  });

  test("a category of accounts that is off for a while is no lock: the mandate works again without Anna", async () => {
    const mandate = await create(anna, await accountOf(anna));
    const box = await addBox({ type: "user", userId: anna });
    await settings.set("user.category.login.enabled", false);
    try {
      expect(await opens(mandate, box)).toEqual(every(false));
    } finally {
      await settings.remove("user.category.login.enabled");
    }
    expect((await current(mandate)).revision).toBe(mandate.revision);
    expect(await opens(mandate, box)).toEqual(every(true));
  });

  describe("two changes at the same time leave no active mandate", () => {
    /** Starts `second` while the transaction of `first` is open, and lets `first` end only when `second` waits for it. */
    const race = async (first: (db: SQL) => Promise<unknown>, second: (db: SQL) => Promise<unknown>) => {
      const waiting = Promise.withResolvers<number>();
      let later: Promise<unknown> = Promise.resolve();
      await sql.begin(async (tx) => {
        await first(tx);
        later = sql.begin(async (db) => {
          const [me] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          waiting.resolve(me!.pid);
          return second(db);
        });
        later.catch(() => {});
        const pid = await waiting.promise;
        const deadline = Date.now() + 5_000;
        while (!(await sql`SELECT 1 FROM pg_locks WHERE pid = ${pid} AND NOT granted`).length) {
          if (Date.now() > deadline) throw new Error("The second transaction does not wait");
          await Bun.sleep(10);
        }
      });
      return later;
    };
    const stops = {
      lock: (person: string, _account: string, db: SQL) => db`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`.execute(),
      disable: (_person: string, account: string, db: SQL) =>
        db`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`.execute(),
    };
    const active = async (account: string) =>
      (await sql`SELECT 1 FROM auth.mandates WHERE subject_service_account_id = ${account}::uuid AND state = 'active'`).length;
    test.each(Object.entries(stops))("%s", async (_name, stop) => {
      for (const give of ["create", "resume"] as const)
        for (const stopFirst of [true, false]) {
          const person = await addPerson("Anna Berger");
          const account = await accountOf(person);
          const paused = give === "resume" ? valueOf(await mandates.pause(change(await create(person, account), as(person)))) : null;
          const given = (db: SQL) =>
            paused
              ? mandates.resume(change(paused, as(person)), { db })
              : mandates.create({ ...order(account), authority: as(person) }, { db });
          const stopped = (db: SQL) => stop(person, account, db);
          if (stopFirst) expect(await race(stopped, given)).toMatchObject({ ok: false });
          else await race(async (db) => valueOf(await given(db)), stopped);
          expect(await active(account), `${give}, ${stopFirst ? "after" : "before"}`).toBe(0);
        }
    });
  });

  describe("the account of an agent", () => {
    const agents = prepareAgents();
    afterAll(() => agents.cleanUp());

    test("only the one of a personal agent acts with all rights of a person, and only that one stops when the person is locked", async () => {
      const person = await agents.addPerson("Anna Berger");
      const [personal, shared] = [await agents.addPersonal(person, { isDefault: true }), await agents.addTeam()];
      const ofPersonal = await create(person, personal.accountId);
      const ofShared = valueOf(await mandates.create({ ...order(shared.accountId), authority: asAdmin(admin) }));
      expect([ofPersonal.personId, ofShared.personId]).toEqual([person, null]);
      const box = await addBox({ type: "user", userId: person });
      const boxOfShared = await addBox({ type: "service_account", serviceAccountId: shared.accountId });

      expect(await opens(ofPersonal, box)).toEqual(every(true));
      for (const { authority } of opened.filter((entry) => entry.box === box)) {
        expect(authority.actor).toMatchObject({
          kind: "service_account",
          unscoped: true,
          serviceAccount: { id: personal.accountId, kind: null },
        });
        expect(actorCredentialScopeCeiling(authority, BOXES)).toBe("admin");
      }
      expect(await opens(ofPersonal, boxOfShared)).toEqual(every(false));
      expect(await opens(ofShared, box)).toEqual(every(false));
      expect(await opens(ofShared, boxOfShared)).toEqual(every(true));
      for (const { authority } of opened.filter((entry) => entry.box === boxOfShared)) {
        expect(authority.actor).not.toHaveProperty("unscoped");
        expect(actorCredentialScopeCeiling(authority, BOXES)).toBe("none");
      }

      await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`;
      expect(await opens(ofPersonal, box)).toEqual(every(false));
      await sql`UPDATE auth.users SET status = 'active' WHERE id = ${person}::uuid`;
      expect(await opens(ofPersonal, box)).toEqual(every(false));
      expect(await current(ofPersonal)).toMatchObject({ state: "paused" });
      expect(await opens(ofShared, boxOfShared)).toEqual(every(true));
      expect((await current(ofShared)).revision).toBe(ofShared.revision);
    });

    test("the limit of the sign-in that gave the order counts beside all rights of the person", async () => {
      const person = await agents.addPerson("Anna Berger");
      const mandate = await create(person, (await agents.addPersonal(person, { isDefault: true })).accountId);
      const box = await addBox({ type: "user", userId: person });
      const levels = async (kind: SignInLimit["kind"], ...scopes: string[]) => {
        const before = opened.length;
        await dispatch(mandate, BOXES, "box.read", box, { kind, scopes });
        return opened.slice(before).map(({ authority }) => {
          expect(probeAuthority(authority)).toMatchObject({ credential_kind: "mandate", scopes: [], sign_in_limit: { kind, scopes } });
          return actorCredentialScopeCeiling(authority, BOXES);
        });
      };
      for (const kind of ["api_key", "oauth"] as const) {
        expect(await levels(kind, "read"), kind).toEqual(["read"]);
        expect(await levels(kind, "admin", "read"), kind).toEqual(["admin"]);
        expect(await levels(kind), kind).toEqual([]);
      }
    });
  });

  describe("what does not change", () => {
    test("a mandate for Anna herself works again after an unlock", async () => {
      const person = await addPerson("Anna Berger");
      const mandate = valueOf(await mandates.create({ ...order(""), subject: { type: "user", id: person }, authority: as(person) }));
      const box = await addBox({ type: "user", userId: person });
      expect(await opens(mandate, box)).toEqual(every(true));
      await ends["Anna is locked"].stop(person);
      expect(await opens(mandate, box)).toEqual(every(false));
      await ends["Anna is locked"].undo(person);
      expect(await opens(mandate, box)).toEqual(every(true));
      expect(await reasons(mandate)).toEqual([]);
    });

    test("a mandate for an account of an object or of the organization works again when the account is enabled, with no more rights", async () => {
      const others = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Box work', 'resource_bound', ${WORK}, 'job', ${`job-${++count}`}), ('Warehouse', 'agent', NULL, NULL, NULL) RETURNING id`;
      for (const { id } of others) {
        expect((await mandates.create({ ...order(id), authority: as(anna) })).ok).toBe(false);
        const mandate = valueOf(await mandates.create({ ...order(id), authority: asAdmin(admin) }));
        expect(mandate.personId).toBeNull();
        const box = await addBox({ type: "service_account", serviceAccountId: id });
        expect(await opens(mandate, await addBox({ type: "user", userId: admin }))).toEqual(every(false));
        const before = opened.length;
        await dispatch(mandate, BOXES, "box.read", box);
        for (const { authority } of opened.slice(before)) {
          expect(actorCredentialScopeCeiling(authority, BOXES)).toBe("none");
          expect(authority.actor).not.toHaveProperty("unscoped");
        }
        await setStatus(id, "disabled");
        const check = {
          mandateId: mandate.id,
          expectedRevision: mandate.revision,
          ownerAppId: WORK,
          targetAppId: BOXES,
          operation: READ,
        };
        expect((await mandates.validateIssueAuthority(check)).ok).toBe(false);
        await setStatus(id, "active");
        expect((await mandates.validateIssueAuthority(check)).ok).toBe(true);
        expect((await current(mandate)).revision).toBe(mandate.revision);
        const paused = valueOf(await mandates.pause(change(mandate, asApp(WORK))));
        expect((await mandates.resume(change(paused, asAdmin(admin)))).ok).toBe(true);
      }
    });

    test("an account of a person with rights of its own gets none, and neither does the emergency account", async () => {
      const own = valueOf(await serviceAccounts.createOwnOfPerson({ name: "Backup", userId: anna, createdBy: anna })).id;
      for (const authority of [as(anna), asAdmin(anna), asAdmin(admin)])
        expect(await mandates.create({ ...order(own), authority })).toMatchObject({ ok: false, error: { status: 403 } });
      const emergency = await addPerson("Emergency", EMERGENCY_ADMIN_UID);
      const account = await accountOf(emergency);
      const refused = { ok: false, error: { code: "SIGN_IN_METHOD_UNAVAILABLE" } };
      expect(await mandates.create({ ...order(account), authority: as(emergency) })).toMatchObject(refused);
      // A person can get the reserved name later. Then a mandate that waits is not confirmed either.
      const person = await addPerson("Anna Berger");
      const pending = valueOf(await mandates.createPending({ ...order(await accountOf(person)), authority: as(person) }));
      await sql`UPDATE auth.users SET uid = 'emergency-before' WHERE id = ${emergency}::uuid`;
      await sql`UPDATE auth.users SET uid = ${EMERGENCY_ADMIN_UID} WHERE id = ${person}::uuid`;
      expect(await mandates.confirm(change(pending, asApp(WORK)))).toMatchObject(refused);
    });

    test("mandates for the other subjects need as many database queries as before", async () => {
      const [agent] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES ('Counted', 'agent') RETURNING id`;
      const [object] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES ('Counted', 'resource_bound', ${WORK}, 'job', ${`job-${++count}`}) RETURNING id`;
      const subjects = {
        person: { type: "user" as const, id: anna },
        organization: { type: "service_account" as const, id: agent!.id },
        object: { type: "service_account" as const, id: object!.id },
      };
      const meter = await meterSql();
      try {
        const queries: Record<string, Record<string, number>> = {};
        for (const [name, subject] of Object.entries(subjects)) {
          const counted: Record<string, number> = {};
          const measure = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
            let result: T | undefined;
            const statements = await meter.during(async () => {
              result = await run();
            });
            counted[step] = statements.length;
            return result as T;
          };
          const created = valueOf(
            await measure("create", () => mandates.create({ ...order("", [READ]), subject, authority: asAdmin(anna) })),
          );
          valueOf(
            await measure("issue", () =>
              mandates.validateIssueAuthority({
                mandateId: created.id,
                expectedRevision: created.revision,
                ownerAppId: WORK,
                targetAppId: BOXES,
                operation: READ,
              }),
            ),
          );
          const wider = { ...change(created, asAdmin(anna)), policy: policy() };
          const widened = valueOf(await measure("widen", () => mandates.updatePolicy(wider)));
          const paused = valueOf(await measure("pause", () => mandates.pause(change(widened, asApp(WORK)))));
          valueOf(await measure("resume", () => mandates.resume(change(paused, asAdmin(anna)))));
          queries[name] = counted;
        }
        // Measured before mandates for the account of a person existed.
        const account = { create: 7, issue: 2, widen: 5, pause: 5, resume: 8 };
        expect(queries).toEqual({ person: { create: 7, issue: 5, widen: 5, pause: 5, resume: 9 }, organization: account, object: account });
      } finally {
        await meter.close();
      }
    });
  });
});
