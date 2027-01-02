// Under its mandate an agent reaches a place in four ways. All of them give the same answer.

import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { compileCapabilities, invokeCompiledCapability, serializeCapabilityProviderResult } from "../../_internal/capabilities";
import { invokeCapabilityStream } from "../../_internal/capability-streams";
import * as registry from "../../_internal/registry";
import { type CapabilityDispatchParams, dispatchCapability, type MandatedCapabilityAuthority } from "../../api/capabilities";
import { dispatchCapabilityStream } from "../../api/capability-streams";
import { createIdentityChildInvocationRoutes } from "../../api/identity-child-invocation";
import { appAccess } from "../../contracts/app-access";
import type { CapabilityExecutionContext, CapabilityStream } from "../../contracts/capabilities";
import type { CapabilityRegistryEntry } from "../../contracts/registry";
import { sql } from "../../runtime/clients";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  createAccess,
  createPermissionContext,
  deleteAccess,
  grantRule,
  hasCredentialScope,
  type RequestAuthority,
  requireInvocation,
} from "../../server";
import { authorizeResourceEvent, subscribeResourceEvent } from "../../services/app-events/resources";
import * as issuance from "../../services/identity/issue-invocation";
import { type Mandate, mandates } from "../../services/mandates";
import { resumeAgentMandates } from "./agent-mandates";
import { mandateOf, prepareAgents } from "./agents.test-fixture";
import { AGENT_RESOURCE_TYPE, type Agent } from "./contracts";
import { AGENT_KINDS, type AgentKind } from "./kinds";
import type { AgentDecision } from "./rules";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_mandate_ways");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const BOXES = "boxes";
/** Has an ordinary mandate. */
const WORKSHOP = "workshop";
const KINDS = Object.keys(AGENT_KINDS) as AgentKind[];
const MAY: AgentDecision = { level: "auto", reason: "query" };

suiteFor(
  "database",
  "valkey",
  "nats",
)("the mandate of an agent in all four ways to a place", () => {
  const valueOf = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };
  const agents = prepareAgents();
  let count = 0;

  /** An application with boxes that people share. Each has a file, and something happens in it. */
  const grants = new Map<string, string[]>();
  /** Whether the application lets the account of an agent in, as the documentation of the share rule says. */
  let knowsAgents = true;
  const box = grantRule({
    name: "boxes.box",
    canonicalize: (id) => (grants.has(id) ? id : null),
    accessIds: (id) => grants.get(id) ?? [],
    binding: ({ actor }) =>
      knowsAgents && actor.kind === "service_account" && actor.serviceAccount.managedBy?.for?.type === AGENT_RESOURCE_TYPE,
  });
  const opened: { box: string; authority: RequestAuthority }[] = [];
  const open = async (id: string, context: CapabilityExecutionContext): Promise<boolean> => {
    if (!context.authority) throw new Error("Nobody asks");
    const allowed = await createPermissionContext(context.authority, { app: BOXES }).require(box, id, "read");
    if (allowed.ok) opened.push({ box: id, authority: context.authority });
    return allowed.ok;
  };
  const notFound = { ok: false, error: { code: "NOT_FOUND", message: "Box not found", status: 404 } } as const;
  const input = z.strictObject({ id: z.string().describe("The box") });
  const bytes = new TextEncoder().encode("what is in the box");
  const common = { openWorld: false, input, data: z.object({}) } as const;
  const compiled = compileCapabilities(BOXES, {
    protocolVersion: 2,
    types: { box: { title: "Box", description: "A box.", reader: "box.read" } },
    events: {
      changed: { title: "Changed", description: "A box changed.", version: 1, subject: "box", place: "box", schema: z.strictObject({}) },
    },
    queries: {
      "box.read": {
        ...common,
        title: "Read a box",
        description: "Reads one box.",
        run: async ({ id }, context) => ((await open(id, context)) ? { ok: true, data: { data: {} } } : notFound),
      },
      "box.file": {
        ...common,
        title: "Open a file",
        description: "Opens the file of a box.",
        run: async ({ id }, context) =>
          (await open(id, context))
            ? {
                ok: true,
                data: {
                  data: {},
                  stream: {
                    id,
                    direction: "read",
                    mediaType: "text/plain",
                    size: bytes.length,
                    expiresAt: new Date(Date.now() + 600_000).toISOString(),
                  },
                },
              }
            : notFound,
        stream: {
          direction: "read",
          maxBytes: 1_000,
          read: async ({ id }, context) => new Response((await open(id, context)) ? bytes : null, { status: 200 }),
        },
      },
    },
  });
  const entry: CapabilityRegistryEntry = {
    appId: BOXES,
    appName: BOXES,
    appIcon: "ti ti-box",
    appDescription: "Fixture",
    endpoint: `http://${BOXES}.test/api/_internal/capabilities/v1`,
    manifest: compiled.manifest,
  };
  const provider = async (appId: string) => (appId === BOXES ? entry : null);
  const contextOf = (authority: RequestAuthority, signal: AbortSignal): CapabilityExecutionContext => ({
    authority,
    actor: authority.actor,
    accessSubject: authority.accessSubject,
    user: authority.actor.kind === "user" ? authority.actor.user : authority.actor.delegatedUser,
    locale: "en",
    requestId: crypto.randomUUID(),
    origin: "app",
    signal,
  });
  const invoked = requireInvocation((c) => {
    const operation = compiled.queries.get(c.req.param("id") ?? "");
    return operation
      ? {
          targetAppId: BOXES,
          operation: `capability.query:${operation.manifest.localId}`,
          schemaHash: operation.manifest.schemaHash,
        }
      : null;
  });
  /** Runs in the application while it handles a call, with what the call carries. */
  let during: ((authorization: string) => Promise<unknown>) | undefined;
  const application = new Hono<AuthContext>()
    .post("/api/_internal/capabilities/v1/queries/:id", auth.readOnly, invoked, async (c) => {
      await during?.(c.req.header("authorization") ?? "");
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: c.req.param("id"),
        ...z.object({ input: z.unknown() }).parse(await c.req.json()),
        expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
        context: contextOf(auth.getAuthority(c), c.req.raw.signal),
      });
      const { body, status } = serializeCapabilityProviderResult(result);
      return new Response(body, { status, headers: { "content-type": "application/json" } });
    })
    .post("/api/_internal/capabilities/v1/streams/queries/:id/:verb", auth.readOnly, invoked, async (c) =>
      invokeCapabilityStream({
        compiled,
        kind: "queries",
        localId: c.req.param("id"),
        verb: c.req.param("verb"),
        request: c.req.raw,
        context: contextOf(auth.getAuthority(c), c.req.raw.signal),
      }),
    );
  /** Runs after Core has signed a call and before it arrives. */
  let onTheWay: (() => Promise<unknown>) | undefined;
  const deliver = async (request: Request): Promise<Response> => {
    await onTheWay?.();
    return application.fetch(request);
  };
  /** How many calls Core has signed, also if it never sent them. */
  let signed = 0;
  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: provider,
    signInvocation: (...params) => {
      signed++;
      return issuance.issueInvocationToken(...params);
    },
    fetch: (url, init) => deliver(new Request(url, init)),
  };

  type Of = { agent: Agent; mandate: MandatedCapabilityAuthority };
  const underMandate = async (agent: Agent): Promise<Of> => {
    const mandate = await mandateOf(agent.accountId);
    if (!mandate) throw new Error("The agent has no mandate");
    return { agent, mandate: { mandateId: mandate.mandate_id, mandateRevision: mandate.mandate_revision, ownerAppId: "core" } };
  };
  const call = (mandate: MandatedCapabilityAuthority, capabilityId: string, id: string, agentDecision: AgentDecision | undefined = MAY) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "app",
      appId: BOXES,
      capabilityId,
      input: { id },
      mandate,
      ...(agentDecision ? { agentDecision } : {}),
      dependencies,
    });
  const offer = async (mandate: MandatedCapabilityAuthority, id: string): Promise<CapabilityStream | null> => {
    const response = await call(mandate, "box.file", id);
    if (response.status !== 200) return null;
    return z.object({ stream: z.custom<CapabilityStream>((value) => !!value) }).parse(await response.json()).stream;
  };
  const transfer = (mandate: MandatedCapabilityAuthority, stream: CapabilityStream, decision: AgentDecision = MAY) =>
    dispatchCapabilityStream(
      new Request("http://core.test/streams/read", { method: "POST", headers: { "x-cloud-stream-id": stream.id } }),
      null,
      "read",
      { ...dependencies, agent: { mandate, decision } },
    );
  const received = async (response: Response) =>
    response.status === 200 &&
    (await response.text().then(
      (text) => text === "what is in the box",
      // The application opened nothing, so fewer bytes came than it had offered.
      () => false,
    ));
  const ways: Record<string, (of: Of, id: string) => Promise<boolean>> = {
    "a call to an app": async ({ mandate }, id) => (await call(mandate, "box.read", id)).status === 200,
    "the check of a place": async ({ agent }, id) => {
      const principal = { type: "service_account" as const, serviceAccountId: agent.accountId };
      const result = await invokeCompiledCapability({
        compiled,
        kind: "query",
        localId: "box.readable",
        input: { id, principals: [principal] },
        expectedSchemaHash: compiled.queries.get("box.readable")!.manifest.schemaHash,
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
      const { readable } = z.object({ readable: z.array(z.unknown()) }).parse(result.data.data);
      if (readable.length) expect(readable).toEqual([principal]);
      return readable.length === 1;
    },
    "an event at the place": async ({ mandate }, id) => {
      const place = { type: `${BOXES}.box`, id };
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
        type: `${BOXES}.changed`,
        source: BOXES,
        version: 1,
        time: new Date().toISOString(),
        subject: place,
        place,
        data: {},
      };
      const subscription = await sql.begin((tx) => subscribeResourceEvent(tx, { appId: "core", type: envelope.type, version: 1, binding }));
      await sql`INSERT INTO events.app_events (id, type, version, source, subject_key, envelope, state)
        VALUES (${envelope.id}::uuid, ${envelope.type}, 1, ${BOXES}, ${id}, ${JSON.stringify(envelope)}::text::jsonb, 'accepted')`;
      await sql`INSERT INTO events.app_deliveries (id, subscription_id, event_id, subject_key, claimed_until)
        VALUES (gen_random_uuid(), ${subscription}, ${envelope.id}::uuid, ${id}, now() + interval '1 minute')`;
      const real = globalThis.fetch;
      const lookup = spyOn(registry, "getCapability").mockImplementation(provider);
      // Here Core signs without the dependencies above.
      const sign = spyOn(issuance, "issueInvocationToken");
      const send = spyOn(globalThis, "fetch").mockImplementation((async (url: string | URL | Request, init?: RequestInit) =>
        String(url).startsWith(`http://${BOXES}.test`) ? deliver(new Request(url, init)) : real(url, init)) as typeof fetch);
      try {
        return await authorizeResourceEvent("core", binding, envelope);
      } catch (error) {
        // The application refuses a call that is no longer valid, and Cloud tries the event again later.
        if (!String(error).includes("UNAUTHORIZED")) throw error;
        return false;
      } finally {
        signed += sign.mock.calls.length;
        sign.mockRestore();
        send.mockRestore();
        lookup.mockRestore();
      }
    },
    "the download of a file": async ({ mandate }, id) => {
      const stream = await offer(mandate, id);
      return stream !== null && received(await transfer(mandate, stream));
    },
  };
  /** Tries every way. The answer of the application and what it did have to agree. */
  const reaches = async (of: Of, id: string) => {
    const result: Record<string, boolean> = {};
    for (const [way, go] of Object.entries(ways)) {
      const before = opened.length;
      result[way] = await go(of, id);
      expect(opened.length > before, way).toBe(result[way]!);
    }
    return result;
  };
  const every = (value: boolean) => Object.fromEntries(Object.keys(ways).map((way) => [way, value]));

  const addBox = (): string => {
    const id = `box-${++count}`;
    grants.set(id, []);
    return id;
  };
  /** Shares with the agent: for a personal one that is its person. Returns what takes it back. */
  const share = async (id: string, agent: Agent, permission: "read" | "write" | "admin" = "read") => {
    const principal = agent.ownerUserId
      ? { type: "user" as const, userId: agent.ownerUserId }
      : { type: "service_account" as const, serviceAccountId: agent.accountId };
    const access = valueOf(await createAccess({ principal, permission }));
    grants.get(id)!.push(access.id);
    return async () => {
      await deleteAccess({ id: access.id });
    };
  };
  const add = async (kind: AgentKind): Promise<Agent> => {
    if (kind === "team") return agents.addTeam();
    if (kind === "private_chats") return agents.addPrivateChats();
    const person = await agents.addPerson("Anna Berger");
    // Not the default one, so it can be deleted.
    await agents.addPersonal(person);
    return agents.addPersonal(person);
  };

  beforeAll(async () => {
    for (const id of ["core", BOXES, WORKSHOP])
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
  });
  afterEach(async () => {
    [onTheWay, during, knowsAgents] = [undefined, undefined, true];
    await agents.cleanUp();
  });

  /** What ends the work of an agent, and what makes it possible again. */
  type End = { stop: (agent: Agent) => Promise<unknown>; undo?: (agent: Agent) => Promise<unknown>; only?: AgentKind };
  const person = (agent: Agent, change: string) =>
    sql.unsafe(`UPDATE auth.users SET ${change} WHERE id = '${agent.ownerUserId}'`).execute();
  const ends: Record<string, End> = {
    "its account is disabled": {
      stop: (agent) => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${agent.accountId}::uuid`.execute(),
      undo: (agent) => sql`UPDATE auth.service_accounts SET status = 'active' WHERE id = ${agent.accountId}::uuid`.execute(),
    },
    "it is deleted": { stop: (agent) => sql`DELETE FROM ai.agents WHERE id = ${agent.id}::uuid`.execute() },
    "its person is locked": {
      only: "personal",
      stop: (agent) => person(agent, "status = 'locked'"),
      undo: (agent) => person(agent, "status = 'active'"),
    },
    "its person was ended": {
      only: "personal",
      stop: (agent) => person(agent, "account_expires = '2000-01-01T00:00:00Z'"),
      undo: (agent) => person(agent, "account_expires = NULL"),
    },
    "its person has expired by itself, which writes nothing": {
      only: "personal",
      stop: (agent) =>
        sql.begin(async (tx) => {
          await tx`SET LOCAL session_replication_role = replica`;
          await tx`UPDATE auth.users SET account_expires = '2000-01-01T00:00:00Z' WHERE id = ${agent.ownerUserId}::uuid`;
        }),
      undo: (agent) => person(agent, "account_expires = NULL"),
    },
    "its person is removed": {
      only: "personal",
      stop: (agent) => sql`DELETE FROM auth.users WHERE id = ${agent.ownerUserId}::uuid`.execute(),
    },
  };

  for (const kind of KINDS) {
    test(`${kind}: a place that is shared, not shared, and no longer shared`, async () => {
      const agent = await add(kind);
      const of = await underMandate(agent);
      const [shared, other] = [addBox(), addBox()];
      const takeBack = await share(shared, agent);
      // Somebody else, and for a personal agent its own account, which has no access of its own.
      await share(other, await agents.addTeam());
      expect(await reaches(of, shared)).toEqual(every(true));
      expect(await reaches(of, other)).toEqual(every(false));
      await takeBack();
      expect(await reaches(of, shared)).toEqual(every(false));
    });

    for (const [what, { stop, undo, only }] of Object.entries(ends)) {
      if (only && only !== kind) continue;
      test(`${kind}: ${what}`, async () => {
        const agent = await add(kind);
        const id = addBox();
        await share(id, agent);
        const before = await underMandate(agent);
        expect(await reaches(before, id)).toEqual(every(true));
        await stop(agent);
        const calls = signed;
        expect(await reaches(before, id)).toEqual(every(false));
        // Core signs nothing any more, so this does not depend on the application.
        expect(signed).toBe(calls);
        if (!undo) return;
        await undo(agent);
        if (kind !== "personal") {
          expect(await reaches(before, id)).toEqual(every(true));
          return;
        }
        expect(await reaches(before, id)).toEqual(every(false));
        await resumeAgentMandates(agent.ownerUserId!);
        const now = await underMandate(agent);
        expect(await reaches(now, id)).toEqual(every(true));
        // Whatever still has the old revision is refused. The check of a place names only the agent.
        expect(await reaches(before, id)).toEqual({ ...every(false), "the check of a place": true });
      });
    }

    test(`${kind}: a call that is on its way when the agent is deleted is refused`, async () => {
      for (const [way, go] of Object.entries(ways)) {
        if (way === "the check of a place") continue;
        const agent = await add(kind);
        const id = addBox();
        await share(id, agent);
        const of = await underMandate(agent);
        const before = { signed, opened: opened.length };
        onTheWay = async () => {
          onTheWay = undefined;
          await ends["it is deleted"]!.stop(agent);
        };
        expect(await go(of, id), way).toBe(false);
        expect({ signed, opened: opened.length }, way).toEqual({ signed: before.signed + 1, opened: before.opened });
      }
    });

    test(`${kind}: a file that was offered before is refused after the agent was stopped or deleted, or lost the place`, async () => {
      for (const [what, { stop, undo, only }] of Object.entries({
        ...ends,
        "the place is no longer shared": { stop: async () => {} } as End,
      })) {
        if (only && only !== kind) continue;
        const agent = await add(kind);
        const id = addBox();
        const takeBack = await share(id, agent);
        const { mandate } = await underMandate(agent);
        const stream = await offer(mandate, id);
        if (!stream) throw new Error("No offer");
        expect(await received(await transfer(mandate, stream)), what).toBe(true);
        if (what === "the place is no longer shared") await takeBack();
        await stop(agent);
        expect(await received(await transfer(mandate, stream)), what).toBe(false);
        if (!undo || kind !== "personal") continue;
        await undo(agent);
        await resumeAgentMandates(agent.ownerUserId!);
        // Neither under the old revision nor under the new one.
        expect((await transfer(mandate, stream)).status, what).toBe(403);
        expect((await transfer((await underMandate(agent)).mandate, stream)).status, what).toBe(403);
      }
    });

    test(`${kind}: the application sees who acts, and how much at most`, async () => {
      const agent = await add(kind);
      const id = addBox();
      await share(id, agent, kind === "personal" ? "admin" : "write");
      const of = await underMandate(agent);
      const from = opened.length;
      expect(await reaches(of, id)).toEqual(every(true));
      const byCall = opened.slice(from).filter(({ authority }) => authority.actor.delegation);
      // A call, an event, and the file with its offer. The check of a place has no call for the agent.
      expect(byCall).toHaveLength(4);
      for (const { authority } of byCall) {
        expect(authority.actor).toMatchObject({
          kind: "service_account",
          serviceAccount: { id: agent.accountId },
          delegatedUser: agent.ownerUserId ? { id: agent.ownerUserId } : null,
          delegation: { credentialKind: "mandate", mandateId: of.mandate.mandateId, workloadType: "agent", workloadId: agent.shortId },
        });
        expect(actorCredentialScopeCeiling(authority, BOXES)).toBe(kind === "personal" ? "admin" : "write");
        for (const scope of ["read", "write"] as const) expect(hasCredentialScope(authority, BOXES, scope)).toBe(true);
      }
    });
  }

  test("an application that does not know agents yet refuses a shared one in every way, and only that one", async () => {
    knowsAgents = false;
    for (const kind of KINDS) {
      const agent = await add(kind);
      const id = addBox();
      await share(id, agent);
      expect(await reaches(await underMandate(agent), id), kind).toEqual(every(kind === "personal"));
    }
  });

  test("the limit of the sign-in from which the order came counts, also for a file", async () => {
    for (const kind of KINDS) {
      const agent = await add(kind);
      const id = addBox();
      await share(id, agent);
      const { mandate } = await underMandate(agent);
      const limited = (...scopes: string[]) => ({ ...mandate, signInLimit: { kind: "oauth" as const, scopes } });
      for (const [scopes, works] of [
        [["read"], true],
        [["openid"], false],
        [[], false],
      ] as const) {
        const from = opened.length;
        expect((await call(limited(...scopes), "box.read", id)).status === 200, `${kind} ${scopes}`).toBe(works);
        const stream = await offer(limited(...scopes), id);
        expect(stream !== null, `${kind} ${scopes}`).toBe(works);
        if (stream) expect(await received(await transfer(limited(...scopes), stream))).toBe(true);
        for (const { authority } of opened.slice(from)) expect(actorCredentialScopeCeiling(authority, BOXES)).toBe("read");
      }
      // An offer belongs to the sign-in of its order. Neither a narrower nor a wider one transfers the same file.
      const [free, small] = [await offer(mandate, id), await offer(limited("openid", "read"), id)];
      if (!free || !small) throw new Error("No offer");
      const before = signed;
      const key = { ...mandate, signInLimit: { kind: "api_key" as const, scopes: ["openid", "read"] } };
      for (const [stream, others] of [
        [free, [limited("openid"), limited("read"), limited("openid", "read"), key]],
        [small, [mandate, limited("read"), limited("openid", "read", "write"), limited(), key]],
      ] as const)
        for (const other of others)
          expect((await transfer(other, stream)).status, `${kind} ${JSON.stringify(other.signInLimit)}`).toBe(403);
      expect(signed).toBe(before);
      expect(await received(await transfer(mandate, free))).toBe(true);
      expect(await received(await transfer(limited("read", "openid"), small))).toBe(true);
    }
  });

  test("Core signs only with the decision of the agent's rules about this call", async () => {
    const agent = await add("team");
    const id = addBox();
    await share(id, agent);
    const { mandate } = await underMandate(agent);
    const stream = await offer(mandate, id);
    if (!stream) throw new Error("No offer");
    const before = signed;
    const refused: (AgentDecision | undefined)[] = [
      { level: "never", reason: "setting" },
      { level: "ask", reason: "setting" },
    ];
    for (const decision of refused) {
      expect((await call(mandate, "box.read", id, decision)).status).toBe(403);
      expect((await transfer(mandate, stream, decision)).status).toBe(403);
    }
    expect((await call({ ...mandate, actionApproval: "approved" }, "box.read", id, { level: "never", reason: "setting" })).status).toBe(
      403,
    );
    expect(signed).toBe(before);
    expect((await call({ ...mandate, actionApproval: "approved" }, "box.read", id, { level: "ask", reason: "setting" })).status).toBe(200);
  });

  test("the general ways for applications cannot use it: neither directly, nor as Code, nor by passing a call on", async () => {
    for (const kind of KINDS) {
      const agent = await add(kind);
      const id = addBox();
      await share(id, agent);
      const { mandate } = await underMandate(agent);
      const before = signed;
      const general = (extra: Partial<CapabilityDispatchParams>) =>
        dispatchCapability({
          request: new Request("http://core.test/capability", { method: "POST" }),
          kind: "queries",
          origin: "app",
          appId: BOXES,
          capabilityId: "box.read",
          input: { id },
          mandate,
          dependencies,
          ...extra,
        });
      expect((await general({})).status, kind).toBe(403);
      expect((await general({ mandate: { ...mandate, actionApproval: "approved" } })).status, kind).toBe(403);
      expect((await general({ codeRun: true, workloadRun: crypto.randomUUID() })).status, kind).toBe(403);
      expect((await general({ mandate: { ...mandate, ownerAppId: BOXES }, agentDecision: MAY })).status, kind).toBe(403);
      expect(signed, kind).toBe(before);

      // An application that handles a call of the agent asks another one on. Too little, and the same as for Code.
      const child = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });
      let passedOn: number | undefined;
      during = async (authorization) => {
        during = undefined;
        const response = await child.request("/invoke-child", {
          method: "POST",
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ targetApp: BOXES, capabilityId: "box.read", input: { id } }),
        });
        passedOn = response.status;
      };
      expect((await call(mandate, "box.read", id)).status, kind).toBe(200);
      expect(passedOn, kind).toBe(403);
      expect(signed, kind).toBe(before + 1);
    }
  });

  test("the decision for an agent opens no other mandate", async () => {
    const anna = await agents.addPerson();
    const policy = { version: 1 as const, apps: [BOXES], operations: ["capability.query:box.read"], actions: "deny" as const };
    const job: Mandate = valueOf(
      await mandates.create({
        subject: { type: "user", id: anna },
        ownerAppId: WORKSHOP,
        workloadType: `${WORKSHOP}.job`,
        workloadId: "job",
        policy,
        authority: { kind: "interactive", userId: anna },
      }),
    );
    const id = addBox();
    await share(id, { ...(await agents.addPersonal(anna)) });
    const mandate = { mandateId: job.id, mandateRevision: job.revision, ownerAppId: job.ownerAppId };
    const general = { ...mandate };
    expect((await call(general, "box.read", id)).status).toBe(403);
    const response = await dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "app",
      appId: BOXES,
      capabilityId: "box.read",
      input: { id },
      mandate: general,
      dependencies,
    });
    expect(response.status).toBe(200);
  });
});
