import { afterAll, beforeAll, expect, test } from "bun:test";
import { aiCapabilities } from "../../../apps/cloud/services/core/src/capabilities";
import { asAccount, inBrowser, inEveryWay } from "../../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import { deletePersonalAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import type { Principal } from "../../../packages/cloud/src/contracts";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import type { RequestAuthority } from "../../../packages/cloud/src/server";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { prepareAgents } from "../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../scripts/fixtures/app-registry";
import { acceptanceProvider } from "../../../scripts/fixtures/code-acceptance-provider";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_capability");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const KINDS = ["personal", "team", "private_chats"] as const;
type Kind = (typeof KINDS)[number];
type Level = "read" | "admin";

/** Another app reads a `core.agent` ref over Core, as it opens a link or asks whether somebody manages the target of its dialog. */
suiteFor(
  "database",
  "valkey",
  "nats",
)("the type core.agent", () => {
  useTestAppRegistry(["core"]);
  const agents = prepareAgents();
  const provider = acceptanceProvider("core", aiCapabilities);
  const shown = {} as Record<Kind, { id: string; shortId: string; name: string; accountId: string }>;
  const people: Record<string, string> = {};
  let byManager: Awaited<ReturnType<typeof inEveryWay>>;
  let program: string;

  const dependencies: NonNullable<CapabilityDispatchParams["dependencies"]> = {
    getCapability: async (appId) => ({
      appId,
      appName: appId,
      appIcon: "ti ti-test-pipe",
      appDescription: "Fixture",
      endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
      manifest: provider.manifest,
    }),
    fetch: async (input, init) => provider.fetch(new Request(input, init)),
  };
  const read = async (authority: RequestAuthority, id: string, origin: CapabilityDispatchParams["origin"] = "http") => {
    const answer = await dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin,
      appId: "core",
      capabilityId: "agent.read",
      input: { id },
      dependencies,
      authority,
    });
    const { requestId: _requestId, ...body } = await answer.json();
    return { status: answer.status, body };
  };
  /** What the caller may do with each agent. Whoever may do nothing gets exactly the answer for an agent that does not exist. */
  const levels = async (authority: RequestAuthority, origin?: CapabilityDispatchParams["origin"]) => {
    const unknown = await read(authority, "222222", origin);
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(404);
    const found: Partial<Record<Kind, Level>> = {};
    for (const kind of KINDS) {
      const answer = await read(authority, shown[kind].shortId, origin);
      if (answer.status === 200) found[kind] = answer.body.data.view.permission;
      else expect(answer, kind).toEqual(unknown);
    }
    return found;
  };

  beforeAll(async () => {
    for (const name of ["manager", "user", "stranger", "administrator"]) people[name] = await agents.addPerson(`Example ${name}`);
    await sql`UPDATE auth.users SET admin = true WHERE id = ${people.administrator!}::uuid`;
    const account = await serviceAccounts.createStandalone({ name: "Example program" });
    if (!account.ok) throw new Error(account.error.message);
    program = account.data.id;
    const grants: { principal: Principal; level: Level }[] = [
      { principal: { type: "user", userId: people.manager! }, level: "admin" },
      { principal: { type: "user", userId: people.user! }, level: "read" },
    ];
    shown.personal = await agents.addPersonal(people.manager!, { name: "Gustav" });
    shown.team = await agents.addTeam({
      name: "Lost and found",
      grants: [...grants, { principal: { type: "service_account", serviceAccountId: program }, level: "read" }],
    });
    shown.private_chats = await agents.addPrivateChats({ name: "Front desk", grants });
    byManager = await inEveryWay(people.manager!, shown.personal.accountId);
  }, 60_000);
  afterAll(() => agents.cleanUp());

  test("says what the person in front of the app may do, and a program of theirs never manages", async () => {
    const manages = { personal: "admin", team: "admin", private_chats: "admin" } as const;
    const uses = { personal: "read", team: "read", private_chats: "read" } as const;
    expect(await levels(byManager.browser)).toEqual(manages);
    expect(await levels(byManager.phone)).toEqual(manages);
    for (const way of ["OAuth program", "API key", "own agent"] as const) expect(await levels(byManager[way]), way).toEqual(uses);
    // The Assistant works for the person, who is not the one that asks.
    expect(await levels(byManager.browser, "assistant")).toEqual(uses);
    expect(await levels(await inBrowser(people.user!))).toEqual({ team: "read", private_chats: "read" });
    expect(await levels(await asAccount(program))).toEqual({ team: "read" });
  });

  test("is for everybody else the answer for an agent that does not exist, for an administrator too", async () => {
    expect(await levels(await inBrowser(people.stranger!))).toEqual({});
    expect(await levels(await inBrowser(people.administrator!))).toEqual({});
  });

  test("tells name, description, kind and picture, and nothing about its settings, people and account", async () => {
    await sql`UPDATE ai.agents SET summary = 'Answers questions about lost things.', instructions = 'Secret order'
      WHERE id = ${shown.team.id}::uuid`;
    const { status, body } = await read(byManager.browser, shown.team.shortId);
    expect(status).toBe(200);
    expect(body).toEqual({
      data: {
        view: { title: "Lost and found", permission: "admin" },
        id: shown.team.shortId,
        name: "Lost and found",
        description: "Answers questions about lost things.",
        kind: "team",
        avatar: null,
      },
      refs: [{ type: "core.agent", id: shown.team.shortId }],
    });
    for (const secret of ["Secret order", shown.team.id, shown.team.accountId, people.manager!, people.user!])
      expect(JSON.stringify(body)).not.toContain(secret);
  });

  test("ends with the agent", async () => {
    const before = await read(byManager.browser, "222222");
    // The first agent of a person is the default one, which stays as long as the person.
    await agents.addPersonal(people.user!, { name: "Gustav" });
    const own = await agents.addPersonal(people.user!, { name: "Helper" });
    const owner = await inBrowser(people.user!);
    expect((await read(owner, own.shortId)).status).toBe(200);
    expect((await deletePersonalAgent({ userId: people.user!, shortId: own.shortId })).ok).toBe(true);
    expect(await read(owner, own.shortId)).toEqual(before);
  });

  test("offers no way to start an agent or to change it", () => {
    expect(aiCapabilities.types.agent).toEqual({
      title: "Agent",
      description: "An agent that a person or a team works with.",
      icon: "ti ti-robot",
      reader: "agent.read",
    });
    expect(Object.keys(aiCapabilities.actions).filter((id) => id.startsWith("agent."))).toEqual([]);
  });
});
