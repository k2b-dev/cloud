import { expect, setSystemTime, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import type { Sync } from "@k2b/sync";
import { z } from "zod";
import { appAccess } from "../contracts/app-access";
import { type CapabilityExecutionContext, type CapabilityStream, defineCapabilities } from "../contracts/capabilities";
import { stubConnections } from "../runtime/connections.test-fixture";
import type { RequestActor } from "../server/middleware/auth";
import { createPermissionContext, defineFactLoader, defineRule, type PermissionContext } from "../server/services/permission-context";
import * as invocationActor from "../services/identity/invocation-actor";
import * as invocationToken from "../services/identity/invocation-token";
import * as linksRuntime from "../services/links/runtime";
import * as capabilityRevisions from "../services/mandates/capability-revisions";
import * as notificationCatalog from "../services/notifications/catalog";
import * as settingsService from "../services/settings";
import * as applicationPackage from "./application-package";
import { compileCapabilities } from "./capabilities";
import { defineApp } from "./define-app";
import { inventory, person } from "./define-app.test-fixture";
import * as heartbeat from "./heartbeat";
import { clearProcessApplicationId } from "./process-identity";
import * as processSync from "./process-sync";
import * as registry from "./registry";
import * as watcher from "./runtime-watcher";

test("generated capability routes hand resolved invocation authority to execute, review and every stream handler", async () => {
  const secretStub = stubConnections({ appSecret: { current: "authority-test-only" } });
  const signals = ["SIGTERM", "SIGINT"] as const;
  const previousListeners = signals.map((signal) => new Set(process.listeners(signal)));
  const unused = (): never => {
    throw new Error("Unexpected transport operation");
  };
  const sync: Sync = {
    ready: async () => {},
    drain: unused,
    health: unused,
    resources: unused,
    controls: unused,
    events: unused,
    topic: unused,
    listTopics: unused,
    queue: unused,
    job: unused,
    ephemeral: unused,
    objectStore: unused,
    mutex: unused,
    pump: unused,
    scheduler: unused,
  };
  const contexts: { handler: string; context: CapabilityExecutionContext; permissions: PermissionContext }[] = [];
  let loads = 0;
  const loader = defineFactLoader({
    name: "capability.entry",
    load: async (_scope, ids) => {
      loads++;
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "capability.entry", loader, decide: () => "read" });
  const capture = async (handler: string, context: CapabilityExecutionContext) => {
    expect(typeof context.query).toBe(handler.startsWith("stream.") ? "undefined" : "function");
    if (!context.authority) throw new Error("Missing capability authority");
    const permissions = createPermissionContext(context.authority, { signal: context.signal });
    const before = loads;
    expect((await permissions.require(rule, "same-target", "read")).ok).toBe(true);
    await permissions.level(rule, "same-target");
    expect(loads - before).toBe(1);
    contexts.push({ handler, context, permissions });
  };
  const capabilities = defineCapabilities({
    protocolVersion: 2,
    queries: {
      read: {
        title: "Read",
        description: "Read an item.",
        input: z.object({}).strict(),
        data: z.object({}).strict(),
        openWorld: false,
        run: async (_input, context) => {
          await capture("query", context);
          return ok({
            data: {},
            view: { version: 1, blocks: [{ kind: "Status", items: [{ tone: "ok", text: "Ready" }] }] },
            widget: { title: "Hall", note: "2 of 3" },
          });
        },
        stream: {
          direction: "read",
          maxBytes: 1,
          read: async (_stream, context) => {
            await capture("stream.read", context);
            return new Response("x");
          },
        },
      },
    },
    actions: {
      update: {
        title: "Update",
        description: "Update an item.",
        input: z.object({}).strict(),
        data: z.object({}).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "none",
        run: async (_input, context) => {
          await capture("action", context);
          return ok({ data: {} });
        },
        review: async (_input, context) => {
          await capture("review", context);
          return ok({ message: "Update item?" });
        },
      },
      upload: {
        title: "Upload",
        description: "Upload an item.",
        input: z.object({}).strict(),
        data: z.object({}).strict(),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        run: async () => ok({ data: {} }),
        stream: {
          direction: "write",
          maxBytes: 1,
          write: async (_stream, body, context) => {
            expect(await new Response(body).text()).toBe("x");
            await capture("stream.write", context);
            return { data: {} };
          },
          status: async (_stream, context) => {
            await capture("stream.status", context);
            return { state: "open" };
          },
          abort: async (_stream, context) => {
            await capture("stream.abort", context);
          },
        },
      },
    },
  });
  const manifest = compileCapabilities(inventory.id, capabilities).manifest;
  const mobileActor: RequestActor = {
    kind: "user",
    user: person,
    sessionKind: "app",
    delegation: { kind: "invocation", callingAppId: "core", credentialKind: "session", invocationId: "authority-test" },
  };
  const scopedActor: RequestActor = {
    kind: "service_account",
    serviceAccount: {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Test",
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-10-20T00:00:00Z",
    },
    delegatedUser: null,
    scopes: ["read", "write", "inventory:read"],
    delegation: { kind: "invocation", callingAppId: "core", credentialKind: "oauth", invocationId: "authority-test" },
  };
  const authorities: invocationActor.ResolvedInvocationAuthority[] = [
    { actor: mobileActor, accessSubject: { type: "user", userId: person.id }, credentialKind: "invocation", scopes: [] },
    {
      actor: scopedActor,
      accessSubject: { type: "service_account", serviceAccountId: scopedActor.serviceAccount.id },
      credentialKind: "invocation",
      scopes: scopedActor.scopes,
    },
  ];
  let resolved = authorities[0]!;
  const candidate = `${Buffer.from(JSON.stringify({ alg: "RS256", kid: "test", typ: "cloud-invocation+jwt" })).toString("base64url")}.e30.signature`;
  const verify = spyOn(invocationToken, "verifyInvocationToken").mockImplementation(async (_token, expectation) => ({
    iss: "https://cloud.example",
    aud: `app:${expectation.targetAppId}`,
    token_use: "invocation",
    sub: resolved.actor.kind === "user" ? resolved.actor.user.id : resolved.actor.serviceAccount.id,
    principal_type: resolved.actor.kind,
    access_subject_type: resolved.accessSubject.type,
    access_subject_id: resolved.accessSubject.type === "user" ? resolved.accessSubject.userId : resolved.accessSubject.serviceAccountId,
    act: { sub: "app:core" },
    credential_kind: resolved.actor.delegation!.credentialKind,
    scopes: resolved.scopes,
    op: expectation.operation,
    schema_hash: expectation.schemaHash,
    ver: 1,
    jti: "33333333-3333-4333-8333-333333333333",
    iat: 100,
    nbf: 100,
    exp: 130,
  }));
  const resolve = spyOn(invocationActor, "resolveInvocationAuthority").mockImplementation(async () => resolved);
  const spies = [
    verify,
    resolve,
    spyOn(settingsService, "get").mockResolvedValue("en"),
    spyOn(settingsService, "loadCache").mockResolvedValue(undefined),
    spyOn(linksRuntime, "startLinksRuntime").mockResolvedValue(async () => {}),
    spyOn(applicationPackage, "registerApplicationPackage").mockResolvedValue(undefined),
    spyOn(capabilityRevisions, "applyCapabilityRevisions").mockResolvedValue({ mandates: 0, codes: 0, activations: 0, lowered: 0 }),
    spyOn(processSync, "startProcessSync").mockImplementation(async () => {
      processSync.bindProcessSync(sync);
      return { sync, stop: async () => processSync.unbindProcessSync() };
    }),
    spyOn(registry, "appRegistry").mockReturnValue({
      ready: unused,
      upsert: unused,
      touch: unused,
      delete: unused,
      snapshot: unused,
      watch: unused,
    }),
    spyOn(registry, "capabilityRegistry").mockReturnValue({
      ready: unused,
      upsert: unused,
      expire: unused,
      touch: unused,
      delete: unused,
      snapshot: unused,
      watch: unused,
    }),
    spyOn(heartbeat, "createRegistryMembership").mockReturnValue({
      instanceId: "0123456789abcdef",
      register: async () => {},
      leave: async () => {},
      withdraw: async () => true,
      join: async () => {},
      publish: async () => {},
      adopt: async () => {},
      renew: async () => {},
    }),
    spyOn(heartbeat, "createHeartbeat").mockReturnValue({ start: async () => {}, stop: async () => {} }),
    spyOn(watcher, "ensureRuntimeWatcher").mockResolvedValue(undefined),
    spyOn(watcher, "stopRuntimeWatcher").mockResolvedValue(undefined),
    spyOn(watcher, "getCurrentRuntime").mockReturnValue({ apps: [] }),
    spyOn(notificationCatalog, "startNotificationDefinitionRegistration").mockResolvedValue(() => {}),
  ];
  try {
    setSystemTime(new Date("2026-10-22T12:00:00Z"));
    const app = defineApp({ ...inventory, access: appAccess.signedIn() });
    const started = await app.start({ fetch: () => new Response("not a capability", { status: 404 }), capabilities });
    let origin: string | undefined;
    let level: string | undefined;
    let size: string | undefined = "medium";
    const request = (path: string, hash: string, stream?: CapabilityStream) =>
      started.fetch(
        new Request(`http://inventory/api/_internal/capabilities/v1/${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${candidate}`,
            "x-cloud-capability-schema-hash": hash,
            ...(size === undefined ? {} : { "x-cloud-widget-size": size }),
            ...(origin === undefined ? {} : { "x-cloud-capability-origin": origin }),
            ...(level === undefined ? {} : { "x-cloud-view-level": level }),
            ...(stream ? { "x-cloud-stream-offer": Buffer.from(JSON.stringify(stream)).toString("base64url") } : {}),
          },
          body: path.endsWith("/write") ? "x" : '{"input":{}}',
        }),
      );
    // an older Core names no level and reads the words; a Core that knows the kind gets the block
    for (const [named, block] of [
      [undefined, { kind: "Text", text: "Ready" }],
      ["2", { kind: "Status", items: [{ tone: "ok", text: "Ready" }] }],
    ] as const) {
      level = named;
      const response = await request("queries/read", manifest.queries[0]!.schemaHash);
      expect(await response.json()).toMatchObject({ data: {}, view: { version: 1, blocks: [block] } });
    }
    // what the tile says goes to a tile alone: a Core from before tiles names no size and may not know the field
    for (const [named, widget] of [
      ["medium", { title: "Hall", note: "2 of 3" }],
      [undefined, undefined],
    ] as const) {
      size = named;
      expect((await (await request("queries/read", manifest.queries[0]!.schemaHash)).json()).widget).toEqual(widget);
    }
    size = "medium";
    for (const authority of authorities) {
      for (origin of [undefined, "invalid", "mcp", "assistant"]) {
        resolved = authority;
        contexts.length = 0;
        const queryHash = manifest.queries[0]!.schemaHash;
        const actionHash = manifest.actions.find((action) => action.localId === "update")!.schemaHash;
        const uploadHash = manifest.actions.find((action) => action.localId === "upload")!.schemaHash;
        for (const [path, hash] of [
          ["queries/read", queryHash],
          ["actions/update", actionHash],
          ["actions/update/review", actionHash],
        ]) {
          const response = await request(path!, hash!);
          expect(response.status).toBe(200);
          await response.json();
        }
        for (const [kind, id, verb, hash] of [
          ["queries", "read", "read", queryHash],
          ["actions", "upload", "write", uploadHash],
          ["actions", "upload", "status", uploadHash],
          ["actions", "upload", "abort", uploadHash],
        ] as const) {
          const response = await request(`streams/${kind}/${id}/${verb}`, hash, {
            id: "stream",
            direction: kind === "queries" ? "read" : "write",
            mediaType: "text/plain",
            size: 1,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          });
          expect(response.status).toBe(200);
          await response.text();
        }
        expect(contexts.map(({ handler }) => handler)).toEqual([
          "query",
          "action",
          "review",
          "stream.read",
          "stream.write",
          "stream.status",
          "stream.abort",
          "stream.status",
        ]);
        expect(new Set(contexts.map((entry) => entry.permissions)).size).toBe(contexts.length);
        for (const { handler, context } of contexts) {
          expect(context.widget).toEqual(handler === "query" ? { size: "medium" } : undefined);
          expect(context.via).toBe(origin === "mcp" || origin === "assistant" ? origin : null);
          expect(context.authority).toEqual(authority);
          expect(context.authority?.actor).toBe(authority.actor);
          expect(context.authority?.accessSubject).toBe(authority.accessSubject);
          expect(context.actor).toBe(authority.actor);
          expect(context.accessSubject).toBe(authority.accessSubject);
        }
      }
    }
    resolved = { ...resolved, scopes: ["other:read"] };
    const beforeDenied = contexts.length;
    expect((await request("queries/read", manifest.queries[0]!.schemaHash)).status).toBe(403);
    expect(contexts).toHaveLength(beforeDenied);
    expect(verify).toHaveBeenCalledTimes(61);
    expect(resolve).toHaveBeenCalledTimes(61);
  } finally {
    for (const [index, signal] of signals.entries())
      for (const listener of process.listeners(signal)) if (!previousListeners[index]!.has(listener)) process.off(signal, listener);
    setSystemTime();
    processSync.unbindProcessSync();
    clearProcessApplicationId();
    for (const spy of spies.toReversed()) spy.mockRestore();
    secretStub.mockRestore();
  }
});
