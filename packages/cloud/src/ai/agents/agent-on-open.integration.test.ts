import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { settleBackgroundIndexBuilds } from "../../services/concurrent-index";
import { createTestSession } from "../../services/session/session.test-fixture";
import { useTestSettings } from "../../services/settings/settings.test-fixture";
import { aiRoutes } from "../routes";
import { giveAgentOnOpen } from "./agent-on-open";
import { prepareAgents } from "./agents.test-fixture";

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
)("somebody opens the Assistant for the first time", () => {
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
