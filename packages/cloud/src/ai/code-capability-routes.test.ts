import { beforeAll, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { dispatchCapabilityStream, sealCapabilityStream } from "../api/capability-streams";
import { invokeCapability, reviewCapabilityAction, transferCapabilityStream } from "../capabilities/server";
import { stubConnections } from "../runtime/connections.test-fixture";
import type { AuthContext, RequestActor } from "../server";
import { signInvocationToken, verifyInvocationToken } from "../services/identity/invocation-token";
import type { PreparedIdentitySigner } from "../services/identity/key-ring";
import type { Mandate } from "../services/mandates";
import { createCodeCapabilityRoutes } from "./code-capability-routes";
import { codeCapabilityOperation, codeCapabilityPath, createCodeCapabilityTransport } from "./code-capability-transport";
import type { AiConversation, AiTurn, AiTurnRunConfig } from "./types";

stubConnections({ appSecret: { current: "capability-stream-tests-only" } });

const conversationId = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const userId = "33333333-3333-4333-8333-333333333333";
const issuer = "https://cloud.test";
let signer: PreparedIdentitySigner;
let key: JWTVerifyGetKey;
const actor: Extract<RequestActor, { kind: "user" }> = {
  kind: "user",
  user: {
    id: userId,
    uid: "test",
    provider: "local",
    profile: "user",
    displayName: "Test",
    mail: "test@example.test",
    givenname: "Test",
    sn: "User",
    roles: ["user"],
    accountExpires: null,
    avatarHash: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  },
};
beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  signer = { kid: crypto.randomUUID(), key: pair.privateKey, signUntil: new Date(Date.now() + 3600000) };
  key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: signer.kid, alg: "RS256", use: "sig" }] });
});
const token = async (overrides: Partial<Parameters<typeof signInvocationToken>[0]> = {}) =>
  (
    await signInvocationToken({
      targetAppId: "core",
      callingAppId: "assistant",
      operation: codeCapabilityOperation(conversationId, turnId),
      schemaHash: null,
      authority: {
        sub: userId,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: userId,
        credential_kind: "session",
        scopes: [],
      },
      signer,
      issuer,
      ...overrides,
    })
  ).token;
function fixture() {
  let archived = false,
    owner = userId,
    activeTurn = turnId,
    status = "running",
    current = true;
  let config: AiTurnRunConfig | null = { input: "Analyze", actor };
  let mandate: Mandate | null = {
    id: "44444444-4444-4444-8444-444444444444",
    subject: { type: "user", id: userId },
    personId: userId,
    ownerAppId: "core",
    workloadType: "ai.chat-task",
    workloadId: "55555555-5555-4555-8555-555555555555",
    policy: { version: 1, apps: ["demo"], operations: ["capability.query:read"], actions: "deny" },
    state: "active",
    revision: 1,
    expiresAt: null,
    confirmedAt: new Date().toISOString(),
    confirmationDeadline: null,
    createdByUserId: userId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    revokedAt: null,
    revokedByUserId: null,
    revokedByAppId: null,
    revokeReason: null,
  };
  let allowedTools: string[] | null = null;
  let cancelRequestedAt: string | null = null;
  const dispatch = mock(async (_input: Parameters<typeof import("../api/capabilities").dispatchCapability>[0]) =>
    Response.json(_input.review ? { message: "Write file?" } : { data: { found: true } }),
  );
  const stream = mock(async (..._args: Parameters<typeof dispatchCapabilityStream>) => new Response("csv"));
  const chat = () =>
    ({
      id: conversationId,
      archivedAt: archived ? new Date().toISOString() : null,
      allowedTools,
    }) as AiConversation;
  const routes = createCodeCapabilityRoutes({
    invocation: {
      getApp: async () => ({ id: "core" }),
      verify: (value, expected, options) => verifyInvocationToken(value, expected, { ...options, issuer, key }),
      resolve: async (claims) =>
        current
          ? {
              actor: {
                ...actor,
                delegation: {
                  kind: "invocation",
                  callingAppId: claims.act.sub.slice(4),
                  credentialKind: claims.credential_kind,
                  invocationId: claims.jti,
                  requestId: null,
                },
              },
              accessSubject: { type: "user", userId },
              credentialKind: "invocation",
              scopes: [],
            }
          : null,
    },
    store: {
      // Like the store: the chat of somebody else does not exist for the person who asks.
      getConversation: async ({ asker }) => (asker && "storedPersonId" in asker && asker.storedPersonId === owner ? chat() : null),
      getConversationUnchecked: async () => chat(),
      getTurn: async () => ({ id: turnId, status, cancelRequestedAt }) as AiTurn,
      getActiveTurn: async () => ({
        turn: { id: activeTurn, status, cancelRequestedAt } as AiTurn,
        liveBlocks: [],
        liveSeq: 0,
        actionWaitMs: 0,
        waitingSince: null,
      }),
      getTurnRunConfig: async () => config,
    },
    dispatch,
    stream,
    runner: new Hono<AuthContext>().post("/start", (c) =>
      c.json({
        userId: c.get("actor").kind === "user" ? userId : null,
        conversationId: c.req.param("conversationId"),
        turnId: c.req.param("turnId"),
      }),
    ),
  });
  return {
    app: new Hono().route("/api/_internal/ai/code", routes),
    dispatch,
    stream,
    set: (value: {
      mandate?: Partial<Mandate> | null;
      cancelRequestedAt?: string;
      archived?: boolean;
      owner?: string;
      activeTurn?: string;
      status?: string;
      current?: boolean;
      config?: AiTurnRunConfig | null;
      allowedTools?: string[];
    }) => {
      if ("mandate" in value) mandate = value.mandate === null ? null : mandate && { ...mandate, ...value.mandate };
      cancelRequestedAt = value.cancelRequestedAt ?? cancelRequestedAt;
      archived = value.archived ?? archived;
      owner = value.owner ?? owner;
      activeTurn = value.activeTurn ?? activeTurn;
      status = value.status ?? status;
      current = value.current ?? current;
      if ("config" in value) config = value.config!;
      if (value.allowedTools) allowedTools = value.allowedTools;
    },
  };
}
const request = (jwt: string, path = "queries/demo/read", body = '{"input":{}}') =>
  new Request(`http://core.test${codeCapabilityPath(conversationId, turnId)}/capabilities/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" },
    body,
  });

test("Core callback binds cryptographically to target, operation, conversation, turn and lifetime", async () => {
  const f = fixture();
  for (const overrides of [
    { targetAppId: "assistant" },
    { operation: codeCapabilityOperation(crypto.randomUUID(), turnId) },
    { operation: codeCapabilityOperation(conversationId, crypto.randomUUID()) },
    { operation: "tool:code_run" },
    { issuedAt: new Date(Date.now() - 60000) },
    { callingAppId: "mail" },
  ]) {
    expect((await f.app.fetch(request(await token(overrides)))).status).toBeGreaterThanOrEqual(400);
  }
  expect(f.dispatch).not.toHaveBeenCalled();
  const success = await f.app.fetch(request(await token()));
  expect(success.status).toBe(200);
  expect(success.headers.get("cache-control")).toBe("no-store");
  expect(f.dispatch.mock.calls[0]?.[0]).toMatchObject({
    origin: "assistant",
    assistantTurn: { conversationId, turnId },
    authority: { credentialKind: "session", accessSubject: { type: "user", userId } },
  });
});

test("every callback checks account, owner, archive, current foreground turn and allowed tools", async () => {
  const jwt = await token();
  for (const change of [
    { current: false },
    { cancelRequestedAt: new Date().toISOString() },
    { owner: crypto.randomUUID() },
    { archived: true },
    { activeTurn: crypto.randomUUID() },
    { status: "completed" },
    { config: null },
    { config: { input: "Run", actor, background: { taskId: "task", occurrenceId: "occurrence", context: [] } } },
    { config: { input: "Run", actor, mandate: { id: crypto.randomUUID(), revision: 1 } } },
    // The turn of another person in a chat that both use, and one that names nobody.
    { config: { input: "Run", actor: { kind: "user" as const, user: { ...actor.user, id: crypto.randomUUID() } } } },
    { config: { input: "Run" } },
    { allowedTools: ["demo.other"] },
  ]) {
    const f = fixture();
    f.set(change);
    expect((await f.app.fetch(request(jwt))).status).toBeGreaterThanOrEqual(400);
    expect(f.dispatch).not.toHaveBeenCalled();
  }
  const f = fixture();
  f.set({ status: "cancelled" });
  expect((await f.app.fetch(request(jwt, "streams/read"))).status).toBe(403);
  expect(f.stream).not.toHaveBeenCalled();
});

test("remote host routes invocation, review and binary continuations to Core with refreshed credentials", async () => {
  const f = fixture();
  let observedBytes = "";
  f.stream.mockImplementation(async (req) => {
    observedBytes = await req.text();
    return new Response("ok");
  });
  const server = Bun.serve({ port: 0, fetch: f.app.fetch });
  const previous = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
  process.env.CLOUD_CORE_INTERNAL_ORIGIN = server.url.origin;
  let jwt = await token();
  const caller = { transport: createCodeCapabilityTransport(() => ({ conversationId, turnId, token: jwt })), locale: "de" };
  try {
    expect(await invokeCapability({ appId: "demo", capabilityId: "read", kind: "query", input: { id: 1 } }, caller)).toMatchObject({
      ok: true,
      data: { data: { found: true } },
    });
    expect(await reviewCapabilityAction({ appId: "demo", capabilityId: "write", input: { id: 1 } }, caller)).toMatchObject({
      ok: true,
      data: { message: "Write file?" },
    });
    const allocation = await caller.transport(new Request("http://core.invalid/api/code-runner/start", { method: "POST", body: "{}" }));
    expect(allocation.status).toBe(200);
    expect(await allocation.json()).toEqual({ userId, conversationId, turnId });
    const payload = "a,b\n1,2\n".repeat(40000);
    const offer = {
      id: "opaque",
      direction: "write" as const,
      size: payload.length,
      mediaType: "text/csv",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    expect((await transferCapabilityStream(offer, "write", caller, new Blob([payload]).stream())).status).toBe(200);
    expect(observedBytes).toBe(payload);
    jwt = await token({ issuedAt: new Date(Date.now() - 60000) });
    expect((await transferCapabilityStream(offer, "status", caller)).status).toBe(401);
    jwt = await token();
    expect((await transferCapabilityStream(offer, "status", caller)).status).toBe(200);
    f.set({ status: "completed" });
    expect((await transferCapabilityStream(offer, "abort", caller)).status).toBe(403);
    expect(f.dispatch).toHaveBeenCalledTimes(2);
  } finally {
    server.stop(true);
    if (previous === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    else process.env.CLOUD_CORE_INTERNAL_ORIGIN = previous;
  }
});

test("signed Core callback applies current allowedTools to a real sealed stream", async () => {
  const f = fixture();
  const ref = await sealCapabilityStream(
    { id: "provider-id", direction: "read", size: 1, mediaType: "text/plain", expiresAt: new Date(Date.now() + 60000).toISOString() },
    {
      appId: "demo",
      kind: "queries",
      capabilityId: "read",
      schemaHash: "hash",
      requestId: "policy-test",
      authority: { actor, accessSubject: { type: "user", userId }, credentialKind: "session", scopes: [] },
      continuation: codeCapabilityOperation(conversationId, turnId),
      origin: "assistant",
    },
  );
  f.stream.mockImplementation(dispatchCapabilityStream);
  f.set({ allowedTools: ["demo.other"] });
  const req = request(await token(), "streams/read");
  req.headers.set("x-cloud-stream-id", ref.id);
  expect((await f.app.fetch(req)).status).toBe(403);
  f.set({ cancelRequestedAt: new Date().toISOString() });
  const stopped = request(await token(), "streams/read");
  stopped.headers.set("x-cloud-stream-id", ref.id);
  expect((await f.app.fetch(stopped)).status).toBe(403);
  expect(f.stream).toHaveBeenCalledTimes(1);
});

test("managed capability transport validates its private Core origin before execution", () => {
  const previous = process.env.CLOUD_CORE_INTERNAL_ORIGIN;
  try {
    delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    expect(() => createCodeCapabilityTransport(() => ({ conversationId, turnId, token: "unused" }))).toThrow();
    process.env.CLOUD_CORE_INTERNAL_ORIGIN = "file:///tmp/core";
    expect(() => createCodeCapabilityTransport(() => ({ conversationId, turnId, token: "unused" }))).toThrow();
  } finally {
    if (previous === undefined) delete process.env.CLOUD_CORE_INTERNAL_ORIGIN;
    else process.env.CLOUD_CORE_INTERNAL_ORIGIN = previous;
  }
});

const backgroundConfig: AiTurnRunConfig = {
  input: "Run",
  background: { taskId: "task", occurrenceId: "occurrence", context: [] },
  mandate: { id: "44444444-4444-4444-8444-444444444444", revision: 1 },
};

test("retired routine callbacks cannot dispatch even with a valid mandate and another foreground turn", async () => {
  const f = fixture();
  f.set({ config: backgroundConfig, activeTurn: crypto.randomUUID() });
  const jwt = await token();
  for (const path of ["queries/demo/read", "actions/demo/write/review", "actions/demo/write"]) {
    expect((await f.app.fetch(request(jwt, path, JSON.stringify({ input: { notebookId: "target" } })))).status).toBe(403);
  }
  expect(f.dispatch).not.toHaveBeenCalled();
  expect((await f.app.fetch(request(jwt, "streams/read"))).status).toBe(403);
  expect(f.stream).not.toHaveBeenCalled();
  expect((await f.app.fetch(request(jwt, "queries/demo/read", JSON.stringify({ input: {}, mandate: { id: "other" } })))).status).toBe(403);
});

test("background callbacks stop after cancellation, mandate revocation, scope changes or expiry", async () => {
  const jwt = await token();
  const changes: Array<Partial<Mandate> | null> = [
    null,
    { state: "revoked" },
    { state: "paused" },
    { revision: 2 },
    { subject: { type: "user", id: crypto.randomUUID() } },
    { ownerAppId: "mail" },
    { workloadType: "other" },
    { confirmedAt: null },
    { expiresAt: new Date(Date.now() - 1000).toISOString() },
  ];
  for (const mandate of changes) {
    const f = fixture();
    f.set({ config: backgroundConfig, mandate });
    expect((await f.app.fetch(request(jwt))).status).toBe(403);
    expect(f.dispatch).not.toHaveBeenCalled();
  }
  const f = fixture();
  f.set({ config: backgroundConfig, cancelRequestedAt: new Date().toISOString() });
  expect((await f.app.fetch(request(jwt))).status).toBe(403);
  expect(f.dispatch).not.toHaveBeenCalled();
});

test("Code Mode keeps its JSON socket raised until dispatch settles and resets after failure", async () => {
  for (const fail of [false, true]) {
    const fixtureState = fixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: number[] = [];
    fixtureState.dispatch.mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      if (fail) throw new Error("dispatch failed");
      return Response.json({ data: { found: true } });
    });
    fixtureState.app.onError((_error, c) => c.text("failed", 500));
    const pending = fixtureState.app.fetch(request(await token()), {
      timeout: (_request: Request, seconds: number) => calls.push(seconds),
    });
    try {
      await entered.promise;
      expect(calls).toEqual([55]);
    } finally {
      release.resolve();
    }
    expect((await pending).status).toBe(fail ? 500 : 200);
    expect(calls).toEqual([55, 10]);
  }
});

test("interactive code callbacks refuse all platform Code access operations before dispatch", async () => {
  const f = fixture();
  const jwt = await token();
  for (const operation of ["queries/demo/code.access.list", "actions/demo/code.access.set", "actions/demo/code.access.rm"]) {
    expect((await f.app.fetch(request(jwt, operation))).status).toBe(403);
  }
  expect(f.dispatch).not.toHaveBeenCalled();
});

test("chat runner allocation uses the same signed current-turn continuation and rejects cancellation", async () => {
  const f = fixture();
  const jwt = await token();
  const send = () =>
    f.app.request(`http://core.test${codeCapabilityPath(conversationId, turnId)}/runner/start`, {
      method: "POST",
      headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" },
      body: "{}",
    });
  const result = await send();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ userId, conversationId, turnId });
  f.set({ cancelRequestedAt: new Date().toISOString() });
  expect((await send()).status).toBe(403);
});
