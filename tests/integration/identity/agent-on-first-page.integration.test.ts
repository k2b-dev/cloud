// Whichever page of the Assistant a person opens first, on the web or on the phone, Core gives them their agent. The pages
// come from the routes of the application, so a new page has to do the same.

import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { type Context, Hono, type Next } from "hono";
import { prepareAssistantPage } from "../../../apps/cloud/services/assistant/src/frontend/page.test-fixture";
import { aiRoutes } from "../../../packages/cloud/src/ai/routes";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createTestAppSession, createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { aiConfigRequestScope } from "../../../scripts/fixtures/ai-config-scope";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_first_page");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");
// After the fixture of the page, which prepares the renderer.
const { default: webRoutes } = await import("../../../apps/cloud/services/assistant/src/frontend");
const { pwaRoutes } = await import("../../../apps/cloud/services/assistant/src/pwa");

const ORIGIN = "https://cloud.example.test";
/** `/chats` on the web only leads to the start page. */
const REDIRECTS = ["/app/assistant/chats"];
const pagesOf = (base: string, routes: { routes: { method: string; path: string }[] }) =>
  [...new Set(routes.routes.filter(({ method }) => method === "GET").map(({ path }) => `${base}${path === "/" ? "" : path}`))]
    .filter((path) => !REDIRECTS.includes(path))
    .map((path) => path.replace(":codeId", "c_missing1").replace(":chat", "Missing1"));
const WEB = pagesOf("/app/assistant", webRoutes);
const PHONE = pagesOf("/pwa/assistant", pwaRoutes);

suiteFor(
  "database",
  "valkey",
  "nats",
)("the first page of the Assistant that a person opens", () => {
  useTestSettings({ "app.url": ORIGIN });
  const agents = prepareAgents();
  const page = prepareAssistantPage();
  const core = new Hono().route("/api/ai", aiRoutes);
  const asked: string[] = [];
  let coreAnswers = true;
  const fetchOther = globalThis.fetch;
  const transport = spyOn(globalThis, "fetch").mockImplementation((async (input: Request | URL | string, init?: RequestInit) => {
    // Everything else, such as the keys that prove a sign-in, comes from where it always comes from.
    if (!(input instanceof Request) || new URL(input.url).pathname !== "/api/ai/agents/default") return fetchOther(input, init);
    if (!coreAnswers) {
      asked.push("refused");
      return new Response(null, { status: 503 });
    }
    const headers = new Headers(input.headers);
    headers.set("x-forwarded-for", uniqueCallerAddress());
    const answer = await core.request(new Request(input, { headers }));
    asked.push(`${input.method} ${answer.status}`);
    return answer;
  }) as unknown as typeof fetch);
  beforeEach(() => void asked.splice(0));
  afterAll(async () => {
    transport.mockRestore();
    page.restore();
    await agents.cleanUp();
  });

  const app = new Hono()
    .use("*", aiConfigRequestScope)
    .use("*", async (c: Context, next: Next) => {
      c.set("runtime", { apps: [] });
      c.set("settings", { app: { name: "Example Cloud" } });
      await next();
    })
    .route("/app/assistant", webRoutes)
    .route("/pwa/assistant", pwaRoutes);
  const open = async (path: string, cookie: string) => {
    const response = await app.request(`${ORIGIN}${path}`, { headers: { cookie, "x-forwarded-for": uniqueCallerAddress() } });
    await response.text();
    return response.status;
  };
  /** The page of a chat that does not exist is a first page like the others. */
  const statusOf = (path: string) => (path.endsWith("/Missing1") ? 404 : 200);
  const agentsOf = (person: string) =>
    sql`SELECT name, is_default FROM ai.agents WHERE owner_user_id = ${person}::uuid`.values() as Promise<unknown[][]>;

  test("the routes name every page", () => {
    expect(WEB.sort()).toEqual(["/app/assistant", "/app/assistant/code/c_missing1", "/app/assistant/panel"]);
    expect(PHONE.sort()).toEqual([
      "/pwa/assistant",
      "/pwa/assistant/archive",
      "/pwa/assistant/c/Missing1",
      "/pwa/assistant/chats",
      "/pwa/assistant/new",
    ]);
  });

  for (const path of [...WEB, ...PHONE])
    test(`${path} gives an agent once, and the next opening does not ask Core`, async () => {
      const person = await agents.addPerson();
      const cookie = path.startsWith("/pwa/")
        ? `pwa_session=${(await createTestAppSession(person)).token}`
        : `session_token=${await createTestSession(person)}`;
      const status = statusOf(path);
      expect(await open(path, cookie)).toBe(status);
      expect(asked).toEqual(["POST 200"]);
      expect(await agentsOf(person)).toEqual([["Gustav", true]]);
      expect(await open(path, cookie)).toBe(status);
      expect(asked).toHaveLength(1);
      expect(await agentsOf(person)).toHaveLength(1);
    }, 60_000);

  test("the phone and the web at the same moment lead to one agent", async () => {
    const person = await agents.addPerson();
    const phone = `pwa_session=${(await createTestAppSession(person)).token}`;
    const web = `session_token=${await createTestSession(person)}`;
    expect(await Promise.all([open("/pwa/assistant", phone), open("/app/assistant", web)])).toEqual([200, 200]);
    expect(asked.every((answer) => answer === "POST 200")).toBe(true);
    expect(await agentsOf(person)).toEqual([["Gustav", true]]);
  }, 60_000);

  test("when Core refuses, the phone opens as before and asks again the next time", async () => {
    const person = await agents.addPerson();
    const cookie = `pwa_session=${(await createTestAppSession(person)).token}`;
    coreAnswers = false;
    try {
      expect(await open("/pwa/assistant", cookie)).toBe(200);
      expect(asked).toEqual(["refused"]);
      expect(await agentsOf(person)).toEqual([]);
    } finally {
      coreAnswers = true;
    }
    expect(await open("/pwa/assistant", cookie)).toBe(200);
    expect(await agentsOf(person)).toEqual([["Gustav", true]]);
  }, 60_000);

  test("somebody who has an agent opens the phone and Core is not asked", async () => {
    const person = await agents.addPerson();
    await agents.addPersonal(person, { name: "Helper" });
    const cookie = `pwa_session=${(await createTestAppSession(person)).token}`;
    for (const path of PHONE) expect(await open(path, cookie), path).toBe(statusOf(path));
    expect(asked).toEqual([]);
    expect(await agentsOf(person)).toEqual([["Helper", true]]);
  }, 60_000);
});
