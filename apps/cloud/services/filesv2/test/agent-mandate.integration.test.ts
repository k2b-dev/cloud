// What an agent does in Files under its mandate. A transfer link goes on without the call that made it, so every part of a
// transfer asks again who the agent is, what it may do, and how much the sign-in allowed from which the order came.

import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CapabilityRegistryEntry, CapabilityStream, SignInLimit } from "@k2b/cloud/contracts";
import { type AuthContext, auth, type Principal, type RequestActor, requireInvocation } from "@k2b/cloud/server";
import { accounts, coreSettings, secrets, serviceAccountCredentials } from "@k2b/cloud/services";
import { Filegate } from "@k2b/filegate";
import { Hono } from "hono";
import { z } from "zod";
import {
  compileCapabilities,
  invokeCompiledCapability,
  serializeCapabilityProviderResult,
} from "../../../../../packages/cloud/src/_internal/capabilities";
import { invokeCapabilityStream } from "../../../../../packages/cloud/src/_internal/capability-streams";
import * as registry from "../../../../../packages/cloud/src/_internal/registry";
import { resumeAgentMandates } from "../../../../../packages/cloud/src/ai/agents/agent-mandates";
import {
  type CapabilityDispatchParams,
  dispatchCapability,
  type MandatedCapabilityAuthority,
} from "../../../../../packages/cloud/src/api/capabilities";
import { dispatchCapabilityStream } from "../../../../../packages/cloud/src/api/capability-streams";
import { capabilityViewLevel } from "../../../../../packages/cloud/src/contracts/capability-view-level";
import { authorizeResourceEvent, subscribeResourceEvent } from "../../../../../packages/cloud/src/services/app-events/resources";
import { mandateOf, prepareAgents } from "../../../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { filesCapabilities } from "../src/capabilities";
import { entryRef } from "../src/data/references";
import { capabilityCall } from "../src/files-call";
import { migrate } from "../src/migrate";
import { publicApi } from "../src/public";
import { filesService as service } from "../src/service";
import { activityFilegate } from "./activity-filegate";
import { testCall } from "./files-call";
import { assertPrivateDatabase } from "./private-database";

const FILES = "filesv2";
useTestAppRegistry(["core", FILES]);

const TEXT = "what is in the file";

suiteFor(
  "database",
  "nats",
  "valkey",
)("an agent in Files under its mandate", () => {
  const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  const agents = prepareAgents();
  type Agent = Awaited<ReturnType<typeof agents.addPersonal>>;
  const prefix = `agent-mandate-${crypto.randomUUID()}`;
  let gateway: Awaited<ReturnType<typeof activityFilegate>> | undefined;
  let client: Filegate | undefined;
  let admin: Extract<RequestActor, { kind: "user" }>;
  let start: Date;
  /** Every test starts at the same moment and moves the clock itself. */
  const later = (seconds: number) => setSystemTime(new Date(start.getTime() + seconds * 1_000));

  const compiled = compileCapabilities(FILES, filesCapabilities);
  const entry: CapabilityRegistryEntry = {
    appId: FILES,
    appName: "Files",
    appIcon: "ti ti-folder",
    appDescription: "Fixture",
    endpoint: `http://${FILES}.test/api/_internal/capabilities/v1`,
    manifest: compiled.manifest,
  };
  const provider = async (appId: string) => (appId === FILES ? entry : null);

  /** Files as it answers the calls that Core signs. */
  let inside: ((context: CapabilityExecutionContext) => Promise<unknown>) | undefined;
  let lastCall: string | undefined;
  const contextOf = (authority: ReturnType<typeof auth.getAuthority>, request: Request): CapabilityExecutionContext => ({
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: authority.actor.kind === "user" ? authority.actor.user : authority.actor.delegatedUser,
    locale: "en",
    requestId: crypto.randomUUID(),
    origin: "app",
    signal: request.signal,
  });
  const invoked = requireInvocation((c) => {
    const operation = compiled.queries.get(c.req.param("id") ?? "");
    return operation
      ? { targetAppId: FILES, operation: `capability.query:${operation.manifest.localId}`, schemaHash: operation.manifest.schemaHash }
      : null;
  });
  const application = new Hono<AuthContext>()
    .post("/api/_internal/capabilities/v1/queries/:id", auth.readOnly, invoked, async (c) => {
      lastCall = c.req.header("authorization");
      const context = contextOf(auth.getAuthority(c), c.req.raw);
      await inside?.(context);
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: c.req.param("id"),
        ...z.object({ input: z.unknown() }).parse(await c.req.json()),
        expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
        context,
      });
      const { body, status } = serializeCapabilityProviderResult(result, { viewLevel: capabilityViewLevel(c.req.raw.headers) });
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    })
    .post("/api/_internal/capabilities/v1/streams/queries/:id/:verb", auth.readOnly, invoked, async (c) =>
      invokeCapabilityStream({
        compiled,
        kind: "queries",
        localId: c.req.param("id"),
        verb: c.req.param("verb"),
        request: c.req.raw,
        context: contextOf(auth.getAuthority(c), c.req.raw),
      }),
    );
  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: provider,
    // Core opens only pages that lie under a route of the application.
    getApp: async () => ({
      id: FILES,
      name: entry.appName,
      icon: entry.appIcon,
      description: entry.appDescription,
      baseUrl: `http://${FILES}.test`,
      routes: [`/app/${FILES}`, `/api/${FILES}`],
    }),
    fetch: async (url, init) => application.fetch(new Request(url, init)),
  };
  const decision = { level: "auto", reason: "query" } as const;
  const underMandate = async (agent: Agent): Promise<MandatedCapabilityAuthority> => {
    const mandate = await mandateOf(agent.accountId);
    if (!mandate) throw new Error("The agent has no mandate");
    return { mandateId: mandate.mandate_id, mandateRevision: mandate.mandate_revision, ownerAppId: "core" };
  };
  const call = (mandate: MandatedCapabilityAuthority, capabilityId: string, id: string) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "app",
      appId: FILES,
      capabilityId,
      input: { id },
      mandate,
      agentDecision: decision,
      dependencies,
    });

  const files = new Hono().route("/share/filesv2", publicApi);
  /** One part of a transfer. Every request comes from another address, so no limit for an address counts here. */
  const part = (url: string, { headers, ...init }: { method?: string; body?: BodyInit; headers?: Record<string, string> } = {}) =>
    files.request(url, { ...init, headers: { ...headers, "x-real-ip": uniqueCallerAddress() } });
  const put = (url: string, segment: number, body: BodyInit) => part(`${url}?segment=${segment}`, { method: "PUT", body });
  const bytes = (url: string, range: string) => part(url, { headers: { range: `bytes=${range}` } });

  type Storage = { id: string; baseId: string; grantId: string; file: string };
  /** A personal agent reaches what its person reaches. A shared agent gets its own share. */
  const receiverOf = (agent: Agent): Principal =>
    agent.ownerUserId ? { type: "user", userId: agent.ownerUserId } : { type: "service_account", serviceAccountId: agent.accountId };
  /** A storage of the organization with one file, shared with the person of a personal agent, or with a shared agent. */
  const share = async (agent: Agent, permission: "read" | "write" = "write"): Promise<Storage> => {
    const owner = valueOf(
      await serviceAccountCredentials.createServiceAccountWithKey({
        owner: { type: "organization", actor: admin.user },
        name: `Storage ${crypto.randomUUID()}`,
      }),
    ).credential.serviceAccountId;
    const { id, baseId } = await service.createMachineStorage(testCall(admin), { ownerId: owner, area: "cloud" });
    const principal = { type: "user" as const, userId: admin.user.id };
    await service.grantStorage(testCall(admin), id, { path: "", principal, permission: "write" });
    const session = await service.upload(testCall(admin), {
      baseId,
      path: "report.txt",
      size: TEXT.length,
      onConflict: "error",
      idempotencyKey: crypto.randomUUID(),
    });
    expect((await put(session.url!, 0, TEXT)).status).toBe(200);
    await service.commitUpload(testCall(admin), { baseId, id: session.id });
    const grant = await service.grantStorage(testCall(admin), id, { path: "", principal: receiverOf(agent), permission });
    return { id, baseId, grantId: grant.id, file: await entryRef(baseId, { path: "report.txt" }) };
  };
  const addAgent = async () => {
    const person = await agents.addPerson("Anna Berger");
    // Not the default one, so it can be deleted.
    await agents.addPersonal(person);
    return agents.addPersonal(person);
  };
  /** Does something in Files while it handles a signed call of the agent. */
  const during = async <T>(mandate: MandatedCapabilityAuthority, id: string, run: (context: CapabilityExecutionContext) => Promise<T>) => {
    const results: T[] = [];
    inside = async (context) => results.push(await run(context));
    const response = await call(mandate, "entry.read", id).finally(() => {
      inside = undefined;
    });
    expect({ status: response.status, ran: results.length }).toEqual({ status: 200, ran: 1 });
    return results[0]!;
  };
  const openUpload = (mandate: MandatedCapabilityAuthority, storage: Storage, size: number) =>
    during(mandate, storage.file, async (context) => {
      const session = await service.upload(capabilityCall(context), {
        baseId: storage.baseId,
        path: "letter.txt",
        size,
        onConflict: "error",
        idempotencyKey: crypto.randomUUID(),
      });
      if (!session.url) throw new Error("No link for the upload");
      return { ...session, url: session.url };
    });
  const openDownload = async (mandate: MandatedCapabilityAuthority, storage: Storage) => {
    const response = await call(mandate, "content.download", storage.file);
    expect(response.status).toBe(200);
    return z.object({ data: z.object({ url: z.string() }) }).parse(await response.json()).data.url;
  };
  const openArchive = (mandate: MandatedCapabilityAuthority, storage: Storage) =>
    during(mandate, storage.file, (context) => service.bundle(capabilityCall(context), { baseId: storage.baseId, paths: ["report.txt"] }));
  const unpack = ({ url, manifest }: Awaited<ReturnType<typeof openArchive>>) =>
    part(url, { method: "POST", body: new URLSearchParams({ manifest }) });

  const LinkSchema = z.looseObject({ mandate: z.looseObject({ signInLimit: z.unknown().optional() }) });
  const digestOf = (url: string) => new Bun.CryptoHasher("sha256").update(new URL(url).pathname.split("/").at(-1)!).digest("hex");
  /** What Files stored with a link. */
  const readLink = async (url: string) => {
    const [row] = await sql<{ payload: string }[]>`SELECT payload FROM filesv2.transfer_tickets WHERE digest = ${digestOf(url)}`;
    return LinkSchema.parse(await secrets.decrypt(row!.payload));
  };
  const storeLimit = async (url: string, signInLimit: SignInLimit | undefined) => {
    const { mandate, ...link } = await readLink(url);
    const { signInLimit: _before, ...rest } = mandate;
    const payload = await secrets.encrypt({ ...link, mandate: signInLimit ? { ...rest, signInLimit } : rest });
    await sql`UPDATE filesv2.transfer_tickets SET payload = ${payload} WHERE digest = ${digestOf(url)}`;
  };

  beforeAll(async () => {
    await assertPrivateDatabase();
    await migrate();
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, admin, display_name)
      VALUES ('files-agent-admin', 'local', 'user', true, 'Fixture administrator') RETURNING id`;
    const user = await accounts.users.get({ id: row!.id });
    if (!user) throw new Error("Missing administrator");
    admin = { kind: "user", user };
    await coreSettings.set("app.url", "http://files.test");
    gateway = await activityFilegate();
    client = new Filegate({ baseUrl: gateway.url, token: gateway.token, transferBaseUrl: gateway.url });
    await client.root("cloud").mkdir(prefix, { ownership: { dirMode: "0700" } });
    const places = { prefix, homes: "users", groups: "groups", archive: "archive", autoCreate: false };
    await service.saveConfiguration(testCall(admin), {
      url: gateway.url,
      token: gateway.token,
      activityRetentionDays: 365,
      cloud: { enabled: true, root: "cloud", ...places, autoArchive: true },
      freeipa: { enabled: false, root: "freeipa", ...places },
      collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
    });
  }, 60_000);
  beforeEach(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT now() AS now`;
    start = clock!.now;
    later(0);
  });
  afterEach(async () => {
    setSystemTime();
    await agents.cleanUp();
  });
  afterAll(async () => {
    setSystemTime();
    await client
      ?.root("cloud")
      .remove(prefix, true)
      .catch(() => undefined);
    await gateway?.stop();
  });

  test("an upload in parts and a download go on after the call that made their links has ended", async () => {
    const agent = await addAgent();
    const storage = await share(agent);
    const mandate = await underMandate(agent);
    const content = new Uint8Array(8 * 1024 * 1024 + 17).map((_, index) => index % 251);
    const session = await openUpload(mandate, storage, content.length);
    expect(content.length).toBeGreaterThan(session.chunkSize);
    const url = await openDownload(mandate, storage);
    const repeated = () =>
      application.request("/api/_internal/capabilities/v1/queries/content.download", {
        method: "POST",
        headers: {
          authorization: lastCall!,
          "content-type": "application/json",
          "x-cloud-capability-schema-hash": compiled.queries.get("content.download")!.manifest.schemaHash,
        },
        body: JSON.stringify({ input: { id: storage.file } }),
      });
    expect((await repeated()).status).toBe(200);
    expect((await put(session.url, 0, content.slice(0, session.chunkSize))).status).toBe(200);
    expect(await (await bytes(url, "0-3")).text()).toBe(TEXT.slice(0, 4));

    // A call lasts 30 seconds, and the clocks of two machines may differ by 2 more.
    later(40);
    expect((await repeated()).status).toBe(401);
    expect((await put(session.url, 1, content.slice(session.chunkSize))).status).toBe(200);
    const rest = await bytes(url, "4-");
    expect({ status: rest.status, text: await rest.text() }).toEqual({ status: 206, text: TEXT.slice(4) });
    const saved = await during(mandate, storage.file, (context) =>
      service.commitUpload(capabilityCall(context), { baseId: storage.baseId, id: session.id }),
    );
    expect(saved.entry).toMatchObject({ path: "letter.txt", size: content.length });
  }, 60_000);

  const person = (agent: Agent, status: "active" | "locked") =>
    sql`UPDATE auth.users SET status = ${status} WHERE id = ${agent.ownerUserId}::uuid`.execute();
  /** Changes the mandate and nothing else. The database refuses it from everybody who does not say that they know it. */
  const mandateAlone = (agent: Agent, state: "active" | "paused") =>
    sql.begin(async (tx) => {
      await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
      const changed = await tx`UPDATE auth.mandates SET state = ${state}, revision = revision + 1, updated_at = now()
        WHERE subject_service_account_id = ${agent.accountId}::uuid AND state <> ${state} RETURNING id`;
      const [left] = await tx<{ status: string }[]>`SELECT account.status FROM ai.agents agent
        JOIN auth.service_accounts account ON account.id = agent.account_id WHERE agent.id = ${agent.id}::uuid`;
      expect({ changed: changed.length, account: left?.status }).toEqual({ changed: 1, account: "active" });
    });
  type Ends = Record<string, (agent: Agent, storage: Storage) => Promise<unknown>>;
  const endsOfPerson: Ends = {
    "its mandate has stopped": (agent) => person(agent, "locked"),
    "its mandate stopped and went on, so it has a new revision": async (agent, storage) => {
      await person(agent, "locked");
      await person(agent, "active");
      await resumeAgentMandates(agent.ownerUserId!);
      expect((await call(await underMandate(agent), "entry.read", storage.file)).status).toBe(200);
    },
  };
  // Nobody owns a shared agent, so nothing about a person stops its mandate. The mandate itself can still end.
  const endsOfMandate: Ends = {
    "its mandate has stopped, and the agent stays": async (agent, storage) => {
      await mandateAlone(agent, "paused");
      expect((await call(await underMandate(agent), "entry.read", storage.file)).status).toBe(403);
    },
    "its mandate stopped and went on, and the agent stays": async (agent, storage) => {
      await mandateAlone(agent, "paused");
      await mandateAlone(agent, "active");
      expect((await call(await underMandate(agent), "entry.read", storage.file)).status).toBe(200);
    },
  };
  const endsOfEvery: Ends = {
    "it was deleted": (agent) => sql`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`.execute(),
    "its account was disabled": (agent) =>
      sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${agent.accountId}::uuid`.execute(),
    "its access to the storage was taken away": (_agent, storage) => service.revokeStorage(testCall(admin), storage.id, storage.grantId),
  };

  const addShared = () => agents.addTeam();
  const ended = [
    ...Object.entries({ ...endsOfPerson, ...endsOfEvery }).map(([what, end]) => ({ sort: "personal", what, end, add: addAgent })),
    ...Object.entries({ ...endsOfMandate, ...endsOfEvery }).map(([what, end]) => ({ sort: "shared", what, end, add: addShared })),
  ];
  for (const { sort, what, end, add } of ended)
    test(`the next part of a transfer is refused after the ${sort} agent ended: ${what}`, async () => {
      const agent = await add();
      const storage = await share(agent);
      const mandate = await underMandate(agent);
      const content = new Uint8Array(8 * 1024 * 1024 + 17);
      const session = await openUpload(mandate, storage, content.length);
      const url = await openDownload(mandate, storage);
      expect((await put(session.url, 0, content.slice(0, session.chunkSize))).status).toBe(200);
      expect((await bytes(url, "0-3")).status).toBe(206);
      const archive = await openArchive(mandate, storage);
      expect((await unpack(archive)).status).toBe(200);
      await end(agent, storage);
      expect((await put(session.url, 1, content.slice(session.chunkSize))).status).toBe(403);
      expect((await bytes(url, "4-")).status).toBe(403);
      expect((await unpack(archive)).status).toBe(403);
    }, 60_000);

  const signIns = (["oauth", "api_key"] as const).flatMap((kind) => [
    { kind, sort: "personal", add: addAgent },
    { kind, sort: "shared", add: addShared },
  ]);
  for (const { kind, sort, add } of signIns)
    test(`${kind}, ${sort} agent: the limit of the sign-in from which the order came counts for every part of a transfer`, async () => {
      const agent = await add();
      const storage = await share(agent);
      const mandate = await underMandate(agent);
      const limited = (...scopes: string[]): MandatedCapabilityAuthority => ({ ...mandate, signInLimit: { kind, scopes } });

      // With "read" alone a file can be opened, and nothing can be written.
      const url = await openDownload(limited("read"), storage);
      expect((await readLink(url)).mandate.signInLimit).toEqual({ kind, scopes: ["read"] });
      expect((await bytes(url, "0-3")).status).toBe(206);
      await during(limited("read"), storage.file, async (context) => {
        await expect(
          service.upload(capabilityCall(context), {
            baseId: storage.baseId,
            path: "letter.txt",
            size: 3,
            onConflict: "error",
            idempotencyKey: crypto.randomUUID(),
          }),
        ).rejects.toMatchObject({ status: 403 });
      });
      expect((await call(limited("openid"), "content.download", storage.file)).status).toBe(403);
      const archive = await openArchive(limited("read"), storage);
      expect((await readLink(archive.url)).mandate.signInLimit).toEqual({ kind, scopes: ["read"] });
      expect((await unpack(archive)).status).toBe(200);

      // Files reads the stored limit for every part: with a smaller one the same links stop, with the first one they go on.
      const session = await openUpload(limited("read", "write"), storage, 3);
      expect((await readLink(session.url)).mandate.signInLimit).toEqual({ kind, scopes: ["read", "write"] });
      await storeLimit(session.url, { kind, scopes: ["read"] });
      expect((await put(session.url, 0, "abc")).status).toBe(403);
      await storeLimit(url, { kind, scopes: ["openid"] });
      expect((await bytes(url, "4-")).status).toBe(403);
      await storeLimit(archive.url, { kind, scopes: ["openid"] });
      expect((await unpack(archive)).status).toBe(403);
      await storeLimit(session.url, { kind, scopes: ["read", "write"] });
      expect((await put(session.url, 0, "abc")).status).toBe(200);
    }, 60_000);

  test("a link from before Files stored the limit opens what it opened before, and nothing more", async () => {
    const agent = await addAgent();
    const storage = await share(agent);
    const mandate = await underMandate(agent);
    const url = await openDownload(mandate, storage);
    await storeLimit(url, undefined);
    expect(Object.keys((await readLink(url)).mandate).toSorted()).toEqual(["mandateId", "mandateRevision"]);
    expect(await (await bytes(url, "0-")).text()).toBe(TEXT);
    // It stays a link for reading this one file, and ends with the mandate that it names.
    expect((await put(url, 0, "abc")).status).toBe(403);
    await sql`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`;
    expect((await bytes(url, "0-")).status).toBe(403);
  }, 60_000);

  /** The four ways in which an agent reaches a place under its mandate. */
  const ways: Record<string, (agent: Agent, mandate: MandatedCapabilityAuthority, id: string) => Promise<boolean>> = {
    "a call to an app": async (_agent, mandate, id) => (await call(mandate, "entry.read", id)).status === 200,
    "the check of a place": async (agent, _mandate, id) => {
      const principal = { type: "service_account" as const, serviceAccountId: agent.accountId };
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "entry.readable",
        input: { id, principals: [principal] },
        expectedSchemaHash: compiled.queries.get("entry.readable")!.manifest.schemaHash,
        context: {
          actor: { kind: "app", appId: "core" },
          accessSubject: { type: "none" },
          user: null,
          locale: "en",
          requestId: crypto.randomUUID(),
          origin: "app",
          signal: new AbortController().signal,
        },
      });
      if (!result.ok) throw new Error(result.error.message);
      return z.object({ readable: z.array(z.unknown()) }).parse(result.data.data).readable.length === 1;
    },
    "an event at the place": async (_agent, mandate, id) => {
      const place = { type: `${FILES}.entry`, id };
      const binding = {
        consumer: "fixture",
        key: crypto.randomUUID(),
        revision: "v1",
        mandateId: mandate.mandateId,
        mandateRevision: mandate.mandateRevision,
        mandateOwnerAppId: "core",
        place,
      };
      const envelope = {
        id: crypto.randomUUID(),
        type: `${FILES}.entry.replaced`,
        source: FILES,
        version: 1,
        time: new Date().toISOString(),
        subject: place,
        place,
        data: {},
      };
      const subscription = await sql.begin((tx) => subscribeResourceEvent(tx, { appId: "core", type: envelope.type, version: 1, binding }));
      await sql`INSERT INTO events.app_events (id, type, version, source, subject_key, envelope, state)
        VALUES (${envelope.id}::uuid, ${envelope.type}, 1, ${FILES}, ${id}, ${JSON.stringify(envelope)}::text::jsonb, 'accepted')`;
      await sql`INSERT INTO events.app_deliveries (id, subscription_id, event_id, subject_key, claimed_until)
        VALUES (gen_random_uuid(), ${subscription}, ${envelope.id}::uuid, ${id}, now() + interval '1 minute')`;
      const real = globalThis.fetch;
      const lookup = spyOn(registry, "getCapability").mockImplementation(provider);
      const send = spyOn(globalThis, "fetch").mockImplementation((async (url: string | URL | Request, init?: RequestInit) =>
        String(url).startsWith(`http://${FILES}.test`) ? application.fetch(new Request(url, init)) : real(url, init)) as typeof fetch);
      try {
        return await authorizeResourceEvent("core", binding, envelope);
      } finally {
        send.mockRestore();
        lookup.mockRestore();
      }
    },
    "the download of a file": async (_agent, mandate, id) => {
      const offer = await call(mandate, "content.read", id);
      const link = await call(mandate, "content.download", id);
      expect(link.status).toBe(offer.status);
      if (offer.status !== 200) return false;
      const { stream } = z.object({ stream: z.custom<CapabilityStream>((value) => !!value) }).parse(await offer.json());
      const response = await dispatchCapabilityStream(
        new Request("http://core.test/streams/read", { method: "POST", headers: { "x-cloud-stream-id": stream.id } }),
        null,
        "read",
        { ...dependencies, agent: { mandate, decision } },
      );
      return (await response.text()) === TEXT;
    },
  };
  const reaches = async (agent: Agent, id: string) => {
    const mandate = await underMandate(agent);
    const result: Record<string, boolean> = {};
    for (const [way, go] of Object.entries(ways)) result[way] = await go(agent, mandate, id);
    return result;
  };
  const every = (value: boolean) => Object.fromEntries(Object.keys(ways).map((way) => [way, value]));

  test("a personal agent reaches a file of its person in all four ways", async () => {
    const agent = await addAgent();
    const storage = await share(agent);
    expect(await reaches(agent, storage.file)).toEqual(every(true));
    await service.revokeStorage(testCall(admin), storage.id, storage.grantId);
    expect(await reaches(agent, storage.file)).toEqual(every(false));
  }, 60_000);

  for (const kind of ["addTeam", "addPrivateChats"] as const)
    test(`${kind}: a shared agent reaches only the storage that was shared with it, in all four ways, until the share ends`, async () => {
      const agent = await agents[kind]();
      const storage = await share(agent);
      const ofAnother = await share(await agents[kind]());
      expect(await reaches(agent, storage.file)).toEqual(every(true));
      expect(await reaches(agent, ofAnother.file)).toEqual(every(false));
      await service.revokeStorage(testCall(admin), storage.id, storage.grantId);
      expect(await reaches(agent, storage.file)).toEqual(every(false));
    }, 60_000);

  test("a shared agent packs an archive only from a storage that was shared with it", async () => {
    const agent = await agents.addTeam();
    const storage = await share(agent, "read");
    const ofAnother = await share(await agents.addTeam());
    const mandate = await underMandate(agent);
    const response = await unpack(await openArchive(mandate, storage));
    expect(response.status).toBe(200);
    // A ZIP file holds the names of its files as plain text.
    expect(Buffer.from(await response.arrayBuffer()).includes("report.txt")).toBe(true);
    await during(mandate, storage.file, async (context) => {
      await expect(service.bundle(capabilityCall(context), { baseId: ofAnother.baseId, paths: ["report.txt"] })).rejects.toMatchObject({
        status: 404,
      });
    });
  }, 60_000);

  test("a shared agent that may only read downloads through a link and uploads nothing until somebody lets it edit", async () => {
    const agent = await agents.addTeam();
    const storage = await share(agent, "read");
    const mandate = await underMandate(agent);
    const url = await openDownload(mandate, storage);
    expect(await (await bytes(url, "0-")).text()).toBe(TEXT);
    await during(mandate, storage.file, async (context) => {
      await expect(
        service.upload(capabilityCall(context), {
          baseId: storage.baseId,
          path: "letter.txt",
          size: 3,
          onConflict: "error",
          idempotencyKey: crypto.randomUUID(),
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
    const raised = await service.grantStorage(testCall(admin), storage.id, { path: "", principal: receiverOf(agent), permission: "write" });
    expect(raised.id).toBe(storage.grantId);
    const session = await openUpload(mandate, storage, 3);
    expect((await put(session.url, 0, "abc")).status).toBe(200);
    // "Read, write and share" would let it give the files to everybody.
    await expect(
      service.grantStorage(testCall(admin), storage.id, { path: "", principal: receiverOf(agent), permission: "admin" }),
    ).rejects.toMatchObject({ code: "grant_refused", status: 400 });
  }, 60_000);
});
