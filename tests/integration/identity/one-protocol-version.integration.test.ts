// Core works only with applications that have its own protocol versions. The application here is a real one in a process of its own. It
// starts with the package of this repository, then with the last published package of the release before, and then again with
// the package of this repository. Core runs all the time.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import identityInvocationRoutes from "../../../apps/cloud/services/core/src/api/identity-invocation";
import {
  appRegistry,
  getApp,
  getCapability,
  listApps,
  listCapabilities,
  listWidgets,
} from "../../../packages/cloud/src/_internal/registry";
import { assessRuntimeCompatibility } from "../../../packages/cloud/src/_internal/runtime-compatibility";
import { buildAiCapabilityAppCatalog } from "../../../packages/cloud/src/ai/capabilities";
import { createCapabilityRoutes, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { createMcpRoutes } from "../../../packages/cloud/src/api/mcp";
import { createSearchRoutes } from "../../../packages/cloud/src/api/search";
import { createWidgetRoutes } from "../../../packages/cloud/src/api/widgets";
import { getCapabilityCatalogApp } from "../../../packages/cloud/src/capabilities/server";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import type { AppEventEnvelope } from "../../../packages/cloud/src/contracts/app-events";
import { CAPABILITY_PROTOCOL_VERSION } from "../../../packages/cloud/src/contracts/capability-calls";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess } from "../../../packages/cloud/src/server";
import { appEventBroker, registerResourceEventConsumer, subscribeResourceEvent } from "../../../packages/cloud/src/services/app-events";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../../../packages/cloud/src/services/identity/constants";
import { invocationAuthorityFromMandate } from "../../../packages/cloud/src/services/identity/invocation-mandate";
import { signInvocationToken } from "../../../packages/cloud/src/services/identity/invocation-token";
import { nestedInvocationLeases } from "../../../packages/cloud/src/services/identity/nested-invocation";
import { mandates } from "../../../packages/cloud/src/services/mandates";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("one_protocol_version");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const APP = "previousapp";
/** An application of today that calls the other one and waits for its events. */
const CALLER = "callerapp";
const FIXTURE = join(import.meta.dir, "../../fixtures/previous-app");
const CLOUD = join(import.meta.dir, "../../../packages/cloud");
const UPDATE = { status: 503, code: "APP_UPDATE_REQUIRED" };

const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const answerOf = async (response: Response) => {
  const text = await response.text();
  const body = z
    .object({ code: z.string().optional(), message: z.string().optional() })
    .loose()
    .safeParse(text.startsWith("{") ? JSON.parse(text) : {});
  return { status: response.status, code: body.data?.code, message: body.data?.message, text };
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("an application and Core with different protocol versions", () => {
  const folders = { current: "", previous: "" };
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let base = "";
  let logs = "";

  const register = (id: string) =>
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
        platformPermissions: ["resources:readers"],
        invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      },
    });
  const stop = async () => {
    child?.kill("SIGTERM");
    await child?.exited;
    child = undefined;
  };
  /** Starts the application and waits until Core sees this version of it. */
  const start = async (version: "current" | "previous") => {
    await stop();
    const reservation = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = reservation.port;
    await reservation.stop(true);
    base = `http://127.0.0.1:${port}`;
    const protocolVersion = version === "current" ? CAPABILITY_PROTOCOL_VERSION : CAPABILITY_PROTOCOL_VERSION - 1;
    const started = Bun.spawn([process.execPath, "--no-env-file", "src/main.ts", String(port), String(protocolVersion)], {
      cwd: folders[version],
      env: { ...process.env, NODE_ENV: "test", BUN_OPTIONS: "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    child = started;
    logs = "";
    for (const stream of [started.stdout, started.stderr])
      void (async () => {
        for await (const chunk of stream) logs = (logs + new TextDecoder().decode(chunk)).slice(-4_000);
      })();
    const deadline = Date.now() + 60_000;
    while (true) {
      if (started.exitCode !== null) throw new Error(`The application ended:\n${logs}`);
      const entry = await getApp(APP);
      const answers = await fetch(`${base}/api/${APP}/about`).catch(() => null);
      const registered = entry?.baseUrl === base && entry.capabilities?.protocolVersion === protocolVersion;
      // The application and its capabilities are two entries, and the second one can show later.
      const offers = version === "previous" || (await getCapability(APP))?.endpoint.startsWith(base);
      if (registered && offers && answers?.ok) break;
      if (Date.now() > deadline) throw new Error(`The application did not start in time:\n${logs}`);
      await Bun.sleep(50);
    }
  };

  const core = new Hono()
    .route("/api", createCapabilityRoutes())
    .route("/api", createMcpRoutes({ getAppUrl: async () => "http://core.test" }))
    .route("/api", createSearchRoutes())
    .route("/api", createWidgetRoutes())
    .route("/identity", identityInvocationRoutes);
  let token = "";
  const as = (locale = "en") => ({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-cloud-locale": locale,
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    core.request(`http://core.test${path}`, { method: "POST", headers: { ...as(), ...headers }, body: JSON.stringify(body) });
  const mcp = async (method: string, params: unknown) =>
    (
      await post(
        "/api/mcp/v1",
        { jsonrpc: "2.0", id: 1, method, params },
        { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      )
    ).text();
  const calls = async (name?: string) => {
    const rows = await sql<{ name: string }[]>`SELECT name FROM previousapp.calls`;
    return rows.filter((row) => !name || row.name === name).length;
  };

  let anna = "";
  const workload = { [APP]: "", [CALLER]: "" };
  let mandate: Awaited<ReturnType<typeof mandates.get>> = null;
  const currentMandate = () => {
    if (!mandate) throw new Error("The mandate is missing");
    return mandate;
  };

  beforeAll(async () => {
    const install = async (cwd: string) => {
      const { PATH, HOME, TMPDIR, BUN_INSTALL_CACHE_DIR } = process.env;
      const running = Bun.spawn([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts"], {
        cwd,
        env: { PATH, HOME, TMPDIR, BUN_INSTALL_CACHE_DIR },
        stdout: "ignore",
        stderr: "pipe",
      });
      const problem = await new Response(running.stderr).text();
      if ((await running.exited) !== 0) throw new Error(problem);
    };
    // Each version in a folder of its own, so that nothing else gets into the process.
    folders.previous = await mkdtemp(join(tmpdir(), "previous-app-"));
    await cp(FIXTURE, folders.previous, { recursive: true });
    await install(folders.previous);
    folders.current = await mkdtemp(join(tmpdir(), "current-app-"));
    await cp(join(FIXTURE, "src"), join(folders.current, "src"), { recursive: true });
    await mkdir(join(folders.current, "node_modules/@k2b"), { recursive: true });
    await symlink(CLOUD, join(folders.current, "node_modules/@k2b/cloud"));
    for (const name of ["hono", "zod", "reflect-metadata"]) {
      const main = await realpath(Bun.resolveSync(name, CLOUD));
      const inside = `/node_modules/${name}/`;
      await symlink(main.slice(0, main.lastIndexOf(inside) + inside.length - 1), join(folders.current, "node_modules", name));
    }

    await sql`CREATE SCHEMA previousapp`.simple();
    await sql`CREATE TABLE previousapp.boxes (id text PRIMARY KEY, title text NOT NULL)`.simple();
    await sql`CREATE TABLE previousapp.calls (name text NOT NULL)`.simple();
    await sql`CREATE TABLE previousapp.renames (key text PRIMARY KEY)`.simple();
    await sql`CREATE TABLE previousapp.box_access (
      box text NOT NULL, access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`.simple();
    await sql`INSERT INTO previousapp.boxes VALUES ('one', 'First name')`;
    await register("core");
    await register(CALLER);

    const [person] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES ('anna', 'local', 'user', 'Anna Example') RETURNING id`;
    anna = person?.id ?? "";
    const entry = valueOf(await createAccess({ principal: { type: "user", userId: anna }, permission: "admin" }));
    await sql`INSERT INTO previousapp.box_access VALUES ('one', ${entry.id}::uuid)`;
    const key = async (serviceAccountId: string, scopes: string[]) =>
      valueOf(await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes })).token;
    token = await key(valueOf(await serviceAccounts.createUserDelegated({ name: "Terminal", delegatedUserId: anna })).id, [
      "read",
      "write",
    ]);
    for (const appId of [APP, CALLER] as const) {
      const account = valueOf(
        await serviceAccounts.createResourceBound({ name: appId, appId, resourceType: "cloud.app", resourceId: appId }),
      );
      workload[appId] = await key(account.id, ["identity:invoke"]);
    }
    await start("current");
    mandate = valueOf(
      await mandates.create({
        authority: { kind: "interactive", userId: anna },
        subject: { type: "user", id: anna },
        ownerAppId: CALLER,
        workloadType: "callerapp.job",
        workloadId: "one",
        policy: { version: 1, apps: [APP], operations: ["capability.query:box.read"], actions: "deny" },
      }),
    );
  }, 300_000);
  afterAll(async () => {
    await stop();
    for (const folder of Object.values(folders)) if (folder) await rm(folder, { recursive: true, force: true });
  });

  /** Where the capabilities of the application show. */
  const offered = async () => {
    const catalog = await core.request("http://core.test/api/capabilities/v1/catalog", { headers: as() });
    expect(catalog.status).toBe(200);
    const search = await core.request("http://core.test/api/search?q=result", { headers: as() });
    expect(search.status).toBe(200);
    return {
      catalog: (await catalog.text()).includes(`"${APP}"`),
      mcp: (await mcp("tools/list", {})).includes(`${APP}__`),
      search: (await search.text()).includes("Search result"),
      widget: (await listWidgets("en")).some((widget) => widget.appId === APP),
      assistant: buildAiCapabilityAppCatalog(await listCapabilities()).some((app) => app.appId === APP),
    };
  };
  const everywhere = (value: boolean) => ({ catalog: value, mcp: value, search: value, widget: value, assistant: value });

  const KEY = "01890f3e-7b6a-7000-8000-000000000001";
  let stream = "";
  const startedBy = async (parentApp: string, targetApp: string) => {
    const { claims, token: parent } = await signInvocationToken({
      targetAppId: parentApp,
      callingAppId: CALLER,
      operation: "capability.query:box.read",
      schemaHash: null,
      authority: invocationAuthorityFromMandate({
        ...currentMandate(),
        mandateId: currentMandate().id,
        mandateRevision: currentMandate().revision,
      }),
    });
    await nestedInvocationLeases.create(claims, { appId: parentApp, deadline: claims.exp * 1_000, origin: "app" });
    return core.request("http://core.test/identity/invoke-child", {
      method: "POST",
      headers: { authorization: `Bearer ${parent}`, "content-type": "application/json" },
      body: JSON.stringify({ targetApp, capabilityId: "box.read", input: { id: "one" } }),
    });
  };
  const asks = (appId: keyof typeof workload) =>
    core.request("http://core.test/identity/invoke", {
      method: "POST",
      headers: { authorization: `Bearer ${workload[appId]}`, "x-cloud-app-id": appId, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "query",
        targetApp: APP,
        capabilityId: "box.readable",
        input: { id: "one", principals: [{ type: "user", userId: anna }] },
      }),
    });
  /** Every way on which a call reaches the application, or comes from it. */
  const ways: Record<string, () => Response | Promise<Response>> = {
    "a Query over HTTP, as cld sends it": () => post(`/api/capabilities/v1/queries/${APP}/box.read`, { input: { id: "one" } }),
    "a repeated Action": () =>
      post(`/api/capabilities/v1/actions/${APP}/box.rename`, { input: { id: "one", title: "Second name" } }, { "idempotency-key": KEY }),
    "the review of an Action": () =>
      post(`/api/capabilities/v1/actions/${APP}/box.rename/review`, { input: { id: "one", title: "Second name" } }),
    "the rest of a stream": () =>
      core.request("http://core.test/api/capabilities/v1/streams/read", {
        method: "POST",
        headers: { ...as(), "x-cloud-stream-id": stream },
      }),
    "a call that another call started": () => startedBy(CALLER, APP),
    "a call under a mandate": () => {
      const { id: mandateId, revision: mandateRevision } = currentMandate();
      return dispatchCapability({
        request: new Request("http://core.test/capability", { method: "POST" }),
        kind: "queries",
        origin: "app",
        appId: APP,
        capabilityId: "box.read",
        input: { id: "one" },
        mandate: { mandateId, mandateRevision, ownerAppId: CALLER },
      });
    },
    "the question of another application who may read": () => asks(CALLER),
    "a question from the application itself": () => asks(APP),
  };
  const CONSUMER = "one-protocol-version";
  const received: string[] = [];
  let forget = () => {};
  beforeAll(() => {
    forget = registerResourceEventConsumer(CONSUMER, async (_binding, envelope) => {
      received.push(envelope.id);
    });
  });
  afterAll(() => forget());
  const event = (): AppEventEnvelope => ({
    id: crypto.randomUUID(),
    type: `${APP}.box.renamed`,
    version: 1,
    source: APP,
    time: new Date().toISOString(),
    subject: { type: `${APP}.box`, id: "one" },
    place: { type: `${APP}.box`, id: "one" },
    data: {},
  });
  let sequence = 0;
  const publish = async () => {
    const envelope = event();
    await appEventBroker.accept(envelope, ++sequence, 1);
    return envelope.id;
  };
  const deliver = async () => {
    await sql`UPDATE events.app_deliveries SET next_attempt_at = '2000-01-01T00:00:00Z' WHERE state = 'retrying'`;
    await appEventBroker.work();
  };
  const delivery = async (eventId: string) => {
    const [row] = await sql<{ state: string; attempts: number }[]>`SELECT state, attempts FROM events.app_deliveries
      WHERE event_id = ${eventId}::uuid`;
    return row && { ...row };
  };
  /** What people and programs left behind. Nothing of it may change because the application is too old. */
  const stored = async () => ({
    mandate: await mandates.get(currentMandate().id),
    subscriptions: [...(await sql`SELECT id, state, reason FROM events.app_subscriptions ORDER BY id`)],
    access: [...(await sql`SELECT * FROM previousapp.box_access`)],
    accounts: [...(await sql`SELECT id, status FROM auth.service_accounts ORDER BY id`)],
  });
  const outdated = async () =>
    assessRuntimeCompatibility(await listApps())
      .filter((issue) => issue.code === "other-protocol-version")
      .flatMap((issue) => issue.appIds);

  const works = async () => {
    expect(await offered()).toEqual(everywhere(true));
    for (const [name, call] of Object.entries(ways)) {
      const answer = await answerOf(await call());
      expect(answer.status, `${name}: ${answer.text}`).toBe(200);
    }
    expect(await mcp("tools/call", { name: `${APP}__query__box.read`, arguments: { id: "one" } })).toContain("Second name");
    expect(await getCapabilityCatalogApp(APP)).toMatchObject({ ok: true });
    expect(await outdated()).toEqual([]);
  };

  let before: Awaited<ReturnType<typeof stored>>;
  test("with the same protocol versions everything works", async () => {
    const opened = await post(`/api/capabilities/v1/queries/${APP}/box.export`, { input: { id: "one" } });
    stream = z.object({ stream: z.object({ id: z.string() }) }).parse(await opened.json()).stream.id;
    await works();
    const subscription = await subscribeResourceEvent(sql, {
      appId: CALLER,
      type: `${APP}.box.renamed`,
      version: 1,
      binding: {
        consumer: CONSUMER,
        key: "one",
        revision: "1",
        mandateId: currentMandate().id,
        mandateOwnerAppId: CALLER,
        mandateRevision: currentMandate().revision,
        place: { type: `${APP}.box`, id: "one" },
      },
    });
    await sql`UPDATE events.app_subscriptions SET first_seen_at = '2000-01-01T00:00:00Z' WHERE id = ${subscription}`;
    const first = await publish();
    await deliver();
    expect(await delivery(first)).toEqual({ state: "done", attempts: 1 });
    expect(received).toEqual([first]);
    before = await stored();
  }, 60_000);

  let waiting = "";
  test("an application of the release before is offered nowhere, gets no call, and no call of it is accepted", async () => {
    await start("previous");
    const about = z.object({ cloud: z.string(), pid: z.number() }).parse(await (await fetch(`${base}/api/${APP}/about`)).json());
    expect(about.cloud).toStartWith(await realpath(folders.previous));
    expect(about.pid).not.toBe(process.pid);

    const asked = await calls();
    expect(await offered()).toEqual(everywhere(false));
    expect(await getCapability(APP)).toBeNull();
    for (const [name, call] of Object.entries(ways)) expect(await answerOf(await call()), name).toMatchObject(UPDATE);
    // The application starts the call this time: a call of its own, under the invocation that it got.
    expect(await answerOf(await startedBy(APP, CALLER))).toMatchObject(UPDATE);
    expect(await mcp("tools/call", { name: `${APP}__query__box.read`, arguments: { id: "one" } })).toContain(UPDATE.code);
    expect(await getCapabilityCatalogApp(APP)).toMatchObject({ ok: false, error: UPDATE });
    for (const [locale, words] of [
      ["en", "update"],
      ["de", "aktualisiert"],
    ] as const) {
      const answer = await core.request(`http://core.test/api/capabilities/v1/queries/${APP}/box.read`, {
        method: "POST",
        headers: as(locale),
        body: JSON.stringify({ input: { id: "one" } }),
      });
      expect((await answerOf(answer)).message, locale).toContain(words);
    }

    // The event waits. Core asks nobody who may see it, and the delivery loses no attempt.
    waiting = await publish();
    for (let round = 0; round < 10; round++) await deliver();
    expect(await delivery(waiting)).toEqual({ state: "retrying", attempts: 0 });
    expect(received).not.toContain(waiting);

    expect(await calls(), "Nothing has reached the application").toBe(asked);
    expect(await outdated()).toEqual([APP]);
    expect(await stored()).toEqual(before);
  }, 180_000);

  test("its own pages stay reachable", async () => {
    expect((await fetch(`${base}/app/${APP}/one`, { redirect: "manual" })).status).not.toBe(200);
    const page = await fetch(`${base}/app/${APP}/one`, { headers: as() });
    expect([page.status, await page.text()]).toEqual([200, "The page of a box"]);
  });

  test("with a version built for this release everything works again, without a new start of Core", async () => {
    await start("current");
    await works();
    await deliver();
    expect(await delivery(waiting)).toEqual({ state: "done", attempts: 1 });
    expect(received).toContain(waiting);
    // The Action had the same key each time, so it counts once.
    expect(await sql`SELECT key FROM previousapp.renames`).toHaveLength(1);
    expect(await stored()).toEqual(before);
  }, 120_000);
});
