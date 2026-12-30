// An account beside the session of its person, and the limit of a sign-in beside a mandate: a real application (Spaces)
// behind Core, also through a second application, and an application that is older than Core.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { decodeJwt } from "jose";
import { z } from "zod";
import accountsRoutes from "../../../apps/cloud/services/accounts/src/api";
import { createIdentityInvocationRoutes } from "../../../apps/cloud/services/core/src/api/identity-invocation";
import { spacesCapabilities } from "../../../apps/cloud/services/spaces/src/capabilities";
import { newShortId } from "../../../apps/cloud/services/spaces/src/lib/short-id";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import { createPersonalAgent, deletePersonalAgent, makeDefaultAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { approvalRoutes } from "../../../packages/cloud/src/api/approvals";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { dispatchCapabilityStream } from "../../../packages/cloud/src/api/capability-streams";
import { createIdentityChildInvocationRoutes } from "../../../packages/cloud/src/api/identity-child-invocation";
import meRoutes from "../../../packages/cloud/src/api/me";
import { actionReview } from "../../../packages/cloud/src/capabilities/reviews";
import { type CapabilityStream, defineCapabilities } from "../../../packages/cloud/src/contracts";
import { type AppAccessRule, appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { connections } from "../../../packages/cloud/src/runtime/connections";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import {
  type AuthContext,
  auth,
  type RequestAuthority,
  type RequestCaller,
  requireInvocation,
  resolveHistoryActors,
  type SignInLimit,
  userFromActor,
} from "../../../packages/cloud/src/server";
import { audit, serviceAccounts } from "../../../packages/cloud/src/services";
import { approvalAdminActor } from "../../../packages/cloud/src/services/approvals/authority";
import {
  delegateSessionToAccount,
  type InvocationAuthority,
  invocationAuthorityFromRequest,
  signInvocationToken,
  withSignInLimit,
} from "../../../packages/cloud/src/services/identity";
import { acceptedByLastRelease } from "../../../packages/cloud/src/services/identity/invocation-token.last-release.test-fixture";
import { resolveIssuanceAuthority } from "../../../packages/cloud/src/services/identity/issue-invocation";
import { withActiveIdentitySigner } from "../../../packages/cloud/src/services/identity/key-ring";
import { mandates } from "../../../packages/cloud/src/services/mandates";
import { createTestAppSession, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { historyActorLabel } from "../../../packages/cloud/src/shared";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { acceptanceProvider } from "../../../scripts/fixtures/code-acceptance-provider";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("delegated_call");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const HOP = "hopper";
const BOX = "paperbox";
const OLDER = "olderapp";
const OLDER_RESOURCES = "olderresources";
const PAPER = "paper";
const inOneMinute = () => new Date(Date.now() + 60_000).toISOString();
const paper = (direction: "read" | "write"): CapabilityStream => ({
  id: "paper-1",
  direction,
  mediaType: "text/plain",
  size: PAPER.length,
  expiresAt: inOneMinute(),
});
/** What an operation of a current application answers with 401 itself, after the application let the call in. */
const OWN_REFUSAL = "The bookkeeping service wants a new sign-in";
const Empty = z.object({}).strict();
/** The Actions that ask for a key against a repeated request. */
const KEYED = new Set(["task.create", "paper.write"]);
const common = { input: Empty, data: z.object({ admin: z.boolean().optional() }), openWorld: false } as const;
const change = {
  ...common,
  destructive: false,
  idempotency: "none",
  policy: { silent: "shared" },
  review: async () =>
    ok(
      actionReview(
        { locale: "en", sentence: { action: "Change", running: "Changing", done: "Changed", confirm: "Change", decline: "Cancel" } },
        {},
        { scope: BOX },
      ),
    ),
} as const;

/** An application with streams that shows whether it finds an administrator. */
const box = acceptanceProvider(
  BOX,
  defineCapabilities({
    protocolVersion: 2,
    queries: {
      "who.read": {
        ...common,
        title: "Who",
        description: "Whether the caller is an administrator",
        run: (_, { user }) => ok({ data: { admin: user?.roles.includes("admin") ?? false } }),
      },
      "paper.read": {
        ...common,
        title: "Read paper",
        description: "Reads the paper",
        run: () => ok({ data: {}, stream: paper("read") }),
        stream: { direction: "read", maxBytes: 100, read: async () => new Response(PAPER) },
      },
      "books.read": {
        ...common,
        title: "Read books",
        description: "Asks a service that does not know the caller",
        run: () => fail(err.unauthenticated(OWN_REFUSAL)),
      },
      "books.copy": {
        ...common,
        title: "Copy books",
        description: "Offers a copy that the service then refuses",
        run: () => ok({ data: {}, stream: paper("read") }),
        stream: {
          direction: "read",
          maxBytes: 100,
          read: async () => {
            throw err.unauthenticated(OWN_REFUSAL);
          },
        },
      },
    },
    actions: {
      "paper.write": {
        ...change,
        idempotency: "required",
        title: "Write paper",
        description: "Writes the paper",
        run: () => ok({ data: {}, stream: paper("write") }),
        stream: {
          direction: "write",
          maxBytes: 100,
          write: async (_, body) => {
            await new Response(body).text();
            return { data: {} };
          },
          status: async () => ({ state: "open" }),
          abort: async () => {},
        },
      },
      "box.administer": {
        ...change,
        title: "Administer",
        description: "Only for administrators",
        run: (_, { user }) =>
          user?.roles.includes("admin")
            ? ok({ data: {} })
            : { ok: false, error: { code: "FORBIDDEN", message: "Administrators only", status: 403 } },
      },
    },
  }),
);

suiteFor(
  "database",
  "valkey",
  "nats",
)("an account beside a session, and the limit beside a mandate", () => {
  const spaces = acceptanceProvider("spaces", spacesCapabilities);
  let anna = "";
  let bert = "";
  /** Runs after Core signed and before the application sees the call. */
  let beforeApp: (() => Promise<unknown>) | undefined;
  /** Runs in the first application before it asks the second one. */
  let beforeSecond: (() => Promise<unknown>) | undefined;
  let seen: { caller?: RequestCaller; authority?: RequestAuthority; token?: string; first?: number; second?: number; body?: unknown } = {};
  afterEach(() => {
    beforeApp = beforeSecond = undefined;
    seen = {};
  });

  const HOP_HASH = "a".repeat(64);
  const manifestOf = (appId: string) =>
    ({
      protocolVersion: 2,
      appId,
      manifestHash: HOP_HASH,
      types: [],
      actions: [],
      commands: [],
      queries: [
        {
          localId: "ask",
          title: "Ask",
          description: "Asks another application",
          schemaHash: HOP_HASH,
          openWorld: false,
          inputSchema: z.toJSONSchema(z.record(z.string(), z.json())),
          dataSchema: z.toJSONSchema(z.object({}).strict()),
        },
      ],
    }) satisfies typeof box.manifest;
  const manifests: Record<string, typeof box.manifest> = {
    spaces: spaces.manifest,
    [BOX]: box.manifest,
    [HOP]: manifestOf(HOP),
    [OLDER]: manifestOf(OLDER),
    [OLDER_RESOURCES]: manifestOf(OLDER_RESOURCES),
  };
  const asked = requireInvocation(() => ({ targetAppId: HOP, operation: "capability.query:ask", schemaHash: HOP_HASH }));
  const hop = new Hono<AuthContext>()
    .post("/api/_internal/capabilities/v1/queries/ask", auth.readOnly, asked, async (c) => {
      seen.caller = auth.getCaller(c);
      seen.authority = auth.getAuthority(c);
      seen.token = c.req.header("authorization")!.replace("Bearer ", "");
      await audit.record({ action: "test.delegated.hop", outcome: "allowed" });
      await beforeSecond?.();
      const { input } = z.object({ input: z.record(z.string(), z.unknown()) }).parse(await c.req.json());
      const answer = await core.request("/invoke-child", {
        method: "POST",
        headers: { authorization: c.req.header("authorization")!, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      seen.second = answer.status;
      seen.body = await answer.json();
      return c.json({ data: {} });
    })
    // A route that changes something and does not say that it only reads.
    .post("/change", asked, (c) => c.body(null, 204));
  /** The whole old check of the claims, and what this release answered. */
  const older = async (request: Request) =>
    acceptedByLastRelease(decodeJwt(request.headers.get("authorization")!.replace("Bearer ", "")))
      ? Response.json({ data: {} })
      : Response.json({ code: "UNAUTHORIZED", message: "A valid Cloud invocation is required" }, { status: 401 });

  const apps: Record<string, (request: Request) => Response | Promise<Response>> = {
    spaces: spaces.fetch,
    [BOX]: box.fetch,
    [HOP]: (request) => withRequestSql(request, () => hop.fetch(request)),
    [OLDER]: older,
    [OLDER_RESOURCES]: older,
  };
  const dependencies: NonNullable<CapabilityDispatchParams["dependencies"]> = {
    getCapability: async (appId) =>
      manifests[appId]
        ? {
            appId,
            appName: appId,
            appIcon: "ti ti-test-pipe",
            appDescription: "Fixture",
            endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
            manifest: manifests[appId],
          }
        : null,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      await beforeApp?.();
      const answer = await apps[new URL(request.url).hostname.replace(".test", "")]!(request);
      seen.first ??= answer.status;
      return answer;
    },
  };
  const core = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });

  type Caller = { authority: RequestAuthority } | { mandate: NonNullable<CapabilityDispatchParams["mandate"]> };
  const call = (
    caller: Caller,
    appId: string,
    kind: "queries" | "actions",
    capabilityId: string,
    params: Partial<CapabilityDispatchParams> = {},
  ) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", {
        method: "POST",
        headers: KEYED.has(capabilityId) ? { "idempotency-key": crypto.randomUUID() } : {},
      }),
      kind,
      origin: "http",
      appId,
      capabilityId,
      input: {},
      dependencies,
      ...caller,
      ...params,
    });
  const read = (caller: Caller, id: string) => call(caller, "spaces", "queries", "space.read", { input: { id } });
  const create = (caller: Caller, id: string, title: string) =>
    call(caller, "spaces", "actions", "task.create", { input: { title }, target: { type: "spaces.space", id } });
  /** From Core to the first application, and from there to the second one. */
  const through = async (caller: Caller, targetApp: string, capabilityId: string, input: object = {}) => {
    seen = {};
    await call(caller, HOP, "queries", "ask", { input: { targetApp, capabilityId, input } });
    return seen.second;
  };

  const createPerson = async (uid: string, displayName: string, admin = false) => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin) VALUES (${uid}, 'local', 'user', ${displayName}, ${admin}) RETURNING id`;
    return user!.id;
  };
  const agents = prepareAgents();
  /** The account of a new personal agent, as Core finds it for a turn of this agent. */
  const accountOf = async (personId: string) => {
    const { accountId } = await agents.addPersonal(personId, { name: "Gustav" });
    return (await serviceAccounts.get({ id: accountId }))!;
  };
  /** The account of a personal key, which acts for its person in the same way. */
  const keyAccountOf = async (personId: string) => {
    const account = await serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: personId });
    if (!account.ok) throw new Error(account.error.message);
    return account.data;
  };
  const signedIn = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
    seen.authority = auth.getAuthority(c);
    return c.body(null, 204);
  });
  const browserOf = async (personId: string) => {
    const cookie = `session_token=${await createTestSession(personId)}`;
    return ownAuthority({ cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" });
  };
  const phoneOf = async (personId: string) => {
    const { token } = await createTestAppSession(personId);
    return ownAuthority({ cookie: `pwa_session=${token}`, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" });
  };
  const ownAuthority = async (headers: Record<string, string>) => {
    expect((await signedIn.request("/", { headers })).status).toBe(204);
    return seen.authority!;
  };
  /** What Core will do for a turn of an agent: the person's own sign-in, and the account that acts for the person. */
  const delegated = async (personId: string) => delegateSessionToAccount(await browserOf(personId), await accountOf(personId));

  type Space = { id: string; shortId: string };
  const createSpace = async (name: string, principal: { user: string } | { account: string }): Promise<Space> => {
    const [space] = await sql<{ id: string; short_id: string }[]>`
      INSERT INTO spaces.spaces (short_id, name) VALUES (${newShortId()}, ${name}) RETURNING id, short_id`;
    await sql`INSERT INTO spaces.columns (short_id, space_id, name, rank, is_done) VALUES (${newShortId()}, ${space!.id}::uuid, 'Open', 1024, false)`;
    const [access] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, service_account_id, permission)
      VALUES (${"user" in principal ? principal.user : null}::uuid, ${"account" in principal ? principal.account : null}::uuid, 'write') RETURNING id`;
    await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space!.id}::uuid, ${access!.id}::uuid)`;
    return { id: space!.id, shortId: space!.short_id };
  };
  const titles = async (space: Space) =>
    (await sql<{ title: string }[]>`SELECT title FROM spaces.items WHERE space_id = ${space.id}::uuid ORDER BY title`).map(
      ({ title }) => title,
    );

  const OPERATIONS = [
    "capability.query:space.read",
    "capability.action.run:task.create",
    "capability.query:ask",
    "capability.query:who.read",
    "capability.query:books.read",
    "capability.action.run:box.administer",
  ];
  /** An order of the person that runs without a sign-in, and the limit of the sign-in it came from. */
  const order = async (personId: string) => {
    const created = await mandates.create({
      authority: { kind: "admin", userId: personId },
      subject: { type: "user", id: personId },
      ownerAppId: "core",
      workloadType: "fixture.report",
      workloadId: crypto.randomUUID(),
      policy: { version: 1, apps: ["spaces", HOP, BOX, OLDER, OLDER_RESOURCES], operations: OPERATIONS, actions: "require_approval" },
    });
    if (!created.ok) throw new Error(created.error.message);
    const { id, revision, workloadType, workloadId } = created.data;
    const claims: InvocationAuthority = {
      sub: personId,
      principal_type: "user",
      access_subject_type: "user",
      access_subject_id: personId,
      credential_kind: "mandate",
      scopes: [],
      mandate_id: id,
      mandate_revision: revision,
      workload_type: workloadType,
      workload_id: workloadId,
    };
    return {
      claims,
      with: (signInLimit?: SignInLimit): Caller => ({
        mandate: {
          mandateId: id,
          mandateRevision: revision,
          ownerAppId: "core",
          actionApproval: "approved",
          ...(signInLimit ? { signInLimit } : {}),
        },
      }),
    };
  };
  const hashOf = (appId: string, kind: "queries" | "actions", capabilityId: string) =>
    manifests[appId]![kind].find(({ localId }) => localId === capabilityId)!.schemaHash;
  /** Signed with Core's real key, but without any of the checks before it: only the application decides. */
  const signed = (authority: InvocationAuthority, appId: string, kind: "queries" | "actions", capabilityId: string) =>
    signedFor(
      authority,
      appId,
      `capability.${kind === "queries" ? "query" : "action.run"}:${capabilityId}`,
      hashOf(appId, kind, capabilityId),
    );
  const signedFor = (authority: InvocationAuthority, targetAppId: string, operation: string, schemaHash: string | null) =>
    withActiveIdentitySigner("invocation", async (signer) => {
      const { token } = await signInvocationToken({
        targetAppId,
        callingAppId: "core",
        operation,
        schemaHash,
        authority,
        signer,
        issuer: signer.issuer,
      });
      return token;
    });
  const direct = async (
    authority: InvocationAuthority,
    appId: string,
    kind: "queries" | "actions",
    capabilityId: string,
    options: { path?: string; body?: unknown; stream?: CapabilityStream; token?: string } = {},
  ) => {
    const headers = new Headers({
      authorization: `Bearer ${options.token ?? (await signed(authority, appId, kind, capabilityId))}`,
      "x-cloud-capability-schema-hash": hashOf(appId, kind, capabilityId),
      "content-type": "application/json",
      ...(KEYED.has(capabilityId) ? { "idempotency-key": crypto.randomUUID() } : {}),
    });
    if (options.stream) headers.set("x-cloud-stream-offer", Buffer.from(JSON.stringify(options.stream)).toString("base64url"));
    const path = options.path ?? `/api/_internal/capabilities/v1/${kind}/${capabilityId}`;
    const answer = await apps[appId]!(
      new Request(`http://${appId}.test${path}`, {
        method: "POST",
        headers,
        body: options.stream ? (options.stream.direction === "write" ? PAPER : null) : JSON.stringify(options.body ?? { input: {} }),
      }),
    );
    return answer.status;
  };
  const streamPath = (kind: "queries" | "actions", capabilityId: string, verb: string) =>
    `/api/_internal/capabilities/v1/streams/${kind}/${capabilityId}/${verb}`;

  let olderServer: ReturnType<typeof Bun.serve>;
  let olderIsBroken = false;
  beforeAll(async () => {
    anna = await createPerson("delegated-anna", "Anna Berger", true);
    bert = await createPerson("delegated-bert", "Bert Muster");
    olderServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const claims = decodeJwt(request.headers.get("authorization")!.replace("Bearer ", ""));
        // Core also asks about a subject alone, before it knows the mandate.
        const alone = claims.credential_kind === "mandate" && !claims.mandate_id;
        const mandate = alone ? { mandate_id: bert, mandate_revision: 1, workload_type: "any", workload_id: "any" } : {};
        const known = !olderIsBroken && acceptedByLastRelease({ ...claims, ...mandate, token_use: "invocation" });
        return new Response(null, { status: known ? 204 : 401 });
      },
    });
    const register = (id: string, access: AppAccessRule, baseUrl = `http://${id}.test`) =>
      appRegistry().upsert({
        key: `apps/${id}`,
        value: { id, name: id, icon: "ti ti-test-pipe", description: "Fixture", baseUrl, routes: [`/api/${id}`, `/app/${id}`], access },
      });
    for (const id of ["core", "spaces", HOP, BOX, OLDER]) await register(id, appAccess.signedIn());
    await register(OLDER_RESOURCES, { kind: "resources", adapters: ["paper"] }, olderServer.url.origin);
  });
  afterAll(async () => {
    await olderServer?.stop(true);
    for (const id of ["core", "spaces", HOP, BOX, OLDER, OLDER_RESOURCES]) await appRegistry().delete({ key: `apps/${id}` });
  });

  describe("an account beside the session of its person", () => {
    test.each([
      ["agent, browser", accountOf, browserOf],
      ["agent, mobile app", accountOf, phoneOf],
      ["personal key, browser", keyAccountOf, browserOf],
    ] as const)(
      "reads and writes in a real application as its person may, and nothing that only the account or somebody else may (%s)",
      async (_name, account, signIn) => {
        const caller = { authority: delegateSessionToAccount(await signIn(anna), await account(anna)) };
        const accountId = invocationAuthorityFromRequest(caller.authority).sub;
        const hers = await createSpace("Of Anna", { user: anna });
        const his = await createSpace("Of Bert", { user: bert });
        // Nobody can share with the account of an agent, so only the account of a key can have an entry of its own.
        const others = account === accountOf ? [his] : [his, await createSpace("Of the account", { account: accountId })];
        expect((await read(caller, hers.shortId)).status).toBe(200);
        const created = await create(caller, hers.shortId, "Written by the account");
        expect(created.status, await created.clone().text()).toBe(200);
        expect(await titles(hers)).toEqual(["Written by the account"]);
        for (const space of others) {
          expect([403, 404]).toContain((await read(caller, space.shortId)).status);
          expect((await create(caller, space.shortId, "Not allowed")).ok).toBe(false);
          expect(await titles(space)).toEqual([]);
        }
        // The same answers for the person alone, and through a second application.
        const alone = { authority: await signIn(anna) };
        for (const space of [hers, ...others]) {
          const { status } = await read(alone, space.shortId);
          expect((await read(caller, space.shortId)).status).toBe(status);
          expect(await through(caller, "spaces", "space.read", { id: space.shortId })).toBe(status);
        }
      },
    );

    test("an application learns the account, the person and the sign-in of the person", async () => {
      const authority = await delegated(anna);
      expect(await through({ authority }, BOX, "who.read")).toBe(200);
      expect(seen.body).toMatchObject({ data: { admin: true } });
      expect(seen.caller).toMatchObject({
        account: { kind: "service_account", name: "Gustav", ownerName: "Anna Berger" },
        person: { id: anna },
        credential: { kind: "session", id: null, scopes: null },
        relayedBy: "core",
        mandate: null,
        signInLimit: null,
      });
      expect(seen.authority).toMatchObject({ credentialKind: "invocation", scopes: [], accessSubject: { type: "user", userId: anna } });
    });

    test("beside the mobile app it never acts as an administrator", async () => {
      const authority = delegateSessionToAccount(await phoneOf(anna), await accountOf(anna));
      expect(await through({ authority }, BOX, "who.read")).toBe(200);
      expect(seen.caller?.credential?.kind).toBe("mobile");
      expect(seen.caller?.person?.roles).not.toContain("admin");
      expect(seen.body).toMatchObject({ data: { admin: false } });
      expect((await call({ authority }, BOX, "actions", "box.administer")).status).toBe(403);
      expect((await call({ authority: await delegated(anna) }, BOX, "actions", "box.administer")).status).toBe(200);
    });

    test("a history names the person and the account, as for every account that acts for its person", async () => {
      const caller = { authority: await delegated(anna) };
      const accountId = invocationAuthorityFromRequest(caller.authority).sub;
      await sql`DELETE FROM audit.events WHERE action = 'test.delegated.hop'`;
      await through(caller, BOX, "who.read");
      const [entry] = (await audit.list({ filter: { action: "test.delegated.hop" }, pagination: { page: 1, perPage: 10 } })).items;
      expect(entry!.actor).toMatchObject({ userId: anna, account: { kind: "service_account", id: accountId } });
      const [named] = await resolveHistoryActors([{ account: entry!.actor.account, personId: entry!.actor.userId }], { locale: "en" });
      expect(historyActorLabel(named!, "en")).toBe("Anna Berger via Gustav");
      const space = await createSpace("With a history", { user: anna });
      expect((await create(caller, space.shortId, "Through Core")).status).toBe(200);
      // Spaces keeps only the account, as for every account that acts for its person.
      const [event] = await sql<Record<string, unknown>[]>`SELECT * FROM spaces.activity_events WHERE space_id = ${space.id}::uuid LIMIT 1`;
      expect(Object.values(event!)).toEqual(expect.arrayContaining(["service_account", accountId]));
    });

    test("a stream reads and writes as for the person, also after the session was renewed", async () => {
      const account = await accountOf(anna);
      const before = delegateSessionToAccount(await browserOf(anna), account);
      const after = delegateSessionToAccount(await browserOf(anna), account);
      for (const [kind, capabilityId, verb] of [
        ["queries", "paper.read", "read"],
        ["actions", "paper.write", "write"],
      ] as const) {
        const offered = await call({ authority: before }, BOX, kind, capabilityId);
        expect(offered.status).toBe(200);
        const { stream } = z.object({ stream: z.object({ id: z.string() }) }).parse(await offered.json());
        const transfer = (authority: RequestAuthority) =>
          dispatchCapabilityStream(
            new Request("http://core.test/stream", {
              method: "POST",
              headers: { "x-cloud-stream-id": stream.id },
              ...(verb === "write" ? { body: PAPER } : {}),
            }),
            authority,
            verb,
            dependencies,
          );
        // Neither the person alone nor another account of the person continues it.
        expect((await transfer(await browserOf(anna))).status).toBe(403);
        expect((await transfer(await delegated(anna))).status).toBe(403);
        expect((await transfer(after)).status).toBe(200);
      }
    });

    describe("the call ends where a call of the person or of the account ends today", () => {
      const both = [accountOf, keyAccountOf];
      const endings: [
        string,
        (ids: { person: string; account: string; authority: RequestAuthority }) => Promise<unknown>,
        { first: number; accounts?: (typeof accountOf)[] },
      ][] = [
        // As for the person alone, a signed call lives out its 30 seconds. The next step asks the session again.
        [
          "session revoked",
          ({ person }) => sql`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${person}::uuid`,
          { first: 200 },
        ],
        ["person locked", ({ person }) => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`, { first: 401 }],
        [
          "person expired",
          ({ person }) => sql`UPDATE auth.users SET account_expires = now() - interval '1 second' WHERE id = ${person}::uuid`,
          { first: 401 },
        ],
        ["person deleted", ({ person }) => sql`DELETE FROM auth.users WHERE id = ${person}::uuid`, { first: 401 }],
        [
          "account disabled",
          ({ account }) => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`,
          { first: 401 },
        ],
        [
          "agent ended",
          async ({ person, account }) => {
            // The default agent ends only after another one took its place.
            const next = await createPersonalAgent({ userId: person, name: "Helper" });
            if (!next.ok) throw new Error(next.error.message);
            expect((await makeDefaultAgent({ userId: person, shortId: next.data.shortId })).ok).toBe(true);
            const [ended] = await sql<
              { shortId: string }[]
            >`SELECT short_id AS "shortId" FROM ai.agents WHERE account_id = ${account}::uuid`;
            expect((await deletePersonalAgent({ userId: person, shortId: ended!.shortId })).ok).toBe(true);
          },
          { first: 401, accounts: [accountOf] },
        ],
        // The database lets nobody delete the account of an agent alone, or give it to somebody else.
        [
          "account deleted",
          ({ account }) => sql`DELETE FROM auth.service_accounts WHERE id = ${account}::uuid`,
          { first: 401, accounts: [keyAccountOf] },
        ],
        [
          "account of somebody else now",
          ({ account }) => sql`UPDATE auth.service_accounts SET delegated_user_id = ${bert}::uuid WHERE id = ${account}::uuid`,
          { first: 401, accounts: [keyAccountOf] },
        ],
      ];
      const cases = endings.flatMap(([name, end, { first, accounts = both }]) =>
        accounts.map((account) => [name, account === accountOf ? "personal agent" : "personal key", end, first, account] as const),
      );
      test.each(cases)("%s (%s)", async (_name, _kind, end, first, account) => {
        const start = async () => {
          const person = await createPerson(`ends-${crypto.randomUUID()}`, "Mia Muster");
          const authority = delegateSessionToAccount(await browserOf(person), await account(person));
          return { authority, end: () => end({ person, account: invocationAuthorityFromRequest(authority).sub, authority }) };
        };
        const atFirst = await start();
        beforeApp = atFirst.end;
        await call({ authority: atFirst.authority }, HOP, "queries", "ask", {
          input: { targetApp: BOX, capabilityId: "who.read", input: {} },
        });
        expect(seen.first).toBe(first);
        beforeApp = undefined;
        const atSecond = await start();
        beforeSecond = atSecond.end;
        expect(await through({ authority: atSecond.authority }, BOX, "who.read")).toBe(403);
        beforeSecond = undefined;
        // Nor does Core sign the next call.
        if (first === 401) expect((await call({ authority: atSecond.authority }, BOX, "queries", "who.read")).status).not.toBe(200);
      });
    });

    test("it stays a passed-on call: no approval, no key, no sign-in and nothing that asks for a sign-in, also for an administrator", async () => {
      const authority = await delegated(anna);
      await through({ authority }, BOX, "who.read");
      expect(seen.caller?.person?.roles).toContain("admin");
      // Addressed to Core itself, so that nothing but the kind of the call stops it.
      const token = await signedFor(invocationAuthorityFromRequest(authority), "core", "capability.query:ask", HOP_HASH);
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
      const post = (routes: { request: (path: string, init: RequestInit) => Response | Promise<Response> }, path: string, body: object) =>
        routes.request(path, { method: "POST", headers, body: JSON.stringify(body) });
      const keys = async () => (await sql`SELECT id FROM auth.service_account_credentials`).length;
      const before = await keys();
      const attempts = {
        approval: await post(approvalRoutes, `/${crypto.randomUUID()}/decision`, { approved: true }),
        "own key": await post(meRoutes, "/api-keys", { name: "Mine", expiresAt: inOneMinute() }),
        password: await post(meRoutes, "/password", { currentPassword: "one", newPassword: "two" }),
        "lasting order": await post(meRoutes, "/mandates", {}),
        "sign out everywhere": await post(meRoutes, "/sign-ins/sign-out-others", {}),
        "sign-in link of somebody": await post(accountsRoutes, `/users/${bert}/login-token`, {}),
        "service account": await post(accountsRoutes, "/service-accounts", { name: "Second" }),
      };
      expect(Object.fromEntries(Object.entries(attempts).map(([name, { status }]) => [name, status]))).toEqual(
        Object.fromEntries(Object.keys(attempts).map((name) => [name, 401])),
      );
      expect(await keys()).toBe(before);
      // Code that gets the authority inside an application or in Core refuses as well.
      expect(approvalAdminActor(anna, seen.authority!)).toBeNull();
      expect(approvalAdminActor(anna, authority)).toBeNull();
      expect(approvalAdminActor(anna, await browserOf(anna))).not.toBeNull();
    });
  });

  describe("the limit of a sign-in beside a mandate", () => {
    const READING: SignInLimit[] = [
      { kind: "oauth", scopes: ["read"] },
      { kind: "api_key", scopes: ["read"] },
    ];

    test("without a limit an order does everything as today", async () => {
      const caller = (await order(anna)).with();
      const space = await createSpace("Order without a limit", { user: anna });
      expect((await read(caller, space.shortId)).status).toBe(200);
      expect((await call(caller, BOX, "actions", "box.administer")).status).toBe(200);
      expect(await through(caller, "spaces", "space.read", { id: space.shortId })).toBe(200);
      expect(seen.caller).toMatchObject({ credential: null, signInLimit: null });
      expect(decodeJwt(seen.token!)).not.toHaveProperty("sign_in_limit");
    });

    test.each(READING)("with a limit to reading ($kind) a query works and every change is refused by Core", async (limit) => {
      const caller = (await order(anna)).with(limit);
      const space = await createSpace("Reading order", { user: anna });
      expect((await read(caller, space.shortId)).status).toBe(200);
      const refused = await call(caller, BOX, "actions", "box.administer");
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "FORBIDDEN", message: "Insufficient credential scope" });
    });

    test.each(READING)("the application itself refuses every change under a limit to reading ($kind)", async (limit) => {
      const { claims } = await order(anna);
      const limited = withSignInLimit(claims, limit);
      const space = await createSpace("Asked directly", { user: anna });
      const task = { body: { input: { title: "Refused" }, target: { type: "spaces.space", id: space.shortId } } };
      const statuses = async (authority: InvocationAuthority) => ({
        query: await direct(authority, "spaces", "queries", "space.read", { body: { input: { id: space.shortId } } }),
        action: await direct(authority, "spaces", "actions", "task.create", task),
        route: await direct(authority, HOP, "queries", "ask", { path: "/change" }),
        "stream that reads": await direct(authority, BOX, "queries", "paper.read", {
          path: streamPath("queries", "paper.read", "read"),
          stream: paper("read"),
        }),
        "stream that writes": await direct(authority, BOX, "actions", "paper.write", {
          path: streamPath("actions", "paper.write", "write"),
          stream: paper("write"),
        }),
        administration: await direct(authority, BOX, "actions", "box.administer"),
      });
      expect(await statuses(limited)).toEqual({
        query: 200,
        action: 403,
        route: 403,
        "stream that reads": 200,
        "stream that writes": 403,
        administration: 403,
      });
      expect(await titles(space)).toEqual([]);
      expect(await statuses(claims)).toEqual({
        query: 200,
        action: 200,
        route: 204,
        "stream that reads": 200,
        "stream that writes": 200,
        administration: 200,
      });
    });

    test("a limit takes the administrator role away exactly where the sign-in of the program would lose it", async () => {
      const { claims } = await order(anna);
      const program: InvocationAuthority = {
        sub: anna,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: anna,
        credential_kind: "oauth",
        oauth_client_id: "cloud-cli",
        credential_expires_at: inOneMinute(),
        scopes: [],
      };
      const isAdmin = async (authority: InvocationAuthority) =>
        userFromActor((await resolveIssuanceAuthority(authority, "core", sql))?.actor)?.roles.includes("admin");
      for (const [scopes, admin] of [
        [[], false],
        [["openid"], false],
        [[`${BOX}:read`], false],
        [["read"], true],
        [["admin"], true],
      ] as [string[], boolean][]) {
        expect(await isAdmin({ ...program, scopes }), `program ${scopes}`).toBe(admin);
        expect(await isAdmin(withSignInLimit(claims, { kind: "oauth", scopes })), `limit ${scopes}`).toBe(admin);
      }
      expect(await isAdmin(claims)).toBe(true);
    });

    test("the second application has the same limit, and one that names only one application opens no other", async () => {
      const task = await order(anna);
      const space = await createSpace("Second application", { user: anna });
      const ask = (scopes: string[], app = BOX, id = "who.read", input = {}) =>
        through(task.with({ kind: "api_key", scopes }), app, id, input);
      expect(await ask(["read"], "spaces", "space.read", { id: space.shortId })).toBe(200);
      expect(seen.caller?.signInLimit).toEqual({ kind: "api_key", scopes: ["read"] });
      // An application checks its scopes under the name of its own process. Here all share the one of this test.
      const here = connections().appId;
      expect(await ask([`${here}:read`, `${HOP}:read`, `${BOX}:read`])).toBe(200);
      // The first application opens, but the limit goes on with the call.
      expect(await ask([`${here}:read`, `${HOP}:read`])).toBe(403);
      expect(seen.caller?.signInLimit?.scopes).toEqual([`${HOP}:read`, `${here}:read`].sort());
      // A list for another application, and an empty one, do not even open the first.
      for (const scopes of [["grids:read"], []]) {
        expect(await ask(scopes)).toBeUndefined();
        expect(seen.caller).toBeUndefined();
        for (const kind of ["api_key", "oauth"] as const)
          expect((await read(task.with({ kind, scopes }), space.shortId)).status, `${kind} ${scopes}`).toBe(403);
        const claims = withSignInLimit(task.claims, { kind: "api_key", scopes });
        expect(await direct(claims, "spaces", "queries", "space.read", { body: { input: { id: space.shortId } } })).toBe(403);
      }
      const forBox = withSignInLimit(task.claims, { kind: "api_key", scopes: [`${here}:write`, `${BOX}:write`] });
      expect(await direct(forBox, BOX, "actions", "box.administer")).toBe(200);
      const body = { input: { title: "Refused" }, target: { type: "spaces.space", id: space.shortId } };
      expect(await direct(forBox, "spaces", "actions", "task.create", { body })).toBe(403);
      expect(await titles(space)).toEqual([]);
    });

    test("nobody on the way widens or drops the limit", async () => {
      const task = await order(anna);
      const limit: SignInLimit = { kind: "api_key", scopes: ["read"] };
      const limited = withSignInLimit(task.claims, limit);
      const token = await signed(limited, BOX, "actions", "box.administer");
      const [header, payload, signature] = token.split(".") as [string, string, string];
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
      const { sign_in_limit: _dropped, ...without } = claims;
      for (const changed of [without, { ...claims, sign_in_limit: { kind: "api_key", scopes: ["admin"] } }]) {
        const forged = [header, Buffer.from(JSON.stringify(changed)).toString("base64url"), signature].join(".");
        expect(await direct(limited, BOX, "actions", "box.administer", { token: forged })).toBe(401);
      }
      // Without a limit a claim that somebody adds is not signed either.
      const plain = (await signed(task.claims, BOX, "queries", "who.read")).split(".") as [string, string, string];
      const added = { ...JSON.parse(Buffer.from(plain[1], "base64url").toString()), sign_in_limit: limit };
      const forged = [plain[0], Buffer.from(JSON.stringify(added)).toString("base64url"), plain[2]].join(".");
      expect(await direct(task.claims, BOX, "queries", "who.read", { token: forged })).toBe(401);
    });

    test("an application that asks Core for another call can name no account, no person and no limit", async () => {
      const caller = (await order(anna)).with({ kind: "api_key", scopes: ["read"] });
      const claims = [
        { signInLimit: { kind: "api_key", scopes: ["admin"] } },
        { sign_in_limit: null },
        { delegated_user_id: bert },
        { sub: bert },
        { authority: { sub: bert } },
      ];
      for (const extra of claims) {
        seen = {};
        await call(caller, HOP, "queries", "ask", { input: { targetApp: BOX, capabilityId: "who.read", input: {}, ...extra } });
        expect(seen.second, JSON.stringify(extra)).toBe(400);
      }
      // The other way, with a mandate of the application itself.
      const broker = createIdentityInvocationRoutes({
        authenticateWorkload: async () => ({
          appId: HOP,
          serviceAccountId: crypto.randomUUID(),
          credentialId: crypto.randomUUID(),
          scope: "identity:invoke",
        }),
        dispatchDependencies: dependencies,
      });
      for (const extra of [{}, ...claims]) {
        const answer = await broker.request("/invoke", {
          method: "POST",
          headers: { authorization: "Bearer workload", "x-cloud-app-id": HOP, "content-type": "application/json" },
          body: JSON.stringify({ kind: "query", targetApp: BOX, capabilityId: "who.read", input: {}, ...extra }),
        });
        const body = await answer.text();
        if (Object.keys(extra).length) expect(answer.status, body).toBe(400);
        else expect(body).not.toContain("VALIDATION_FAILED");
      }
    });
  });

  describe("an application that is older than Core", () => {
    const reason = (appId: string) => ({
      code: "APP_UPDATE_REQUIRED",
      message: expect.stringContaining(appId),
    });
    const warnings = async (work: () => Promise<Response>) => {
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const answer = await work();
        return { status: answer.status, body: await answer.json(), logged: JSON.stringify([...warn.mock.calls, ...log.mock.calls]) };
      } finally {
        warn.mockRestore();
        log.mockRestore();
      }
    };

    test("keeps the calls it knows, and for a new form Core says who must be updated", async () => {
      const task = await order(anna);
      const ask = (caller: Caller) => call(caller, OLDER, "queries", "ask");
      expect((await ask({ authority: await browserOf(anna) })).status).toBe(200);
      expect((await ask(task.with())).status).toBe(200);
      for (const caller of [{ authority: await delegated(anna) }, task.with({ kind: "oauth", scopes: ["read"] })]) {
        const { status, body, logged } = await warnings(() => ask(caller));
        expect(status).toBe(502);
        expect(body).toMatchObject(reason(OLDER));
        expect(logged).toContain("must be updated together with Core");
        expect(logged).toContain(OLDER);
      }
    });

    test("says the same when it cannot answer whether it may be opened", async () => {
      const { status, body, logged } = await warnings(async () =>
        call({ authority: await delegated(anna) }, OLDER_RESOURCES, "queries", "ask"),
      );
      expect(status).toBe(502);
      expect(body).toMatchObject(reason(OLDER_RESOURCES));
      expect(logged).toContain("must be updated together with Core");
      const limited = (await order(anna)).with({ kind: "api_key", scopes: ["read"] });
      expect((await call(limited, OLDER_RESOURCES, "queries", "ask")).status).toBe(502);
      const known = async () => call({ authority: await browserOf(anna) }, OLDER_RESOURCES, "queries", "ask");
      expect((await known()).status).toBe(200);
      // The same refusal of a call that it knows has another reason and keeps the old answer.
      olderIsBroken = true;
      const broken = await known();
      olderIsBroken = false;
      expect(broken.status).toBe(503);
      expect(await broken.json()).toMatchObject({ code: "app_access_unavailable" });
    });

    test("a current application that refuses the new form keeps its own text", async () => {
      const person = await createPerson("keeps-its-text", "Mia Muster");
      const authority = await delegated(person);
      beforeApp = () => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`;
      const answer = await call({ authority }, BOX, "queries", "who.read");
      expect(answer.status).toBe(401);
      expect(await answer.json()).toMatchObject({ code: "UNAUTHORIZED", message: "A valid Cloud invocation is required" });
    });

    test("an operation of a current application that answers 401 itself keeps its own text for every form", async () => {
      const task = await order(anna);
      const callers: [string, Caller][] = [
        ["person", { authority: await browserOf(anna) }],
        ["account", { authority: await delegated(anna) }],
        ["order", task.with()],
        ["order with the limit of a program", task.with({ kind: "oauth", scopes: ["read"] })],
        ["order with the limit of a key", task.with({ kind: "api_key", scopes: ["read"] })],
      ];
      for (const [name, caller] of callers) {
        const { status, body, logged } = await warnings(() => call(caller, BOX, "queries", "books.read"));
        expect(status, name).toBe(401);
        expect(body, name).toMatchObject({ code: "UNAUTHENTICATED", message: OWN_REFUSAL });
        expect(logged, name).not.toContain("must be updated together with Core");
        expect(await through(caller, BOX, "books.read"), name).toBe(401);
        expect(seen.body, name).toMatchObject({ code: "UNAUTHENTICATED", message: OWN_REFUSAL });
      }
    });

    // Core never passes on the 401 of a stream, because a browser would renew its session for it.
    test("a stream of a current application that answers 401 itself says the same for the account as for its person", async () => {
      const answers = [];
      for (const authority of [await browserOf(anna), await delegated(anna)]) {
        const offered = await call({ authority }, BOX, "queries", "books.copy");
        const { stream } = z.object({ stream: z.object({ id: z.string() }) }).parse(await offered.json());
        const { status, body, logged } = await warnings(() =>
          dispatchCapabilityStream(
            new Request("http://core.test/stream", { method: "POST", headers: { "x-cloud-stream-id": stream.id } }),
            authority,
            "read",
            dependencies,
          ),
        );
        expect(logged).not.toContain("must be updated together with Core");
        answers.push({ status, body });
      }
      expect(answers[0]).toMatchObject({ status: 502, body: { code: "STREAM_FAILED" } });
      expect(answers[1]).toEqual(answers[0]!);
    });
  });
});
