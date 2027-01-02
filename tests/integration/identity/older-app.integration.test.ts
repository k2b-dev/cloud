import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { appRegistry, getApp, getCapability } from "../../../packages/cloud/src/_internal/registry";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { createIdentityChildInvocationRoutes } from "../../../packages/cloud/src/api/identity-child-invocation";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { type AuthContext, auth, createAccess, type RequestAuthority, requireInvocation } from "../../../packages/cloud/src/server";
import { appEventBroker, startAppEventBroker } from "../../../packages/cloud/src/services/app-events";
import { type Mandate, mandates } from "../../../packages/cloud/src/services/mandates";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("older_app");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const OLD = "olderapp";
const MIDDLE = "middleapp";
/** Pinned in the lockfile of the fixture. Every newer version may already know these accounts, so this one stays. */
const OLDER_VERSION = "0.91.0";
const schemaHash = "a".repeat(64);
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;

const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const until = async (condition: () => boolean | Promise<boolean>, what: string, seconds = 10) => {
  const deadline = Date.now() + seconds * 1_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Not in time: ${what}`);
    await Bun.sleep(50);
  }
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("an application built with an older Cloud", () => {
  let folder = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let base = "";
  const register = (id: string, platformPermissions: "resources:readers"[] = []) =>
    appRegistry().upsert({
      key: `apps/${id}`,
      value: {
        id,
        name: id,
        icon: "ti ti-box",
        description: "Fixture",
        baseUrl: `http://${id}.test`,
        routes: [`/api/${id}`],
        access: appAccess.signedIn(),
        platformPermissions,
      },
    });

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "older-app-"));
    await cp(join(import.meta.dir, "../../fixtures/older-app"), folder, { recursive: true });
    // Its own packages in a folder of its own, so nothing of this repository gets into the process.
    const { PATH, HOME, TMPDIR, BUN_INSTALL_CACHE_DIR } = process.env;
    const install = Bun.spawn([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts"], {
      cwd: folder,
      env: { PATH, HOME, TMPDIR, BUN_INSTALL_CACHE_DIR },
      stdout: "ignore",
      stderr: "pipe",
    });
    const problem = await new Response(install.stderr).text();
    if ((await install.exited) !== 0) throw new Error(problem);

    const reservation = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = reservation.port;
    await reservation.stop(true);
    base = `http://127.0.0.1:${port}/api/${OLD}`;
    await sql`CREATE SCHEMA olderapp`.simple();
    await sql`CREATE TABLE olderapp.box_access (
      box text NOT NULL, access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`.simple();
    await register(MIDDLE, ["resources:readers"]);
    await register("core");
    child = Bun.spawn([process.execPath, "--no-env-file", "src/main.ts", String(port)], {
      cwd: folder,
      env: { ...process.env, NODE_ENV: "test", BUN_OPTIONS: "" },
      stdout: "inherit",
      stderr: "inherit",
    });
    await until(
      async () => {
        if (child?.exitCode !== null) throw new Error("The older application ended");
        return (await getApp(OLD)) !== null && Boolean((await fetch(`${base}/about`).catch(() => null))?.ok);
      },
      "the older application has started",
      60,
    );
  }, 240_000);
  afterAll(async () => {
    child?.kill("SIGTERM");
    await child?.exited;
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  // An application of today: it signs the caller in, and Core passes its call on to the older one.
  let authority: RequestAuthority | undefined;
  const direct = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
    authority = auth.getAuthority(c);
    return c.body(null, 204);
  });
  let nested: { status: number; text: string } | undefined;
  const middle = new Hono<AuthContext>().post(
    "/api/_internal/capabilities/v1/queries/seen",
    auth.readOnly,
    requireInvocation(() => ({ targetAppId: MIDDLE, operation: "capability.query:seen", schemaHash })),
    async (c) => {
      const answer = await core.request("/invoke-child", {
        method: "POST",
        headers: { authorization: c.req.header("authorization") ?? "", "content-type": "application/json" },
        body: JSON.stringify({ targetApp: OLD, capabilityId: "box.read", input: { id: "one" } }),
      });
      nested = { status: answer.status, text: await answer.text() };
      return c.json({ data: {} });
    },
  );
  const emptySchema = z.toJSONSchema(z.object({}).strict());
  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: async (appId) =>
      appId !== MIDDLE
        ? getCapability(appId)
        : {
            appId,
            appName: appId,
            appIcon: "ti ti-box",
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
                  description: "Asks the older application",
                  schemaHash,
                  openWorld: false,
                  inputSchema: emptySchema,
                  dataSchema: emptySchema,
                },
              ],
            },
          },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const target = new URL(request.url);
      return target.hostname === `${MIDDLE}.test`
        ? middle.fetch(request)
        : fetch(new Request(new URL(target.pathname + target.search, base), request));
    },
  };
  const core = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });
  const dispatch = async (appId: string, capabilityId: string, input: unknown, by: Partial<CapabilityDispatchParams>) => {
    const answer = await dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "http",
      appId,
      capabilityId,
      input,
      dependencies,
      ...by,
    } as CapabilityDispatchParams);
    return { status: answer.status, text: await answer.text() };
  };

  const addPerson = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${name.toLowerCase()}, 'local', 'user', ${name}) RETURNING id`;
    return row!.id;
  };
  const grant = async (principal: Parameters<typeof createAccess>[0]["principal"], permission: "read" | "write" | "admin") => {
    const rows = await sql<{ access_id: string }[]>`SELECT access_id FROM olderapp.box_access WHERE box = 'one'`;
    const own = rows.map((row) => row.access_id);
    const requestedBy = { type: "user" as const, userId: anna };
    const { id } = valueOf(await createAccess({ principal, permission, resourceAccess: { own, inherited: null }, requestedBy }));
    await sql`INSERT INTO olderapp.box_access VALUES ('one', ${id}::uuid)`;
    return id;
  };
  const post = async (path: string, body: unknown = {}): Promise<{ ok: boolean; message?: string }> =>
    (await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
  const addKey = async (serviceAccountId: string, scopes: string[] | null) =>
    valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes })).token;
  const listen = (token: string) => {
    const state = { ready: false, closed: false };
    const socket = new BunWebSocket(`${base.replace("http", "ws")}/live`, { headers: { authorization: `Bearer ${token}` } });
    socket.onopen = () => socket.send(JSON.stringify({ t: "sub", id: "s", channel: "box", scope: { box: "one" } }));
    socket.onmessage = (message) => {
      if (JSON.parse(String(message.data)).t === "ready") state.ready = true;
    };
    socket.onclose = () => {
      state.closed = true;
    };
    return { socket, state };
  };

  let anna = "";
  let own = "";
  let agent = "";
  beforeAll(async () => {
    anna = await addPerson("Anna");
    own = valueOf(await serviceAccounts.createOwnOfPerson({ name: "Backup", userId: anna, createdBy: anna })).id;
    // The control: an account of the organization that has the same kind of access.
    agent = valueOf(await serviceAccounts.createStandalone({ name: "Agent", kind: "agent" })).id;
  });

  test("it is the pinned version, in a process of its own", async () => {
    const about = z.object({ version: z.string(), cloud: z.string(), pid: z.number() }).parse(await (await fetch(`${base}/about`)).json());
    expect(about.version).toBe(OLDER_VERSION);
    expect(about.cloud).toStartWith(await realpath(folder));
    expect(about.pid).not.toBe(process.pid);
  });

  test("it gives an account of a person with rights of its own nothing, before and after the person loses Manage", async () => {
    const manages = await grant({ type: "user", userId: anna }, "admin");
    const ownGrant = await grant({ type: "service_account", serviceAccountId: own }, "write");
    await grant({ type: "service_account", serviceAccountId: agent }, "read");
    const app = valueOf(
      await serviceAccounts.createResourceBound({ name: MIDDLE, appId: MIDDLE, resourceType: "cloud.app", resourceId: MIDDLE }),
    );
    const runtime = valueOf(
      await serviceAccountCredentials.createApiToken({ serviceAccountId: app.id, name: "Runtime", scopes: ["identity:invoke"] }),
    );
    const workload = {
      appId: MIDDLE,
      serviceAccountId: app.id,
      credentialId: runtime.credential.id,
      scope: "identity:invoke",
    } as const;
    const asked = [own, agent].map((serviceAccountId) => ({ type: "service_account", serviceAccountId }));

    /** What the older application gives to the owner of this key: by itself, over Core and over another application. */
    const opens = async (token: string) => {
      const headers = { authorization: `Bearer ${token}` };
      const byItself = await fetch(`${base}/boxes/one`, { headers });
      expect((await direct.request("/", { headers })).status).toBe(204);
      const overCore = await dispatch(OLD, "box.read", { id: "one" }, { authority });
      nested = undefined;
      expect((await dispatch(MIDDLE, "seen", {}, { authority })).status).toBe(200);
      return [byItself.status, overCore.status, nested!.status].map((status) => status === 200);
    };
    // An own account of a person only has keys without scopes. The older version knows only keys with scopes.
    const keys = { own: await addKey(own, null), agent: await addKey(agent, ["read"]) };
    const connections = { own: listen(keys.own), agent: listen(keys.agent) };
    const nothingForOwn = async (when: string) => {
      expect(await opens(keys.own), when).toEqual([false, false, false]);
      expect(await opens(keys.agent), when).toEqual([true, true, true]);
      expect(await dispatch(OLD, "box.readable", { id: "one", principals: asked }, { workload }), when).toEqual({
        status: 200,
        text: JSON.stringify({ data: { readable: [{ type: "service_account", serviceAccountId: agent }] } }),
      });
      expect(connections.own.state, when).toEqual({ ready: false, closed: true });
      expect(connections.agent.state, when).toEqual({ ready: true, closed: false });
      expect(child?.exitCode, when).toBeNull();
    };
    try {
      await until(() => connections.own.state.closed && connections.agent.state.ready, "both connections have an answer");
      await nothingForOwn("while Anna manages");
      await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${manages}::uuid`;
      await nothingForOwn("while the grant is at rest");
      // Its list names the account, but does not say that the grant is at rest.
      const listed = z
        .array(z.object({ displayName: z.string(), permission: z.string() }))
        .parse(await (await fetch(`${base}/boxes/one/access`)).json());
      expect(listed).toContainEqual({ displayName: "Backup", permission: "write" });
      await sql`DELETE FROM auth.access WHERE id = ${ownGrant}::uuid`;
      await nothingForOwn("after the grant is gone");
    } finally {
      for (const { socket } of Object.values(connections)) socket.close();
    }
  }, 60_000);

  test("it cannot add a key with scopes, a mandate or a grant to such an account", async () => {
    const attempts = (account: string) =>
      Promise.all([
        post(`/accounts/${account}/key`, { scopes: ["read"] }),
        post(`/accounts/${account}/mandate/${anna}`),
        post(`/accounts/${account}/grant`),
      ]);
    expect((await attempts(own)).map(({ ok }) => ok)).toEqual([false, false, false]);
    expect((await attempts(agent)).map(({ ok }) => ok)).toEqual([true, true, true]);
  });

  test("its events and those with an account pass between it and Core of today, in both directions", async () => {
    const stopBroker = await startAppEventBroker();
    try {
      const token = await addKey(agent, ["read", "write"]);
      const Envelope = z.looseObject({ id: z.uuid(), cause: z.unknown() });
      const heard = async (id: string) => {
        let found: z.infer<typeof Envelope> | undefined;
        const arrived = async () => {
          found = z
            .array(Envelope)
            .parse(await (await fetch(`${base}/heard`)).json())
            .find((event) => event.id === id);
          return found !== undefined;
        };
        await until(arrived, "the event reaches the older application", 20);
        return found!;
      };
      const stored = async (id: string) => {
        const [row] = await sql<{ state: string; envelope: unknown; account: string | null }[]>`
          SELECT state, envelope, service_account_id AS account FROM events.app_events WHERE id = ${id}::uuid`;
        return row;
      };
      // It knows nothing of accounts, so Core of today keeps none for what it publishes.
      const answer = await fetch(`${base}/boxes/one/fill`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "x-request-id": "older-1" },
      });
      expect(answer.status).toBe(200);
      const published = Envelope.parse(await answer.json());
      expect((await heard(published.id)).cause).toEqual({ requestId: "older-1" });
      expect(await stored(published.id)).toMatchObject({ state: "accepted", account: null });

      // Core of today keeps the account of an event, and gives this application the event as before, in the first attempt.
      const message = () => ({ ...published, id: crypto.randomUUID(), serviceAccountId: agent });
      const byCore = message();
      await appEventBroker.accept(byCore, 1_000);
      expect(await stored(byCore.id)).toMatchObject({ state: "accepted", account: agent });
      expect((await heard(byCore.id)).cause).toEqual({ requestId: "older-1" });
      const delivered = async () => {
        const [delivery] = await sql<{ state: string; attempts: number }[]>`
          SELECT state, attempts FROM events.app_deliveries WHERE event_id = ${byCore.id}::uuid`;
        return delivery?.state === "done" && delivery.attempts === 1;
      };
      await until(delivered, "the first attempt delivers the event", 20);

      // The other way round: Core of that version accepts what an application of today sends, without the account.
      const byOlderCore = message();
      expect(await post("/core/accept", { message: byOlderCore, sequence: 1_001 })).toEqual({ ok: true });
      const { serviceAccountId: _account, ...event } = byOlderCore;
      expect(await stored(byOlderCore.id)).toMatchObject({ state: "accepted", envelope: event, account: null });
    } finally {
      await stopBroker();
    }
  }, 60_000);

  test("it cannot create, widen or resume a mandate for an account with all rights of Anna, and gives such a call no more than Anna has", async () => {
    const account = valueOf(await serviceAccounts.createUserDelegated({ name: "Night work", delegatedUserId: anna })).id;
    expect(await post(`/accounts/${account}/mandate/${anna}`)).toMatchObject({ ok: false });

    const mandate = valueOf(
      await mandates.create({
        authority: { kind: "interactive", userId: anna },
        subject: { type: "service_account", id: account },
        ownerAppId: MIDDLE,
        workloadType: "middleapp.job",
        workloadId: "one",
        policy: { version: 1, apps: [OLD], operations: ["capability.query:box.read"], actions: "deny" },
      }),
    );
    const read = async ({ id: mandateId, revision: mandateRevision }: Mandate) =>
      (await dispatch(OLD, "box.read", { id: "one" }, { mandate: { mandateId, mandateRevision, ownerAppId: MIDDLE } })).status;
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM olderapp.box_access WHERE box = 'one')`;
    // A grant to the account itself does not count.
    expect(await read(mandate)).toBe(404);
    const grantOfAnna = await grant({ type: "user", userId: anna }, "read");
    expect(await read(mandate)).toBe(200);
    await sql`DELETE FROM auth.access WHERE id = ${grantOfAnna}::uuid`;
    expect(await read(mandate)).toBe(404);

    const now = async () => {
      const current = await mandates.get(mandate.id);
      return { state: current?.state, apps: current?.policy?.apps };
    };
    expect(await post(`/mandates/${mandate.id}/widen/${anna}`)).toMatchObject({ ok: false });
    expect(await now()).toEqual({ state: "active", apps: [OLD] });
    // Taking authority away works in every version.
    expect(await post(`/mandates/${mandate.id}/pause/${anna}`)).toEqual({ ok: true });
    expect(await post(`/mandates/${mandate.id}/resume/${anna}`)).toMatchObject({ ok: false });
    expect(await now()).toEqual({ state: "paused", apps: [OLD] });
  });
});
