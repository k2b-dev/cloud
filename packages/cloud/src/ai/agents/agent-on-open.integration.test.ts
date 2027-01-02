import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import type { AuthContext, RequestAuthority } from "../../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { createTestSession } from "../../services/session/session.test-fixture";
import { useTestSettings } from "../../services/settings/settings.test-fixture";
import { aiRoutes } from "../routes";
import { giveAgentOnOpen } from "./agent-on-open";
import { agentRoutes } from "./agent-routes";
import { mandateOf, prepareAgents } from "./agents.test-fixture";
import { inEveryWay, WAYS } from "./chat-access.test-fixture";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_on_open");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database.drop();
  }, 60_000);
}
await import("../../../../../scripts/fixtures/authorization-preload");

const ORIGIN = "https://cloud.example.test";

/** The page of the Assistant asks Core over its route, with the sign-in of the person who opens it. */
suiteFor(
  "database",
  "valkey",
  "nats",
)("somebody opens the Assistant", () => {
  useTestSettings({ "app.url": ORIGIN });
  const agents = prepareAgents();
  const core = new Hono().route("/api/ai", aiRoutes);
  let anna: string;
  let session: string;
  const warnings = spyOn(console, "warn").mockImplementation(() => undefined);
  beforeAll(async () => {
    anna = await agents.addPerson();
    session = `session_token=${await createTestSession(anna)}`;
  }, 60_000);
  afterEach(async () => {
    warnings.mockClear();
    await agents.cleanUp();
    anna = await agents.addPerson();
    session = `session_token=${await createTestSession(anna)}`;
  });
  afterAll(() => warnings.mockRestore());

  const asked: { url: string; status: number }[] = [];
  const transport = async (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set("x-forwarded-for", uniqueCallerAddress());
    const response = await core.request(new Request(request, { headers }));
    asked.push({ url: new URL(request.url).pathname, status: response.status });
    return response;
  };
  const open = (caller: { cookie?: string; authorization?: string } = { cookie: session }, answer = transport) =>
    giveAgentOnOpen(anna, { ...caller, transport: answer }, 200);
  const agentsOfAnna = async () =>
    (await sql<{ name: string; is_default: boolean }[]>`SELECT name, is_default FROM ai.agents WHERE owner_user_id = ${anna}::uuid`).map(
      (agent) => ({ ...agent }),
    );
  const GUSTAV = { name: "Gustav", is_default: true };
  const lines = () => warnings.mock.calls.filter((line) => line.join(" ").includes("could not find or create the agent")).length;

  test("two windows at once lead to one agent, and nobody asks Core again", async () => {
    asked.length = 0;
    await Promise.all([open(), open()]);
    expect(asked).toEqual([
      { url: "/api/ai/agents/default", status: 200 },
      { url: "/api/ai/agents/default", status: 200 },
    ]);
    expect(await agentsOfAnna()).toEqual([GUSTAV]);
    await open();
    expect(asked).toHaveLength(2);
    expect(lines()).toBe(0);
  });

  test("a program that acts for the person and somebody who is not signed in create nothing", async () => {
    const keys = await personalApiKeys(anna, session.replace("session_token=", ""));
    asked.length = 0;
    for (const caller of [keys.full, keys.write, keys.read]) await open(caller);
    expect(asked.map(({ status }) => status)).toEqual([403, 403, 403]);
    await open({ cookie: "session_token=missing" });
    expect(asked.at(-1)?.status).toBe(401);
    expect(await agentsOfAnna()).toEqual([]);
    // Four failures are one line.
    expect(lines()).toBe(1);
    // It creates only for the person who asks, whatever else the request says.
    const ben = await agents.addPerson();
    const response = await core.request(`/api/ai/agents/default?userId=${ben}`, {
      method: "POST",
      headers: { cookie: session, origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
      body: JSON.stringify({ userId: ben }),
    });
    expect(response.status).toBe(200);
    expect(await agentsOfAnna()).toEqual([GUSTAV]);
    expect(await sql`SELECT 1 FROM ai.agents WHERE owner_user_id = ${ben}::uuid`).toHaveLength(0);
  });

  test("a Core that is older, refuses, fails or stays silent costs one line in the log, and the next opening tries again", async () => {
    await open();
    await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
    anna = await agents.addPerson();
    session = `session_token=${await createTestSession(anna)}`;
    const cores: Record<string, (request: Request) => Promise<Response>> = {
      older: async () => new Response("Not found", { status: 404 }),
      refuses: async () => Response.json({ message: "No" }, { status: 403 }),
      gone: () => Promise.reject(new Error("connection refused")),
      silent: (request) => new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason))),
    };
    for (const answer of Object.values(cores)) await open({ cookie: session }, answer);
    expect(lines()).toBe(1);
    expect(await agentsOfAnna()).toEqual([]);

    await open();
    expect(await agentsOfAnna()).toEqual([GUSTAV]);
    // After it worked, the next failure is worth a line again.
    anna = await agents.addPerson();
    await open({ cookie: session }, cores.older);
    expect(lines()).toBe(2);
  });

  /** Stops what the agents of Anna may do alone, as a lock that is over by now. */
  const lockForAWhile = async () => {
    for (const status of ["locked", "active"]) await sql`UPDATE auth.users SET status = ${status} WHERE id = ${anna}::uuid`;
  };
  const statesOfAnna = async () =>
    (
      await sql<{ state: string }[]>`SELECT mandate.state FROM auth.mandates mandate JOIN auth.service_accounts account
        ON account.id = mandate.subject_service_account_id WHERE account.owned_by_user_id = ${anna}::uuid AND mandate.workload_type = 'agent'`
    ).map(({ state }) => state);

  test("after a lock all agents go on with the next opening, and Cloud asks Core only then", async () => {
    for (let count = 0; count < 3; count++) await agents.addPersonal(anna);
    asked.length = 0;
    await open();
    expect(asked).toEqual([]);
    await lockForAWhile();
    session = `session_token=${await createTestSession(anna)}`;
    expect(await statesOfAnna()).toEqual(["paused", "paused", "paused"]);
    await Promise.all([open(), open()]);
    expect(asked.map(({ status }) => status)).toEqual([200, 200]);
    expect(await statesOfAnna()).toEqual(["active", "active", "active"]);
    await open();
    expect(asked).toHaveLength(2);
    expect(lines()).toBe(0);
  });

  test("a key and a Core that does not answer bring nothing back, the page opens, and the next opening tries again", async () => {
    await agents.addPersonal(anna);
    await lockForAWhile();
    session = `session_token=${await createTestSession(anna)}`;
    const keys = await personalApiKeys(anna, session.replace("session_token=", ""));
    asked.length = 0;
    for (const caller of [keys.full, keys.write, keys.read]) await open(caller);
    expect(asked.map(({ status }) => status)).toEqual([403, 403, 403]);
    await open({ cookie: session }, () => Promise.reject(new Error("connection refused")));
    await open({ cookie: session }, async () => new Response("Not found", { status: 404 }));
    expect(await statesOfAnna()).toEqual(["paused"]);
    expect(lines()).toBe(1);
    await open();
    expect(await statesOfAnna()).toEqual(["active"]);
  });

  test("only the person themselves brings them back: no program, agent, background job, app or administrator", async () => {
    const agent = await agents.addPersonal(anna);
    const ways = await inEveryWay(anna, agent.accountId);
    const admin = await agents.addPerson();
    await sql`UPDATE auth.users SET admin = true WHERE id = ${admin}::uuid`;
    const ofAdmin = (await inEveryWay(admin, (await agents.addPersonal(admin)).accountId)).browser;
    const ask = async (authority: RequestAuthority) => {
      const route = new Hono<AuthContext>()
        .use(async (c, next) => {
          c.set("actor", authority.actor);
          c.set("accessSubject", authority.accessSubject);
          c.set("credentialKind", authority.credentialKind);
          c.set("credentialScopes", [...authority.scopes]);
          if (authority.credentialProof) c.set("credentialProof", authority.credentialProof);
          await next();
        })
        .route("/", agentRoutes);
      // Whatever the request says, it is only about the person who asks.
      return (await route.request(`/default?userId=${anna}`, { method: "POST", body: JSON.stringify({ userId: anna }) })).status;
    };
    for (const [way, { inPerson }] of Object.entries(WAYS) as [keyof typeof WAYS, { inPerson: boolean }][]) {
      await lockForAWhile();
      const stopped = await mandateOf(agent.accountId);
      expect(await ask(ofAdmin), way).toBe(200);
      expect(await statesOfAnna(), way).toEqual(["paused"]);
      expect(await ask(ways[way]), way).toBe(inPerson ? 200 : 403);
      expect(await statesOfAnna(), way).toEqual([inPerson ? "active" : "paused"]);
      // An event or a job that was bound to the revision from before is bound to nothing now.
      expect((await mandateOf(agent.accountId))?.mandate_revision, way).toBe(stopped!.mandate_revision + (inPerson ? 1 : 0));
    }
  });

  test("somebody who closes the page meanwhile is no failure", async () => {
    // It worked before, so a failure would be reported.
    await open();
    anna = await agents.addPerson();
    const closed = new AbortController();
    closed.abort();
    const caller = { cookie: session, signal: closed.signal, transport: (request: Request) => Promise.reject(request.signal.reason) };
    await giveAgentOnOpen(anna, caller, 200);
    expect(lines()).toBe(0);
  });
});
