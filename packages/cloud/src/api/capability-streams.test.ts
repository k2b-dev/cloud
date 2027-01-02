import { expect, spyOn, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { generateKeyPair } from "jose";
import { z } from "zod";
import { useUnitClients } from "../../../../scripts/fixtures/unit-clients";
import { compileCapabilities, invokeCompiledCapability } from "../_internal/capabilities";
import { invokeCapabilityStream } from "../_internal/capability-streams";
import { person } from "../_internal/define-app.test-fixture";
import { CapabilityStreamSizeError } from "../capabilities/stream-body";
import {
  CAPABILITY_MAX_REQUEST_BYTES,
  type CapabilityExecutionContext,
  type CapabilityStream,
  defineCapabilities,
} from "../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../contracts/registry";
import { redis, sql } from "../runtime/clients";
import { stubConnections } from "../runtime/connections.test-fixture";
import type { RequestAuthority } from "../server";
import { AppAccessDeniedError } from "../server/middleware/app-access";
import { signInvocationToken } from "../services/identity/invocation-token";
import { decryptSecret, encryptSecret } from "../services/secrets";
import type { CapabilityDispatchDependencies } from "./capabilities";
import {
  dispatchCapabilityStream,
  inspectCodeStream,
  rebindCodeWriteStream,
  rebindWriteStream,
  sealCapabilityStream,
} from "./capability-streams";

useUnitClients();

stubConnections({ appSecret: { current: "capability-stream-tests-only" } });

const authority: RequestAuthority = {
  actor: {
    kind: "service_account",
    credentialId: "22222222-2222-4222-8222-222222222222",
    serviceAccount: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Test",
      owner: { kind: "resource", ref: { type: "cloud.app", id: "core" } },
      access: "own",
      managedBy: { appId: "core", for: null },
      status: "active",
      appId: "core",
      resourceType: "cloud.app",
      resourceId: "core",
      createdBy: null,
      createdAt: "2026-09-20T00:00:00Z",
    },
    delegatedUser: null,
    scopes: ["read", "write"],
  },
  accessSubject: { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" },
  credentialKind: "api_key",
  scopes: ["read", "write"],
};
const context: CapabilityExecutionContext = {
  actor: authority.actor,
  accessSubject: authority.accessSubject,
  user: null,
  requestId: "test-stream",
  locale: "en",
  origin: "http",
  signal: new AbortController().signal,
};
const payload = new Uint8Array(5 * 1024 * 1024).fill(42);
const expiresAt = () => new Date(Date.now() + 60_000).toISOString();
let writable = true;
const saved = new Map<string, Uint8Array>();
let aborted = false;
let writeExtra: Record<string, unknown> = {};
const definition = defineCapabilities({
  protocolVersion: 2,
  queries: {
    "invoice.pdf": {
      title: "Read invoice",
      description: "Invoice stream",
      input: z.object({}).strict(),
      data: z.object({}),
      openWorld: false,
      run: () =>
        ok({
          data: {},
          stream: { id: "invoice-1", direction: "read", mediaType: "application/pdf", size: payload.length, expiresAt: expiresAt() },
        }),
      stream: { direction: "read", maxBytes: payload.length, read: async () => new Response(payload) },
    },
    "audio.read": {
      title: "Read audio",
      description: "Audio stream",
      input: z.object({}).strict(),
      data: z.object({}),
      openWorld: false,
      run: () =>
        ok({
          data: {},
          stream: { id: "audio-1", direction: "read", mediaType: "audio/wav", size: payload.length, expiresAt: expiresAt() },
        }),
      stream: { direction: "read", maxBytes: payload.length, read: async () => new Response(payload) },
    },
  },
  actions: {
    "archive.import": {
      title: "Import archive",
      description: "Import bytes",
      input: z.object({}).strict(),
      data: z.object({ id: z.string() }),
      openWorld: false,
      destructive: false,
      idempotency: "required",
      run: () =>
        ok({
          data: { id: "upload-1" },
          stream: { id: "upload-1", direction: "write", mediaType: "application/zip", size: payload.length, expiresAt: expiresAt() },
        }),
      stream: {
        direction: "write",
        maxBytes: payload.length,
        write: async (ref, body) => {
          if (!writable) throw { code: "FORBIDDEN", message: "Revoked", status: 403 };
          const bytes = new Uint8Array(await new Response(body).arrayBuffer());
          saved.set(ref.id, bytes);
          return { data: { id: ref.id }, ...writeExtra };
        },
        status: async (ref) =>
          saved.has(ref.id) ? { state: "completed", result: { data: { id: ref.id } } } : aborted ? { state: "aborted" } : { state: "open" },
        abort: async () => {
          aborted = true;
        },
      },
    },
  },
});
const compiled = compileCapabilities("independent-provider", definition);
const entry: CapabilityRegistryEntry = {
  appId: compiled.manifest.appId,
  appName: "Independent",
  appIcon: "ti ti-box",
  appDescription: "Test provider",
  endpoint: "http://independent/api/_internal/capabilities/v1",
  manifest: compiled.manifest,
};
const signer = (await generateKeyPair("RS256")).privateKey;
let calls = 0;
const deps: CapabilityDispatchDependencies & { recordStreamExecution: () => Promise<string> } = {
  signInvocation: signInvocationToken,
  recordStreamExecution: async () => "recorded",
  getCapability: async () => entry,
  withActiveSigner: async (_, fn) =>
    fn(
      {
        kid: "33333333-3333-4333-8333-333333333333",
        key: signer,
        signUntil: new Date(Date.now() + 60_000),
        issuer: "https://cloud.example",
      },
      sql,
    ),
  fetch: async (url, init) => {
    calls++;
    expect(new Headers(init?.headers).get("cookie")).toBeNull();
    expect(new Headers(init?.headers).get("authorization")).toStartWith("Bearer ey");
    const request = new Request(url, init);
    const parts = new URL(request.url).pathname.split("/");
    return invokeCapabilityStream({
      compiled,
      kind: parts.at(-3) === "queries" ? "queries" : "actions",
      localId: decodeURIComponent(parts.at(-2)!),
      verb: parts.at(-1)!,
      request,
      context,
    });
  },
};
async function open(kind: "query" | "action", localId: string) {
  const operation = (kind === "query" ? compiled.queries : compiled.actions).get(localId)!;
  const invoked = await invokeCompiledCapability({
    compiled,
    kind,
    localId,
    input: {},
    expectedSchemaHash: operation.manifest.schemaHash,
    context: { ...context, ...(kind === "action" ? { idempotencyKey: "test-upload-key" } : {}) },
  });
  if (!invoked.ok || !invoked.data.stream) throw new Error("Missing test offer");
  return sealCapabilityStream(invoked.data.stream, {
    appId: entry.appId,
    kind: kind === "query" ? "queries" : "actions",
    capabilityId: localId,
    schemaHash: operation.manifest.schemaHash,
    authority,
    requestId: context.requestId,
  });
}
const request = (ref: CapabilityStream, body?: BodyInit) =>
  new Request("http://cloud/api/capabilities/v1/streams/read", { method: "POST", headers: { "x-cloud-stream-id": ref.id }, body });

test("same generic transport reads PDF and audio from an independent provider above JSON limits", async () => {
  for (const localId of ["invoice.pdf", "audio.read"]) {
    const ref = await open("query", localId);
    expect(ref.id).not.toBe(localId);
    const response = await dispatchCapabilityStream(request(ref), authority, "read", deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(ref.mediaType);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(payload);
  }
});
test.each(["overflow", "underflow"] as const)("stream transport retains the checked %s error without returning bytes", async (reason) => {
  const ref = await open("query", "invoice.pdf");
  const response = await dispatchCapabilityStream(request(ref), authority, "read", {
    ...deps,
    fetch: async () => new Response(new Uint8Array(payload.length + (reason === "overflow" ? 1 : -1))),
  });
  await expect(response.arrayBuffer()).rejects.toBeInstanceOf(CapabilityStreamSizeError);
});

test("stream transport hides arbitrary provider errors", async () => {
  const ref = await open("query", "invoice.pdf");
  const response = await dispatchCapabilityStream(request(ref), authority, "read", {
    ...deps,
    fetch: async () => new Response(new ReadableStream({ start: (controller) => controller.error(new Error("private provider failure")) })),
  });
  await expect(response.arrayBuffer()).rejects.toThrow("Incomplete capability stream");
});

test("binary upload publishes only after complete input and exposes a receipt", async () => {
  const ref = await open("action", "archive.import");
  saved.clear();
  aborted = false;
  expect(await (await dispatchCapabilityStream(request(ref), authority, "status", deps)).json()).toEqual({ state: "open" });
  const short = await dispatchCapabilityStream(request(ref, payload.slice(0, 100)), authority, "write", deps);
  expect(short.status).toBe(409);
  expect(saved.size).toBe(0);
  const excess = await dispatchCapabilityStream(request(ref, new Uint8Array(payload.length + 1)), authority, "write", deps);
  expect(excess.status).toBe(409);
  expect(saved.size).toBe(0);
  expect((await dispatchCapabilityStream(request(ref, payload), authority, "write", deps)).status).toBe(200);
  expect(saved.get("upload-1")).toEqual(payload);
  expect(await (await dispatchCapabilityStream(request(ref), authority, "status", deps)).json()).toEqual({
    state: "completed",
    result: { data: { id: "upload-1" } },
  });
});
test("forged, expired, wrong-direction and differently scoped grants never reach the provider", async () => {
  const ref = await open("query", "invoice.pdf");
  const before = calls;
  expect((await dispatchCapabilityStream(request({ ...ref, id: ref.id + "x" }), authority, "read", deps)).status).toBe(403);
  expect((await dispatchCapabilityStream(request(ref), { ...authority, scopes: ["read"] }, "read", deps)).status).toBe(403);
  expect((await dispatchCapabilityStream(request(ref), authority, "write", deps)).status).toBe(403);
  const expired = await sealCapabilityStream(
    { ...ref, id: "invoice-1", expiresAt: new Date(0).toISOString() },
    {
      appId: entry.appId,
      kind: "queries",
      capabilityId: "invoice.pdf",
      schemaHash: compiled.manifest.queries[0]!.schemaHash,
      authority,
      requestId: "expired",
    },
  );
  expect((await dispatchCapabilityStream(request(expired), authority, "read", deps)).status).toBe(410);
  expect(calls).toBe(before);
});
test("a person reads their stream after the session was renewed, and another person never does", async () => {
  const personAuthority = (id: string, sid: string, end: string): RequestAuthority => ({
    actor: { kind: "user", user: { ...person, id } },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
    credentialProof: { kind: "session", userId: id, sid, authEpoch: 0, expiresAt: end },
  });
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const mia = "44444444-4444-4444-8444-444444444444";
  const ref = await sealCapabilityStream(
    { id: "invoice-1", direction: "read", mediaType: "application/pdf", size: payload.length, expiresAt: expiresAt() },
    {
      appId: entry.appId,
      kind: "queries",
      capabilityId: "invoice.pdf",
      schemaHash: compiled.queries.get("invoice.pdf")!.manifest.schemaHash,
      authority: personAuthority(mia, "first", inMinutes(10)),
      requestId: "renewed-session",
    },
  );
  const read = (caller: RequestAuthority) => dispatchCapabilityStream(request(ref), caller, "read", deps);
  expect((await read(personAuthority(mia, "second", inMinutes(20)))).status).toBe(200);
  expect((await read(personAuthority("55555555-5555-4555-8555-555555555555", "first", inMinutes(10)))).status).toBe(403);
});
test("a write reference is issued again only for the same call, and never for a read, Code or continuation reference", async () => {
  const target = { type: "archive.folder", id: "folder-1" };
  const stream = { id: "upload-1", direction: "write" as const, mediaType: "application/xml", size: 12, expiresAt: expiresAt() };
  const call = { appId: "archive", capabilityId: "archive.import", schemaHash: "hash", target, refs: {} };
  const first = { ...call, kind: "actions" as const, authority, requestId: "first" };
  const other: RequestAuthority = {
    ...authority,
    actor: { ...authority.actor, credentialId: "66666666-6666-4666-8666-666666666666" } as RequestAuthority["actor"],
  };
  const ref = await sealCapabilityStream(stream, first);
  const again = await rebindWriteStream(ref, { ...call, authority: other });
  expect(again).toEqual({ ...ref, id: again.id });
  expect(again.id).not.toBe(ref.id);
  const [before, after] = await Promise.all(
    [ref, again].map(async ({ id }) => z.looseObject({ authority: z.string() }).parse(await decryptSecret(id))),
  );
  expect(after).toEqual({ ...before, authority: after!.authority });
  expect(after!.authority).not.toBe(before!.authority);

  expect(await rebindWriteStream(ref, { ...call, authority })).toBe(ref);
  for (const different of [
    { appId: "files" },
    { capabilityId: "other.import" },
    { schemaHash: "changed" },
    { target: { ...target, id: "folder-2" } },
    { target: null },
    { refs: { source: target } },
  ])
    expect(await rebindWriteStream(ref, { ...call, ...different, authority: other })).toBe(ref);
  const expired = "2026-01-01T00:00:00.000Z";
  for (const sealed of [
    await sealCapabilityStream({ ...stream, direction: "read" }, { ...first, kind: "queries" }),
    await sealCapabilityStream({ ...stream, direction: "read" }, first),
    await sealCapabilityStream(stream, { ...first, continuation: "turn" }),
    await sealCapabilityStream({ ...stream, expiresAt: expired }, first),
    { ...ref, id: await encryptSecret({ ...before, codeCall: { capability: "archive.archive.import", target, refs: {}, input: {} } }) },
    { ...ref, id: "unreadable" },
  ])
    expect(await rebindWriteStream(sealed, { ...call, authority: other })).toBe(sealed);
});
test("matching Read action stream binding denies before contacting its provider", async () => {
  if (authority.actor.kind !== "service_account") throw new Error("Missing service fixture");
  const readAuthority: RequestAuthority = {
    ...authority,
    actor: { ...authority.actor, scopes: ["read"] },
    scopes: ["read"],
  };
  const ref = await sealCapabilityStream(
    { id: "upload-1", direction: "write", mediaType: "application/octet-stream", size: payload.length, expiresAt: expiresAt() },
    {
      appId: entry.appId,
      kind: "actions",
      capabilityId: "archive.import",
      schemaHash: compiled.manifest.actions[0]!.schemaHash,
      authority: readAuthority,
      requestId: "read-action-stream",
    },
  );
  const before = calls;
  expect((await dispatchCapabilityStream(request(ref, payload), readAuthority, "write", deps)).status).toBe(403);
  expect(calls).toBe(before);
  const provider = await invokeCapabilityStream({
    compiled,
    kind: "actions",
    localId: "archive.import",
    verb: "write",
    request: request(ref, payload),
    context: { ...context, actor: readAuthority.actor, authority: readAuthority },
  });
  expect(provider.status).toBe(403);
  expect(await provider.json()).toEqual({ code: "FORBIDDEN", message: "Insufficient credential scope" });
});

test("provider rechecks revoked permissions and abort is observable", async () => {
  saved.clear();
  const ref = await open("action", "archive.import");
  writable = false;
  try {
    expect((await dispatchCapabilityStream(request(ref, payload), authority, "write", deps)).status).toBe(403);
    expect(saved.size).toBe(0);
  } finally {
    writable = true;
  }
  expect((await dispatchCapabilityStream(request(ref), authority, "abort", deps)).status).toBe(200);
  expect(await (await dispatchCapabilityStream(request(ref), authority, "status", deps)).json()).toEqual({ state: "aborted" });
});

test("changed live contracts invalidate existing stream grants", async () => {
  const ref = await open("query", "invoice.pdf");
  const before = calls;
  const changed = structuredClone(entry);
  changed.manifest.queries.find((q) => q.localId === "invoice.pdf")!.schemaHash = "changed";
  expect((await dispatchCapabilityStream(request(ref), authority, "read", { ...deps, getCapability: async () => changed })).status).toBe(
    409,
  );
  expect(calls).toBe(before);
});

test("canceling a read cancels the upstream stream instead of draining it", async () => {
  const ref = await open("query", "invoice.pdf");
  let canceled = false;
  const response = await dispatchCapabilityStream(request(ref), authority, "read", {
    ...deps,
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(1024));
          },
          cancel() {
            canceled = true;
          },
        }),
      ),
  });
  const reader = response.body!.getReader();
  await reader.read();
  await reader.cancel();
  await Bun.sleep(0);
  expect(canceled).toBe(true);
});

test("real HTTP upload failures are bounded errors; provider 401 never requests an auth replay", async () => {
  const ref = await open("action", "archive.import");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => invokeCapabilityStream({ compiled, kind: "actions", localId: "archive.import", verb: "write", request, context }),
  });
  try {
    const response = await dispatchCapabilityStream(request(ref, new Uint8Array(10)), authority, "write", {
      ...deps,
      fetch,
      getCapability: async () => ({ ...entry, endpoint: server.url.origin }),
    });
    expect([409, 502]).toContain(response.status);
    expect(await response.json()).toHaveProperty("code");
  } finally {
    await server.stop(true);
  }
  const denied = await dispatchCapabilityStream(request(ref), authority, "status", {
    ...deps,
    fetch: async () => Response.json({ message: "JWT rejected" }, { status: 401 }),
  });
  expect(denied.status).toBe(502);
});

test("Core binds turn streams to their continuation and rechecks operation policy before provider access", async () => {
  const ref = await sealCapabilityStream(
    { id: "invoice-1", direction: "read", mediaType: "application/pdf", size: payload.length, expiresAt: expiresAt() },
    {
      appId: entry.appId,
      kind: "queries",
      capabilityId: "invoice.pdf",
      schemaHash: compiled.queries.get("invoice.pdf")!.manifest.schemaHash,
      authority,
      requestId: "bound-turn",
      continuation: "turn:A",
      origin: "assistant",
    },
  );
  const request = () =>
    new Request("http://core/api/capabilities/v1/streams/read", { method: "POST", headers: { "x-cloud-stream-id": ref.id } });
  const before = calls;
  for (const options of [{}, { continuation: "turn:B" }, { continuation: "turn:A", allow: async () => false }]) {
    expect((await dispatchCapabilityStream(request(), authority, "read", { ...deps, ...options })).status).toBe(403);
  }
  expect(calls).toBe(before);
  const response = await dispatchCapabilityStream(request(), authority, "read", {
    ...deps,
    continuation: "turn:A",
    allow: async (operation) => operation.capabilityId === "invoice.pdf",
  });
  expect(response.status).toBe(200);
  expect((await response.arrayBuffer()).byteLength).toBe(payload.length);
});

const receipt = { text: "Imported {archive}", slots: { archive: { kind: "object", title: "archive.zip" } } };
// A receipt no longer carries a preview: a result shows its view instead. A provider that still sends one is refused.
const previewReceipt = {
  ...receipt,
  preview: { kind: "page", title: "archive.zip", body: "First lines", format: "plain", truncated: true },
};

test("a stream completion follows the same receipt rules as an ordinary Action result", async () => {
  try {
    for (const [extra, status] of [
      [{ receipt: previewReceipt }, 409],
      [{ receipt }, 200],
      [{ receipt, links: [{ rel: "open", href: "/archives/upload-1" }] }, 200],
    ] as const) {
      writeExtra = extra;
      saved.clear();
      const ref = await open("action", "archive.import");
      expect((await dispatchCapabilityStream(request(ref, payload), authority, "write", deps)).status).toBe(status);
    }
  } finally {
    writeExtra = {};
  }
});

test("Core rejects a stream completion receipt that the provider did not check", async () => {
  const ref = await open("action", "archive.import");
  for (const [body, status] of [
    [{ data: { id: "upload-1" }, receipt: previewReceipt }, 502],
    [{ data: { id: "upload-1" }, receipt, links: [{ rel: "open", href: "/archives/upload-1" }] }, 200],
    [{ data: { id: "upload-1" }, receipt: { text: "{missing}" } }, 502],
  ] as const) {
    const response = await dispatchCapabilityStream(request(ref, payload), authority, "write", {
      ...deps,
      fetch: async () => Response.json(body),
    });
    expect(response.status).toBe(status);
  }
});

test("stream continuation rechecks app access before provider execution and records denial", async () => {
  const ref = await open("query", "invoice.pdf");
  const before = calls;
  const records: Array<{ status: string; errorCode?: string | null }> = [];
  const response = await dispatchCapabilityStream(request(ref), authority, "read", {
    ...deps,
    signInvocation: async () => {
      throw new AppAccessDeniedError({ id: entry.appId });
    },
    recordStreamExecution: async (record) => {
      records.push(record);
      return "denied";
    },
  });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "app_access_denied", app: entry.appId });
  expect(calls).toBe(before);
  expect(records).toMatchObject([{ status: "denied", errorCode: "app_access_denied" }]);
});

test("Core validates write and completed status data against the capability's current result schema", async () => {
  const ref = await open("action", "archive.import");
  for (const verb of ["write", "status"]) {
    const response = await dispatchCapabilityStream(request(ref, verb === "write" ? payload : undefined), authority, verb, {
      ...deps,
      fetch: async () => Response.json(verb === "write" ? { data: { id: 42 } } : { state: "completed", result: { data: { id: 42 } } }),
    });
    expect(response.status).toBe(502);
  }
});

test("Code FileRefs retain large call inputs outside the bounded reference and fail closed without their snapshot", async () => {
  const cache = new Map<string, string>();
  const send = spyOn(redis, "send").mockImplementation(async (command, args) => {
    if (command === "SET") {
      cache.set(args[0]!, args[1]!);
      expect(args[2]).toBe("PX");
      expect(Number(args[3])).toBeGreaterThan(30_000);
      expect(Number(args[3])).toBeLessThanOrEqual(60_000);
      return "OK";
    }
    if (command === "GET") return cache.get(args[0]!) ?? null;
    throw new Error("Unexpected cache command");
  });
  try {
    const binding = JSON.stringify(["code-file-v1", "version", "run"]);
    const call = { capability: "archive.archive.import", target: null, refs: {}, input: { text: "invoice XML".repeat(10_000) } };
    const code = { binding, call, expiresAt: Date.now() - 1 };
    const stream = { id: "upload-1", direction: "write" as const, mediaType: "application/xml", size: 12, expiresAt: expiresAt() };
    const ref = await sealCapabilityStream(stream, {
      appId: "archive",
      kind: "actions",
      capabilityId: "archive.import",
      schemaHash: "hash",
      requestId: "large-input",
      continuation: binding,
      code,
    });
    expect(ref.id.length).toBeLessThanOrEqual(8192);
    expect([...cache.values()].join("")).not.toContain("invoice XML");
    // A provider reservation outlives the old run deadline and may be rebound only by the same authorised call.
    const next = { ...code, binding: JSON.stringify(["code-file-v1", "version", "next-run"]), expiresAt: Date.now() + 30_000 };
    const rebound = await rebindCodeWriteStream(ref, next);
    expect((await inspectCodeStream(rebound.id, next.binding)).codeCall).toEqual(call);
    await expect(inspectCodeStream(ref.id, binding)).rejects.toThrow();
    await expect(inspectCodeStream(rebound.id, binding)).rejects.toThrow();
    await expect(rebindCodeWriteStream(ref, { ...next, call: { ...call, input: {} } })).rejects.toThrow();
    // An inline ref issued by the previous Core can still be live during deployment.
    const previous = z.record(z.string(), z.unknown()).parse(await decryptSecret(ref.id));
    const legacy = await encryptSecret({ ...previous, codeCall: call, codeExpiresAt: next.expiresAt });
    expect((await inspectCodeStream(legacy, binding)).codeCall).toEqual(call);
    const [first, second] = [...cache.keys()];
    cache.set(second!, cache.get(first!)!);
    await expect(inspectCodeStream(rebound.id, next.binding)).rejects.toThrow();
    cache.clear();
    await expect(inspectCodeStream(rebound.id, next.binding)).rejects.toMatchObject({ code: "code_file_unavailable", errorStatus: 503 });
    const unavailable = await dispatchCapabilityStream(request(rebound), null, "write");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: "code_file_unavailable" });
    expect((await inspectCodeStream(legacy, binding)).codeCall).toEqual(call);
  } finally {
    send.mockRestore();
  }
});

test("stream continuations preserve and validate the original target and named resources for every verb", async () => {
  const target = { type: "independent-provider.archive", id: "primary" };
  const refs = { related: { type: "independent-provider.archive", id: "related" } };
  const seen: CapabilityExecutionContext[] = [];
  const scoped = compileCapabilities(
    "independent-provider",
    defineCapabilities({
      protocolVersion: 2,
      types: { archive: { title: "Archive", description: "One archive." } },
      actions: {
        "archive.import": {
          ...definition.actions["archive.import"],
          target: "archive",
          refs: { related: "archive" },
          stream: {
            ...definition.actions["archive.import"].stream,
            write: async (_ref, body, context) => {
              seen.push(context);
              await new Response(body).arrayBuffer();
              return { data: { id: "upload-1" } };
            },
            status: async (_ref, context) => {
              seen.push(context);
              return { state: "open" as const };
            },
            abort: async (_ref, context) => {
              seen.push(context);
            },
          },
        },
      },
    }),
  );
  const ref = await sealCapabilityStream(
    { id: "upload-1", direction: "write", mediaType: "application/zip", size: 1, expiresAt: expiresAt() },
    {
      appId: entry.appId,
      kind: "actions",
      capabilityId: "archive.import",
      schemaHash: scoped.actions.get("archive.import")!.manifest.schemaHash,
      authority,
      requestId: "resource-stream",
      target,
      refs,
    },
  );
  const transport = {
    ...deps,
    getCapability: async () => ({ ...entry, manifest: scoped.manifest }),
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const outgoing = new Request(url, init);
      return invokeCapabilityStream({
        compiled: scoped,
        kind: "actions",
        localId: "archive.import",
        verb: new URL(outgoing.url).pathname.split("/").at(-1)!,
        request: outgoing,
        context,
      });
    },
  };
  for (const verb of ["write", "status", "abort"]) {
    expect(
      (await dispatchCapabilityStream(request(ref, verb === "write" ? new Uint8Array(1) : undefined), authority, verb, transport)).status,
    ).toBe(200);
  }
  expect(seen).toHaveLength(4); // abort also asks for the resulting status.
  for (const value of seen) {
    expect(value.target).toEqual(target);
    expect(value.refs).toEqual(refs);
  }
  const response = await invokeCapabilityStream({
    compiled: scoped,
    kind: "actions",
    localId: "archive.import",
    verb: "status",
    request: new Request("http://provider/", {
      headers: {
        "x-cloud-stream-offer": Buffer.from(JSON.stringify({ ...ref, id: "upload-1" })).toString("base64url"),
        "x-cloud-stream-resources": Buffer.from(JSON.stringify({ target: { ...target, type: "foreign.archive" }, refs })).toString(
          "base64url",
        ),
      },
    }),
    context,
  });
  expect(response.status).toBe(400);
  expect(seen).toHaveLength(4);
});

test("non-rebindable Code stream snapshots expire with the run instead of retaining call inputs for a day", async () => {
  const send = spyOn(redis, "send").mockResolvedValue("OK");
  try {
    await sealCapabilityStream(
      {
        id: "generated-1",
        direction: "read",
        mediaType: "text/plain",
        size: 1,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      {
        appId: "core",
        kind: "queries",
        capabilityId: "file.text",
        schemaHash: "hash",
        requestId: "read-ttl",
        continuation: "run",
        code: {
          binding: "run",
          call: { capability: "core.file.text", input: { text: "a" }, target: null, refs: {} },
          expiresAt: Date.now() + 20_000,
        },
      },
    );
    const args = send.mock.calls[0]![1];
    expect(Number(args[3])).toBeGreaterThan(0);
    expect(Number(args[3])).toBeLessThanOrEqual(20_000);
  } finally {
    send.mockRestore();
  }
});

test("Code stream call snapshots cannot exceed the existing capability request budget", async () => {
  const send = spyOn(redis, "send").mockResolvedValue("OK");
  try {
    await expect(
      sealCapabilityStream(
        { id: "generated-1", direction: "read", mediaType: "text/plain", size: 1, expiresAt: expiresAt() },
        {
          appId: "core",
          kind: "queries",
          capabilityId: "file.text",
          schemaHash: "hash",
          requestId: "oversized-snapshot",
          continuation: "run",
          code: {
            binding: "run",
            call: { capability: "core.file.text", input: { text: "a".repeat(CAPABILITY_MAX_REQUEST_BYTES) }, target: null, refs: {} },
            expiresAt: Date.now() + 20_000,
          },
        },
      ),
    ).rejects.toMatchObject({ code: "code_input_limit" });
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});

test.each(["write", "status", "abort"])("legacy target-bound stream %s works without a resource header", async (verb) => {
  const seen: CapabilityExecutionContext[] = [];
  const scoped = compileCapabilities(
    "independent-provider",
    defineCapabilities({
      protocolVersion: 2,
      types: { archive: { title: "Archive", description: "One archive." } },
      actions: {
        "archive.import": {
          ...definition.actions["archive.import"],
          target: "archive",
          refs: { related: "archive" },
          stream: {
            ...definition.actions["archive.import"].stream,
            write: async (_ref, body, current) => {
              seen.push(current);
              await new Response(body).arrayBuffer();
              return { data: { id: "legacy" } };
            },
            status: async (_ref, current) => {
              seen.push(current);
              return { state: "open" as const };
            },
            abort: async (_ref, current) => {
              seen.push(current);
            },
          },
        },
      },
    }),
  );
  const stream = { id: "legacy-reservation", direction: "write", mediaType: "application/zip", size: 1, expiresAt: expiresAt() };
  const response = await invokeCapabilityStream({
    compiled: scoped,
    kind: "actions",
    localId: "archive.import",
    verb,
    request: new Request("http://provider/", {
      method: "POST",
      headers: { "x-cloud-stream-offer": Buffer.from(JSON.stringify(stream)).toString("base64url") },
      body: verb === "write" ? new Uint8Array(1) : undefined,
    }),
    context,
  });
  expect(response.status).toBe(200);
  expect(seen).toHaveLength(verb === "abort" ? 2 : 1);
  for (const current of seen) {
    expect(current.target).toBeUndefined();
    expect(current.refs).toBeUndefined();
  }
});

test.each(["provider", "run"])("expired %s stream refuses before looking up an evicted call snapshot", async (expired) => {
  const send = spyOn(redis, "send").mockResolvedValue("OK");
  try {
    const ref = await sealCapabilityStream(
      {
        id: "generated",
        direction: "read",
        mediaType: "text/plain",
        size: 1,
        expiresAt: expired === "provider" ? new Date(0).toISOString() : expiresAt(),
      },
      {
        appId: "core",
        kind: "queries",
        capabilityId: "file.text",
        schemaHash: "hash",
        requestId: "expiry-before-cache",
        continuation: "run",
        code: {
          binding: "run",
          call: { capability: "core.file.text", input: {}, target: null, refs: {} },
          expiresAt: expired === "run" ? Date.now() - 1 : Date.now() + 30_000,
        },
      },
    );
    send.mockClear();
    send.mockResolvedValue(null);
    const response = await dispatchCapabilityStream(request(ref), null, "read");
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ code: "STREAM_EXPIRED" });
    expect(send).not.toHaveBeenCalled();
  } finally {
    send.mockRestore();
  }
});

test("oversized ordinary stream references fail clearly while sealing", async () => {
  const resource = { type: "independent-provider.archive", id: "x".repeat(512) };
  await expect(
    sealCapabilityStream(
      { id: "x".repeat(2048), direction: "write", mediaType: "application/zip", size: 1, expiresAt: expiresAt() },
      {
        appId: entry.appId,
        kind: "actions",
        capabilityId: "archive.import",
        schemaHash: "hash",
        authority,
        requestId: "reference-limit",
        target: resource,
        refs: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`ref${i}`, resource])),
      },
    ),
  ).rejects.toMatchObject({ code: "STREAM_REFERENCE_TOO_LARGE" });
});
