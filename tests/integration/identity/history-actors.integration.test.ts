// Which account an audit entry knows, and what a history shows of it: real credentials, two applications in a row,
// two requests at the same time, and every way in which an account can disappear.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { createIdentityChildInvocationRoutes } from "../../../packages/cloud/src/api/identity-child-invocation";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { createSql, sql } from "../../../packages/cloud/src/runtime/clients";
import { withoutRequestSql, withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import {
  type AuthContext,
  auth,
  type CodeAccountDisplayContext,
  type RequestAuthority,
  requireInvocation,
  resolveDisplayNames,
  resolveHistoryActors,
} from "../../../packages/cloud/src/server";
import { accountsAppService, audit, serviceAccounts } from "../../../packages/cloud/src/services";
import type { AuditActor } from "../../../packages/cloud/src/services/audit";
import { CODE_VERSION_MANDATE_WORKLOAD_TYPE, mandates } from "../../../packages/cloud/src/services/mandates";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { createTestBrowserSignIn, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("history_actors");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const FIRST = "historyone";
const SECOND = "historytwo";
const schemaHash = "a".repeat(64);
const ADMIN = { cloudAdmin: true };
const MANAGER = { canManageTarget: true };

suiteFor(
  "database",
  "valkey",
  "nats",
)("who acted, in the audit log and in a history", () => {
  let number = 0;
  const createPerson = async (name: string) => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${`history-${++number}`}, 'local', 'user', ${name}) RETURNING id`;
    return user!.id;
  };
  const load = async (id: string) => {
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("The person is missing");
    return user;
  };
  const createAccount = async (kind: "resource_bound" | "standalone" | "code", name: string, title: string | null = null) => {
    const bound = kind === "resource_bound";
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, title, kind, app_id, resource_type, resource_id, created_by)
      VALUES (${name}, ${title}, ${kind}, ${bound ? FIRST : null}, ${bound ? "box" : null}, ${bound ? `box-${++number}` : null}, ${anna}::uuid)
      RETURNING id`;
    return account!.id;
  };
  const ownAccount = async (personId: string, name: string) => {
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${name}, 'user_delegated', ${personId}::uuid) RETURNING id`;
    return account!.id;
  };
  const keyOf = async (personId: string) => {
    const created = await serviceAccountCredentials.createUserApiToken({
      user: await load(personId),
      browserSignIn: await createTestBrowserSignIn(personId),
      name: "Backup script",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    if (!created.ok) throw new Error(created.error.message);
    const accountId = created.data.credential.serviceAccountId;
    // The name that every key gives its own account with #7054.
    await sql`UPDATE auth.service_accounts SET name = 'Backup script' WHERE id = ${accountId}::uuid`;
    return { accountId, headers: { authorization: `Bearer ${created.data.token}` } };
  };
  const browserOf = async (personId: string) => ({
    cookie: `session_token=${await createTestSession(personId)}`,
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
  });

  const entries = async (action: string) => (await audit.list({ filter: { action }, pagination: { page: 1, perPage: 100 } })).items;
  const entry = async (action: string) => {
    const [found, ...more] = await entries(action);
    expect(more).toEqual([]);
    return found!;
  };
  const read = async (action: string, context: CodeAccountDisplayContext = ADMIN) => {
    const { actor } = await entry(action);
    const [named] = await resolveHistoryActors([{ account: actor.account, personId: actor.userId }], { locale: "en", ...context });
    return named ? historyActorLabel(named, "en") : null;
  };
  const write = (action: string, actor?: AuditActor | null) => audit.record({ action, outcome: "allowed", actor });

  /** Every application writes the way the code of Cloud does: who acts, as far as the old actor knows it, and nobody. */
  let run = "";
  const writeAs = async (authority: RequestAuthority, step: string) => {
    const { actor } = authority;
    const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
    await write(`${run}.${step}.named`, { userId: user?.id, uid: user?.uid, provider: user?.provider });
    await write(`${run}.${step}.nobody`);
  };
  const served = (app: { fetch(request: Request): Response | Promise<Response> }, request: Request) =>
    withRequestSql(request, () => app.fetch(request));

  const path = "/api/_internal/capabilities/v1/queries/seen";
  const invoked = (appId: string) => requireInvocation(() => ({ targetAppId: appId, operation: "capability.query:seen", schemaHash }));
  const second = new Hono<AuthContext>().post(path, auth.readOnly, invoked(SECOND), async (c) => {
    await writeAs(auth.getAuthority(c), "second");
    return c.json({ data: {} });
  });
  const first = new Hono<AuthContext>().post(path, auth.readOnly, invoked(FIRST), async (c) => {
    await writeAs(auth.getAuthority(c), "first");
    await core.request("/invoke-child", {
      method: "POST",
      headers: { authorization: c.req.header("authorization") ?? "", "content-type": "application/json" },
      body: JSON.stringify({ targetApp: SECOND, capabilityId: "seen", input: {} }),
    });
    return c.json({ data: {} });
  });
  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: async (appId) => ({
      appId,
      appName: appId,
      appIcon: "ti ti-test-pipe",
      appDescription: "Fixture",
      endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
      manifest: {
        protocolVersion: 2,
        appId,
        manifestHash: schemaHash,
        types: [],
        actions: [],
        commands: [],
        queries: [
          {
            localId: "seen",
            title: "Seen",
            description: "Who calls",
            schemaHash,
            openWorld: false,
            inputSchema: z.toJSONSchema(z.object({}).strict()),
            dataSchema: z.toJSONSchema(z.object({}).strict()),
          },
        ],
      },
    }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      return served(new URL(request.url).hostname === `${FIRST}.test` ? first : second, request);
    },
  };
  const core = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });
  type Mandated = Pick<CapabilityDispatchParams, "mandate" | "codeRun" | "workloadRun">;
  const dispatch = (params: { authority: RequestAuthority } | Mandated) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "http",
      appId: FIRST,
      capabilityId: "seen",
      input: {},
      dependencies,
      ...params,
    });

  /** What a request does after it signed in; each test sets its own. */
  let work: (authority: RequestAuthority) => Promise<BodyInit | null>;
  const direct = new Hono<AuthContext>()
    .use(auth.requireRole("authenticated"))
    .get("/", async (c) => new Response(await work(auth.getAuthority(c))));
  const get = (headers: Record<string, string>) => served(direct, new Request("http://core.test/", { headers }));

  let anna = "";
  beforeAll(async () => {
    // With #7054 each key of a person has an account of its own, and names may repeat.
    await sql`DROP INDEX auth.uniq_service_accounts_user_delegated`;
    anna = await createPerson("Anna Berger");
    for (const id of ["core", FIRST, SECOND])
      await appRegistry().upsert({
        key: `apps/${id}`,
        value: {
          id,
          name: id,
          icon: "ti ti-test-pipe",
          description: "Fixture",
          baseUrl: `http://${id}.test`,
          routes: [`/api/${id}`],
          access: appAccess.signedIn(),
        },
      });
  });
  afterAll(async () => {
    for (const id of ["core", FIRST, SECOND]) await appRegistry().delete({ key: `apps/${id}` });
  });

  /** Signs in directly, then goes through Core to the first application, and from there to the second one. */
  const follow = async (name: string, headers: Record<string, string>, steps = ["direct", "first", "second"]) => {
    run = `test.history.${name}`;
    work = async (authority) => {
      await writeAs(authority, "direct");
      expect((await dispatch({ authority })).status).toBe(200);
      return null;
    };
    expect((await get(headers)).status).toBe(200);
    return steps.flatMap((step) => [`${run}.${step}.named`, `${run}.${step}.nobody`]);
  };

  test("a browser: the entry knows the person's own account and reads like an old one", async () => {
    for (const action of await follow("browser", await browserOf(anna))) {
      expect((await entry(action)).actor).toMatchObject({ userId: anna, account: { kind: "person", id: anna } });
      expect(await read(action)).toBe("Anna Berger");
    }
  });

  test("a key of a person: the person and the key, also after two applications passed the call on", async () => {
    const { accountId, headers } = await keyOf(anna);
    for (const action of await follow("personal", headers)) {
      expect((await entry(action)).actor).toMatchObject({ userId: anna, account: { kind: "service_account", id: accountId } });
      expect(await read(action)).toBe("Anna Berger via Backup script");
      expect(await read(action, {})).toBe("Anna Berger via Backup script");
    }
    // The account is in the metadata of the sign-in and nowhere else.
    const signIn = (await entries("service_account_credential.authenticate")).find(
      (found) => found.metadata.serviceAccountId === accountId,
    );
    expect(signIn).toBeDefined();
    expect(signIn!.actor).not.toHaveProperty("account");
  });

  test("a key of an object and of the organization: the account alone, although a person created it", async () => {
    const box = await createAccount("resource_bound", "Box import");
    const boxKey = await serviceAccountCredentials.createResourceApiToken({
      serviceAccountId: box,
      actor: await load(anna),
      name: "Import",
      scopes: ["read"],
    });
    const warehouse = await createAccount("standalone", "Warehouse");
    const warehouseKey = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: warehouse,
      actor: { ...(await load(anna)), roles: ["admin", "user"] },
      name: "Warehouse",
      scopes: ["read", "write"],
      expiresAt: null,
    });
    if (!boxKey.ok || !warehouseKey.ok) throw new Error("A key is missing");
    for (const [name, id, token, steps] of [
      // A key of an object reaches only the application of that object.
      ["Box import", box, boxKey.data.token, ["direct", "first"]],
      ["Warehouse", warehouse, warehouseKey.data.token, undefined],
    ] as const)
      for (const action of await follow(name.replace(" ", ""), { authorization: `Bearer ${token}` }, steps && [...steps])) {
        expect((await entry(action)).actor).toMatchObject({ userId: null, account: { kind: "service_account", id } });
        expect(await read(action)).toBe(name);
        expect(await read(action, {})).toBe(name);
      }
  });

  test("Code of an object: its title only for somebody who manages the object, in no other way", async () => {
    const id = await createAccount("code", `code:${FIRST}.box:secret-box`, "Salaries 2026");
    const created = await mandates.create({
      authority: { kind: "admin", userId: anna },
      subject: { type: "service_account", id },
      ownerAppId: "core",
      workloadType: CODE_VERSION_MANDATE_WORKLOAD_TYPE,
      workloadId: crypto.randomUUID(),
      policy: {
        version: 1,
        apps: [FIRST, SECOND],
        operations: ["capability.query:seen"],
        actions: "deny",
        grants: [{ appId: FIRST, capabilityId: "seen", kind: "query", fixedInput: {} }],
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    run = "test.history.code";
    const mandate = { mandateId: created.data.id, mandateRevision: created.data.revision, ownerAppId: "core" };
    expect((await dispatch({ mandate, codeRun: true, workloadRun: "run-1" })).status).toBe(200);
    for (const action of [`${run}.first.named`, `${run}.first.nobody`]) {
      const found = await entry(action);
      expect(found.actor).toMatchObject({ userId: null, account: { kind: "service_account", id } });
      expect(JSON.stringify(found)).not.toContain("Salaries");
      expect(await read(action, MANAGER)).toBe("Code of Salaries 2026");
      expect(await read(action, ADMIN)).toBe("Code of a resource");
      expect(await read(action, { ...ADMIN, permission: "write" })).toBe("Code of a resource");
      // A search must not tell whether the title was guessed right.
      expect((await audit.list({ filter: { action, search: "Salaries" } })).items).toEqual([]);
      expect((await audit.list({ filter: { action, serviceAccountId: id } })).items).toHaveLength(1);
    }
  });

  test("an entry that names somebody else stays as it was written", async () => {
    const { accountId, headers } = await keyOf(anna);
    const ben = await createPerson("Ben Keller");
    const written: [string, AuditActor | null, Record<string, unknown>?][] = [
      ["other-person", { userId: ben, uid: "ben" }],
      ["part-of-cloud", { uid: "chat-maintenance" }],
      ["system-provider", { provider: "system" }],
      ["system", null, { provenance: "system" }],
    ];
    work = async () => {
      for (const [name, actor, metadata] of written)
        await audit.record({ action: `test.history.other.${name}`, outcome: "allowed", actor, metadata });
      for (const uid of [accountId, `service-account:${accountId}`, "Backup script"])
        await write(`test.history.self.${uid.replaceAll(/\W/g, "-")}`, { uid });
      return null;
    };
    expect((await get(headers)).status).toBe(200);
    for (const [name, actor] of written) {
      const found = await entry(`test.history.other.${name}`);
      expect(found.actor).toEqual({ userId: actor?.userId ?? null, uid: actor?.uid ?? null, provider: actor?.provider ?? null, roles: [] });
    }
    for (const uid of [accountId, `service-account:${accountId}`, "Backup script"])
      expect((await entry(`test.history.self.${uid.replaceAll(/\W/g, "-")}`)).actor.account).toEqual({
        kind: "service_account",
        id: accountId,
      });
  });

  test("two requests at the same time never exchange their accounts", async () => {
    const { accountId, headers } = await keyOf(anna);
    const ben = await createPerson("Ben Keller");
    const writes = 20;
    let arrived = 0;
    const both = Promise.withResolvers<void>();
    work = async (authority) => {
      if (++arrived === 2) both.resolve();
      await both.promise;
      const mine = authority.actor.kind === "user" ? "ben" : "anna";
      for (let index = 0; index < writes; index += 1) {
        // Alternate between the pool and a transaction, so the two requests hand their connections to each other.
        if (index % 2) await write(`test.history.parallel.${mine}`);
        else await sql.begin((tx) => audit.record({ action: `test.history.parallel.${mine}`, outcome: "allowed" }, tx));
      }
      return null;
    };
    await Promise.all([get(headers), get(await browserOf(ben))]);
    const accounts = async (name: string) =>
      new Set((await entries(`test.history.parallel.${name}`)).map(({ actor }) => `${actor.userId} ${actor.account?.id}`));
    expect(await accounts("anna")).toEqual(new Set([`${anna} ${accountId}`]));
    expect(await accounts("ben")).toEqual(new Set([`${ben} ${ben}`]));
    expect(await entries("test.history.parallel.anna")).toHaveLength(writes);
  });

  test("work after the answer, a stream and a shared read have no account", async () => {
    const { headers } = await keyOf(anna);
    const answered = Promise.withResolvers<void>();
    let late: Promise<unknown> | undefined;
    work = async () => {
      late = answered.promise.then(() => write("test.history.late"));
      await withoutRequestSql(() => write("test.history.shared"));
      // The browser reads the stream after the answer.
      return new ReadableStream(
        {
          async pull(controller) {
            await write("test.history.stream");
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
    };
    const response = await get(headers);
    answered.resolve();
    await late;
    await response.text();
    const nobody = { userId: null, uid: null, provider: null, roles: [] };
    const written = ["late", "shared", "stream"].map(async (name) => [name, (await entry(`test.history.${name}`)).actor]);
    expect(Object.fromEntries(await Promise.all(written))).toEqual({ late: nobody, shared: nobody, stream: nobody });
  });

  // Bun starts a waiting transaction in the context of its caller. Without that, this job would run as part of the request.
  test("a job that waits for the connection of a request does not take its account", async () => {
    const { headers } = await keyOf(anna);
    const pool = createSql({ max: 1 });
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      work = async () => {
        await pool.begin(async (tx) => {
          await tx`SELECT 1`;
          held.resolve();
          await release.promise;
        });
        // The request goes on while the job gets its connection.
        await job;
        return null;
      };
      const request = get(headers);
      const job = held.promise.then(() =>
        pool.begin(async (tx) => {
          await audit.record({ action: "test.history.job", outcome: "allowed" }, tx);
        }),
      );
      await held.promise;
      await Bun.sleep(50);
      release.resolve();
      await job;
      expect((await request).status).toBe(200);
      expect((await entry("test.history.job")).actor).not.toHaveProperty("account");
    } finally {
      await pool.close({ timeout: 0 });
    }
  });

  test("a deleted account keeps its name, whoever deletes it", async () => {
    const object = await createAccount("resource_bound", "Of an object");
    const [{ resource_id: resourceId } = { resource_id: "" }] = await sql<{ resource_id: string }[]>`
      SELECT resource_id FROM auth.service_accounts WHERE id = ${object}::uuid`;
    const codeAccount = async (id: string, name: string, owner: { type: string; id: string } | { app: string }) => {
      const accountId = await createAccount("code", name, "Salaries 2026");
      if ("app" in owner)
        await sql`INSERT INTO code.codes(id, owner_kind, owner_app_id, service_account_id, title)
          VALUES(${id}, 'app', ${owner.app}, ${accountId}::uuid, 'Salaries 2026')`;
      else
        await sql`INSERT INTO code.codes(id, owner_kind, owner_type, owner_id, service_account_id, title)
          VALUES(${id}, 'resource', ${owner.type}, ${owner.id}, ${accountId}::uuid, 'Salaries 2026')`;
      return accountId;
    };
    const ways: { id: string; name: string; remove: () => Promise<unknown> }[] = [];
    const add = (id: string, name: string, remove: (id: string) => Promise<unknown>) => ways.push({ id, name, remove: () => remove(id) });
    const bySql = (id: string) => sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    add(await ownAccount(anna, "Nightly key"), "Anna Berger via Nightly key", bySql);
    add(await ownAccount(anna, "Nightly key"), "Anna Berger via Nightly key", (id) => serviceAccounts.delete({ id }));
    add(await createAccount("standalone", "Old warehouse"), "Old warehouse", (id) => serviceAccounts.delete({ id }));
    add(await createAccount("standalone", "Older warehouse"), "Older warehouse", bySql);
    add(object, "Of an object", () => serviceAccounts.deleteForResource({ appId: FIRST, resourceType: "box", resourceId }));
    add(
      await codeAccount("c_history1", `code:${FIRST}.box:b_1`, { type: `${FIRST}.box`, id: "b_1" }),
      "Code of a resource",
      () => sql`DELETE FROM code.codes WHERE id = 'c_history1'`,
    );
    add(
      await codeAccount("c_history2", `code:app:${FIRST}`, { app: FIRST }),
      `Code of ${FIRST}`,
      () => sql`DELETE FROM code.codes WHERE id = 'c_history2'`,
    );
    add(await createAccount("code", "code:goneapp.box:b_9", "Salaries 2026"), "Code of a resource", bySql);

    for (const { id, name, remove } of ways) {
      const ids = { account: { kind: "service_account" as const, id } };
      await remove();
      expect(await serviceAccounts.get({ id })).toBeNull();
      for (const context of [ADMIN, MANAGER, {}]) {
        const [named] = await resolveHistoryActors([ids], { locale: "en", ...context });
        expect(historyActorLabel(named!, "en")).toBe(name);
      }
      // Whoever grants a right still finds nothing.
      const [principal] = await resolveDisplayNames([{ principal: { type: "service_account", serviceAccountId: id } }]);
      expect(principal!.displayName).toBeUndefined();
    }
    const kept = await sql`SELECT to_jsonb(kept)::text AS row FROM auth.deleted_service_accounts kept`;
    expect(JSON.stringify(kept)).not.toMatch(/Salaries|b_1|b_9/);
    const found = await accountsAppService.entity.list({
      actor: { userId: anna, uid: "anna", roles: ["user", "admin"], provider: "local" },
      pagination: { page: 1, perPage: 50 },
      kinds: ["service_account"],
      search: "warehouse",
    });
    expect(found.items.map((item) => (item.kind === "service_account" ? item.serviceAccount.name : null))).not.toContain("Old warehouse");
  });

  test("a deleted person takes along the names of their accounts, also of accounts deleted before", async () => {
    const lea = await createPerson("Lea Sommer");
    const early = await ownAccount(lea, "Doctor's appointments");
    const late = await ownAccount(lea, "Doctor's bills");
    const [{ uid } = { uid: "" }] = await sql<{ uid: string }[]>`SELECT uid FROM auth.users WHERE id = ${lea}::uuid`;
    const ids = [early, late].map((id) => ({ account: { kind: "service_account" as const, id }, personId: lea }));
    await sql`DELETE FROM auth.service_accounts WHERE id = ${early}::uuid`;
    const labels = async () => (await resolveHistoryActors(ids, { locale: "en" })).map((named) => historyActorLabel(named!, "en"));
    expect(await labels()).toEqual(["Lea Sommer via Doctor's appointments", "Lea Sommer via Doctor's bills"]);
    await sql`DELETE FROM auth.users WHERE id = ${lea}::uuid`;
    expect(await labels()).toEqual(["Unknown person", "Unknown person"]);
    // As an entry from before, which knows only the person.
    expect(historyActorLabel((await resolveHistoryActors([{ personId: lea }]))[0]!, "en")).toBe("Unknown person");
    const left = await sql`SELECT to_jsonb(kept)::text AS row FROM auth.deleted_service_accounts kept`;
    expect(JSON.stringify(left)).not.toMatch(new RegExp(`Doctor|${lea}|${uid}`));
  });

  test("the names of a long list take one query for the accounts and one for the people", async () => {
    const accounts = [await ownAccount(anna, "Same name"), await ownAccount(anna, "Same name"), await createAccount("standalone", "Alone")];
    const deleted = await createAccount("standalone", "Gone");
    await sql`DELETE FROM auth.service_accounts WHERE id = ${deleted}::uuid`;
    await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${accounts[0]!}::uuid`;
    const list = Array.from({ length: 60 }, (_, index) => {
      const id = [...accounts, deleted][index % 4]!;
      return index % 5 ? { account: { kind: "service_account" as const, id } } : { personId: anna };
    });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const named = await resolveHistoryActors([...list, {}]);
        expect(named).toHaveLength(61);
        expect(named.at(-1)).toBeNull();
        expect(new Set(named.map((actor) => actor && historyActorLabel(actor, "de")))).toEqual(
          new Set(["Anna Berger", "Anna Berger über Same name", "Alone", "Gone", null]),
        );
      });
      expect(statements).toHaveLength(2);
    } finally {
      await meter.close();
    }
  });

  test("search and filter find the entries of an account, also of a deleted one", async () => {
    const id = await createAccount("standalone", "Forklift scanner");
    const created = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: id,
      actor: { ...(await load(anna)), roles: ["admin", "user"] },
      name: "Scanner",
      scopes: ["read"],
      expiresAt: null,
    });
    if (!created.ok) throw new Error(created.error.message);
    work = async () => {
      await write("test.history.search");
      return null;
    };
    expect((await get({ authorization: `Bearer ${created.data.token}` })).status).toBe(200);
    const search = async () => {
      const filter = { action: "test.history.search" };
      return [
        (await audit.list({ filter: { ...filter, search: "forklift" } })).items.length,
        (await audit.browse({ filter: { ...filter, serviceAccountId: id }, perPage: 10, at: { page: 1 } })).items.length,
        (await audit.list({ filter: { ...filter, search: "crane" } })).items.length,
      ];
    };
    expect(await search()).toEqual([1, 1, 0]);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    expect(await search()).toEqual([1, 1, 0]);
  });
});
