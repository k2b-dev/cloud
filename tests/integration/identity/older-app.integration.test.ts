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
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../../packages/cloud/src/services/identity/constants";
import { mandates } from "../../../packages/cloud/src/services/mandates";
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
/** The one answer of Core for a call to an application with another protocol version. */
const updateRequired = { status: 503, text: expect.stringContaining("APP_UPDATE_REQUIRED") };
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
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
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

  // An application of today: it signs the caller in, and then asks Core for the older one.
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
              protocolVersion: 3,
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

  test("its own pages give an account of a person with rights of its own nothing, before and after the person loses Manage", async () => {
    const manages = await grant({ type: "user", userId: anna }, "admin");
    const ownGrant = await grant({ type: "service_account", serviceAccountId: own }, "write");
    await grant({ type: "service_account", serviceAccountId: agent }, "read");
    const opens = async (token: string) =>
      (await fetch(`${base}/boxes/one`, { headers: { authorization: `Bearer ${token}` } })).status === 200;
    // An own account of a person only has keys without scopes. The older version knows only keys with scopes.
    const keys = { own: await addKey(own, null), agent: await addKey(agent, ["read"]) };
    const connections = { own: listen(keys.own), agent: listen(keys.agent) };
    const nothingForOwn = async (when: string) => {
      expect(await opens(keys.own), when).toBe(false);
      expect(await opens(keys.agent), when).toBe(true);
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

  test("it gets no call from Core, from another application or under a mandate", async () => {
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
    const headers = { authorization: `Bearer ${await addKey(agent, ["read"])}` };
    expect((await direct.request("/", { headers })).status).toBe(204);
    expect(await dispatch(OLD, "box.read", { id: "one" }, { authority })).toMatchObject(updateRequired);
    nested = undefined;
    expect((await dispatch(MIDDLE, "seen", {}, { authority })).status).toBe(200);
    expect(nested!).toMatchObject(updateRequired);
    const principals = [{ type: "user", userId: anna }];
    expect(await dispatch(OLD, "box.readable", { id: "one", principals }, { workload })).toMatchObject(updateRequired);
    const { id: mandateId, revision: mandateRevision } = valueOf(
      await mandates.create({
        authority: { kind: "interactive", userId: anna },
        subject: { type: "user", id: anna },
        ownerAppId: MIDDLE,
        workloadType: "middleapp.job",
        workloadId: "two",
        policy: { version: 1, apps: [OLD], operations: ["capability.query:box.read"], actions: "deny" },
      }),
    );
    const mandate = { mandateId, mandateRevision, ownerAppId: MIDDLE };
    expect(await dispatch(OLD, "box.read", { id: "one" }, { mandate })).toMatchObject(updateRequired);
  });

  test("it cannot create, widen or resume a mandate for an account with all rights of Anna", async () => {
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
