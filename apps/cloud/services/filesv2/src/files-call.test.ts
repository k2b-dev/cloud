import { expect, test } from "bun:test";
import type { CapabilityExecutionContext, ServiceAccount } from "@k2b/cloud/contracts";
import type { AuthContext, RequestActor, RequestAuthority } from "@k2b/cloud/server";
import { Hono } from "hono";
import { filesActor, testActor, testAuthority } from "../test/files-call";
import { capabilityCall, requestCall } from "./files-call";
import { systemCall, visitorCall } from "./service/activity";
import { FilesError } from "./service/errors";
import { hasNoStorage } from "./service/machine-access";

if (testActor.kind !== "user") throw new Error("expected user fixture");
const actor = testActor;
const delegation = {
  kind: "invocation",
  callingAppId: "notebooks",
  credentialKind: "session",
  invocationId: "invoke-1",
  requestId: "delegated-request",
} as const;
async function request(input: { actor?: RequestActor; credential?: AuthContext["Variables"]["credentialKind"]; requestId?: string } = {}) {
  const subject = { type: "user", userId: actor.user.id } as const;
  const app = new Hono<AuthContext>()
    .use("*", async (c, next) => {
      c.set("actor", input.actor ?? actor);
      c.set("accessSubject", subject);
      c.set("credentialKind", input.credential ?? (input.actor?.delegation ? "invocation" : "session"));
      await next();
    })
    .get("/", (c) => c.json(requestCall(c)));
  const response = await app.request("/", { headers: input.requestId === undefined ? {} : { "x-request-id": input.requestId } });
  return response.json();
}
test("web sessions preserve actor, grant subject, and request id", async () => {
  expect(await request({ requestId: "request-1" })).toEqual({
    kind: "user",
    actor: filesActor(actor),
    accessSubject: { type: "user", userId: actor.user.id },
    via: "web",
    requestId: "request-1",
    origin: null,
    invocationId: null,
    callingApp: null,
  });
});
test("request IDs are bounded and take precedence over delegated IDs", async () => {
  expect(await request({ actor: { ...actor, delegation }, requestId: "x".repeat(210) })).toMatchObject({ requestId: "x".repeat(200) });
  // A long ID of a service account keeps its whole ending, so the audit log can take it off, also in a later request.
  const marked = `${"x".repeat(60)}~sa-Vq3x0ZkP1aE`;
  expect(await request({ requestId: marked })).toMatchObject({ requestId: marked });
  expect(await request({ actor: { ...actor, delegation } })).toMatchObject({
    requestId: "delegated-request",
    via: "app:notebooks",
    callingApp: "notebooks",
    invocationId: "invoke-1",
  });
});
test.each(["oauth", "api_key"] as const)("%s is api until OAuth clients are forwarded", async (credential) =>
  expect(await request({ credential })).toMatchObject({ via: "api" }),
);
test("the key of an object of another app gets no Files call", async () => {
  const bound: RequestActor = {
    kind: "service_account",
    delegatedUser: null,
    scopes: ["read", "write"],
    serviceAccount: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Contacts key",
      kind: "resource_bound",
      delegatedUserId: null,
      appId: "contacts",
      resourceType: "book",
      resourceId: "22222222-2222-4222-8222-222222222222",
      status: "active",
      createdBy: null,
      createdAt: "2026-01-01T00:00:00Z",
      owner: { kind: "resource", ref: { type: "contacts.book", id: "22222222-2222-4222-8222-222222222222" } },
      access: "own",
      managedBy: null,
    },
  };
  const app = new Hono<AuthContext>()
    .use("*", async (c, next) => {
      const authority = testAuthority(bound);
      c.set("actor", bound);
      c.set("accessSubject", authority.accessSubject);
      c.set("credentialKind", authority.credentialKind);
      await next();
    })
    .onError((error, c) => c.text(error.message, error instanceof FilesError ? error.status : 500))
    .get("/", (c) => c.json(requestCall(c)));
  const response = await app.request("/");
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("forbidden");
});
const thing = { type: "contacts.book", id: "book" };
const facts: [name: string, facts: Partial<ServiceAccount>, refused: boolean][] = [
  ["an agent", { owner: { kind: "organization" }, access: "own", managedBy: null }, false],
  ["a personal key", { owner: { kind: "person", userId: "person" }, access: "owner", managedBy: null }, false],
  [
    "Code of an object",
    { owner: { kind: "resource", ref: thing }, access: "own", managedBy: { appId: "core", for: { type: "core.code", id: "code" } } },
    false,
  ],
  [
    "a shared agent",
    {
      owner: { kind: "resource", ref: { type: "core.agent", id: "desk" } },
      access: "own",
      managedBy: { appId: "core", for: { type: "core.agent", id: "desk" } },
    },
    false,
  ],
  [
    "something else that Core keeps for an object",
    { owner: { kind: "resource", ref: thing }, access: "own", managedBy: { appId: "core", for: { type: "core.other", id: "desk" } } },
    true,
  ],
  [
    "an agent of another app",
    { owner: { kind: "resource", ref: thing }, access: "own", managedBy: { appId: "contacts", for: { type: "core.agent", id: "desk" } } },
    true,
  ],
  ["an account of a person with rights of its own", { owner: { kind: "person", userId: "person" }, access: "own", managedBy: null }, true],
  ["the key of an object", { owner: { kind: "resource", ref: thing }, access: "own", managedBy: null }, true],
  [
    "the account of an app",
    { owner: { kind: "resource", ref: { type: "cloud.app", id: "contacts" } }, access: "own", managedBy: { appId: "contacts", for: null } },
    true,
  ],
  ["an account without an owner", {}, true],
];
test.each(facts)("the owner decides whether %s has something in Files", (_name, accountFacts, refused) => {
  const serviceAccount: ServiceAccount = {
    id: "account",
    name: "test",
    // The same kind each time: it must not matter.
    kind: "agent",
    status: "active",
    delegatedUserId: null,
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...accountFacts,
  };
  expect(hasNoStorage(testAuthority({ kind: "service_account", serviceAccount, delegatedUser: null, scopes: [] }))).toBe(refused);
});
test("the Cloud app on a phone is named as app", async () => {
  expect(await request({ actor: { ...actor, sessionKind: "app" } })).toMatchObject({ via: "app" });
});
test.each([{ mandateId: "mandate" }, { workloadType: "job" }])("invocation agent markers override app attribution: %j", async (marker) =>
  expect(await request({ actor: { ...actor, delegation: { ...delegation, ...marker } } })).toMatchObject({ via: "agent" }),
);
const context: CapabilityExecutionContext = {
  authority: testAuthority(actor),
  actor,
  accessSubject: { type: "user", userId: actor.user.id },
  user: actor.user,
  locale: "en",
  origin: "http",
  requestId: "cap-request",
  signal: new AbortController().signal,
};
/** The same context for another caller, as Core would pass it on. */
const contextOf = (caller: RequestActor): CapabilityExecutionContext => {
  const authority: RequestAuthority = testAuthority(caller);
  return { ...context, authority, actor: caller, accessSubject: authority.accessSubject };
};
test("capability context keeps the platform request and origin", () => {
  expect(capabilityCall(context)).toEqual({
    kind: "user",
    actor: filesActor(actor),
    accessSubject: context.accessSubject,
    via: "api",
    requestId: "cap-request",
    origin: "http",
    invocationId: null,
    callingApp: null,
  });
  expect(capabilityCall(contextOf({ ...actor, delegation }))).toMatchObject({
    via: "app:notebooks",
    callingApp: "notebooks",
    invocationId: "invoke-1",
  });
});
test("a capability without the authority of its caller gets no Files call", () => {
  expect(() => capabilityCall({ ...context, authority: undefined })).toThrow("No Files storage binding.");
});
test("Assistant, mandates, and workloads select agent", () => {
  expect(capabilityCall({ ...contextOf({ ...actor, delegation }), origin: "assistant" }).via).toBe("agent");
  for (const marker of [{ mandateId: "mandate" }, { workloadType: "task" }])
    expect(capabilityCall(contextOf({ ...actor, delegation: { ...delegation, ...marker } })).via).toBe("agent");
});
test("machine capability actors preserve their own identity and subject", () => {
  const serviceActor: RequestActor = {
    kind: "service_account",
    delegatedUser: null,
    scopes: [],
    serviceAccount: {
      id: "account",
      kind: "standalone",
      name: "test",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00Z",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
    },
  };
  const call = capabilityCall({ ...contextOf(serviceActor), user: null });
  expect(call.actor).toEqual(filesActor(serviceActor));
  expect(call.accessSubject).toEqual({ type: "service_account", serviceAccountId: "account" });
});
test("visitor and system builders preserve their explicit purpose", () => {
  expect(visitorCall("share", "request")).toEqual({ kind: "visitor", shareId: "share", requestId: "request" });
  expect(systemCall("maintenance")).toEqual({ kind: "system", job: "maintenance" });
});
