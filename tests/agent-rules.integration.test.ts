import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { suiteFor, testInfra, useMigratedDatabase } from "../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("agent_rules");
  afterAll(() => database.drop());
}
await import("../scripts/fixtures/authorization-preload");

import { sql } from "@k2b/cloud";
import { getCapability } from "../packages/cloud/src/_internal/registry";
import type { AgentRule, AgentRuleLevel } from "../packages/cloud/src/ai/agents/contracts";
import { clearAgentRule, readAgentRules, setAgentRule } from "../packages/cloud/src/ai/agents/rule-settings";
import { type AgentDecision, agentOperation, decideForAgent } from "../packages/cloud/src/ai/agents/rules";
import { buildAiCapabilityCatalog } from "../packages/cloud/src/ai/capabilities";
import { reviewAiCapability } from "../packages/cloud/src/ai/capability-execution";
import { prepareAgents } from "../scripts/fixtures/agents";
import {
  EXAMPLE_APP_VERSIONS,
  type ExampleAppVersion,
  exampleAppId,
  examplePerson,
  type RunningExampleApp,
  startExampleApp,
} from "./fixtures/example-app";

type Setting = Pick<AgentRule, "level" | "revision">;

/** The review of one call, over the route of the running app as a chat asks for it. */
const reviewOf = async (appId: string, localId: string, input: unknown, userId: string) => {
  const tool = buildAiCapabilityCatalog([(await getCapability(appId))!]).find(({ name }) => name === `${appId}.${localId}`);
  if (!tool) throw new Error(`The directory has no ${localId}`);
  const user = examplePerson(userId);
  return reviewAiCapability({
    conversationId: crypto.randomUUID(),
    authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId }, credentialKind: "session", scopes: [] },
    entry: tool,
    args: input,
    context: {
      callId: "call-1",
      signal: AbortSignal.timeout(10_000),
      requestApproval: async () => true,
      requestClientTool: async <T>() => undefined as T,
    },
  });
};
const declared = async (appId: string, localId: string) => {
  const operation = agentOperation((await getCapability(appId))!.manifest, localId);
  if (!operation) throw new Error(`The directory has no ${localId}`);
  return operation;
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("whether an agent may act alone", () => {
  const agents = prepareAgents();
  const running = new Map<ExampleAppVersion, RunningExampleApp>();
  beforeAll(async () => {
    await Promise.all(EXAMPLE_APP_VERSIONS.map(async (version) => void running.set(version, await startExampleApp(version))));
  }, 60_000);
  afterEach(() => agents.cleanUp());
  afterAll(async () => {
    await Promise.all([...running.values()].map((app) => app.stop()));
  }, 30_000);

  const [auto, ask, never] = (["auto", "ask", "never"] as const).map((level) => ({ level, revision: 1 })) as [Setting, Setting, Setting];
  const [tomato, fern] = [{ id: "plant-tomato" }, { id: "plant-fern" }];
  const message = { name: "Jonas Probe", text: "The tomatoes are ripe." };
  const share = { id: "bed-south", helper: "Jonas Probe" };

  type Row = [what: string, localId: string, input: unknown, setting: Setting | null, answer: AgentDecision];
  const ROWS: Record<ExampleAppVersion, Row[]> = {
    full: [
      // What the app suggests.
      ["reads alone", "plant.list", {}, null, { level: "auto", reason: "query" }],
      ["does something harmless alone", "plant.water", tomato, null, { level: "auto", reason: "silent" }],
      ["asks when the check of the app asks for this call", "plant.water", fern, null, { level: "ask", reason: "app_asks" }],
      [
        "does it alone, also if the app keeps it from routines",
        "plant.move",
        { ...tomato, bed: "bed-south" },
        null,
        { level: "auto", reason: "silent" },
      ],
      ["asks before it sends", "helper.write", message, null, { level: "ask", reason: "sends" }],
      ["asks before it deletes", "plant.remove", tomato, null, { level: "ask", reason: "deletes" }],
      ["asks when other people are concerned", "helper.invite", { name: "Jonas Probe" }, null, { level: "ask", reason: "involves_people" }],
      [
        "asks when the app says it only in the old way",
        "plant.rename",
        { ...tomato, name: "Tom" },
        null,
        { level: "ask", reason: "no_policy" },
      ],
      // What a person has set.
      ["sends alone if a person allows it", "helper.write", message, auto, { level: "auto", reason: "setting" }],
      ["deletes alone if a person allows it", "plant.remove", tomato, auto, { level: "auto", reason: "setting" }],
      ["does alone what the check asks for, if a person allows it", "plant.water", fern, auto, { level: "auto", reason: "setting" }],
      ["asks before something harmless if a person wants that", "plant.water", tomato, ask, { level: "ask", reason: "setting" }],
      ["does not read what a person has forbidden", "plant.list", {}, never, { level: "never", reason: "setting" }],
      // What stands above every setting.
      ["asks before it shares", "bed.share", share, null, { level: "ask", reason: "changes_access" }],
      ["asks before it shares, whatever a person allows", "bed.share", share, auto, { level: "ask", reason: "changes_access" }],
      ["never shares if a person forbids it", "bed.share", share, never, { level: "never", reason: "setting" }],
      [
        "asks when only this call changes access",
        "plant.move",
        { ...tomato, bed: "bed-north" },
        auto,
        { level: "ask", reason: "changes_access" },
      ],
      ["never does what only people do", "door.open", {}, null, { level: "never", reason: "only_people" }],
      ["never does what only people do, whatever a person allows", "door.open", {}, auto, { level: "never", reason: "only_people" }],
      // After the app has changed the meaning.
      [
        "asks again after a new meaning",
        "helper.write",
        message,
        { ...auto, revision: 2 },
        { level: "ask", reason: "sends", outdated: true },
      ],
      [
        "still never does it after a new meaning",
        "helper.write",
        message,
        { ...never, revision: 2 },
        { level: "never", reason: "setting" },
      ],
    ],
    bare: [
      ["reads alone", "plant.list", {}, null, { level: "auto", reason: "query" }],
      ["asks before every action", "plant.water", tomato, null, { level: "ask", reason: "no_policy" }],
      ["asks before it deletes", "plant.remove", tomato, null, { level: "ask", reason: "no_policy" }],
      ["asks also for what the app does not keep for people", "door.open", {}, null, { level: "ask", reason: "no_policy" }],
      [
        "deletes alone if a person allows it, with a review in the old form",
        "plant.remove",
        tomato,
        auto,
        { level: "auto", reason: "setting" },
      ],
    ],
  };

  describe.each([...EXAMPLE_APP_VERSIONS])("with the %s example app an agent", (version) => {
    test.each(ROWS[version])("%s", async (_, localId, input, setting, answer) => {
      const { id } = running.get(version)!;
      const review = await reviewOf(id, localId, input, await agents.addPerson());
      expect(decideForAgent({ operation: await declared(id, localId), setting, review })).toEqual(answer);
    });
  });

  test("an agent asks when the app could not check the call", async () => {
    const { id } = running.get("full")!;
    await expect(reviewOf(id, "plant.water", { id: "plant-gone" }, await agents.addPerson())).rejects.toThrow("NOT_FOUND");
    const operation = await declared(id, "plant.water");
    for (const setting of [null, auto])
      expect(decideForAgent({ operation, setting, review: null })).toEqual({ level: "ask", reason: "not_reviewed" });
    expect(decideForAgent({ operation, setting: never, review: null })).toEqual({ level: "never", reason: "setting" });
  });

  /** What an agent does when it writes to a helper, with the settings that it has now. */
  const writes = async (appId: string, agentId: string) => {
    const capability = `${appId}.helper.write`;
    return decideForAgent({
      operation: await declared(appId, "helper.write"),
      setting: (await readAgentRules(agentId)).find((rule) => rule.capability === capability) ?? null,
      review: await reviewOf(appId, "helper.write", message, await agents.addPerson()),
    });
  };

  test("a setting is made, changed and taken back, and ends with the meaning that it was made for", async () => {
    const [anna, ben] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    const [first, second, third] = [await agents.addTeam(), await agents.addPrivateChats(), await agents.addPersonal(anna)];
    const id = exampleAppId();
    const [write, water] = [`${id}.helper.write`, `${id}.plant.water`];
    const set = (agentId: string, capability: string, level: AgentRuleLevel, setBy = anna) =>
      setAgentRule({ agentId, capability, level, setBy }, sql);
    {
      await using app = await startExampleApp("full", { id });
      expect(await readAgentRules(first.id)).toEqual([]);
      const rule = { agentId: first.id, capability: write, level: "auto", revision: 1, setBy: anna };
      expect(await set(first.id, write, "auto")).toEqual({ ok: true, data: { ...rule, level: "auto" } });
      expect(await writes(app.id, first.id)).toEqual({ level: "auto", reason: "setting" });

      expect((await set(first.id, write, "ask", ben)).ok).toBe(true);
      expect(await readAgentRules(first.id)).toEqual([{ ...rule, level: "ask", setBy: ben }]);
      expect(await writes(app.id, first.id)).toEqual({ level: "ask", reason: "setting" });

      await clearAgentRule({ agentId: first.id, capability: write }, sql);
      expect(await readAgentRules(first.id)).toEqual([]);
      expect(await writes(app.id, first.id)).toEqual({ level: "ask", reason: "sends" });

      for (const [agent, level] of [
        [first, "auto"],
        [second, "ask"],
        [third, "never"],
      ] as const)
        expect((await set(agent.id, write, level)).ok).toBe(true);
      expect((await set(first.id, water, "never")).ok).toBe(true);
    }

    // The app is gone. Its settings stay and can still be taken back, but nobody makes a new one.
    expect((await readAgentRules(first.id)).map(({ capability, level }) => [capability, level])).toEqual([
      [write, "auto"],
      [water, "never"],
    ]);
    expect(await set(first.id, write, "never")).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    await clearAgentRule({ agentId: first.id, capability: water }, sql);
    expect(await readAgentRules(first.id)).toHaveLength(1);

    // It comes back and means something new.
    await using app = await startExampleApp("full", { id, meaning: 2 });
    expect(await writes(app.id, first.id)).toEqual({ level: "ask", reason: "sends", outdated: true });
    expect(await writes(app.id, second.id)).toEqual({ level: "ask", reason: "setting" });
    expect(await writes(app.id, third.id)).toEqual({ level: "never", reason: "setting" });
    expect(await set(first.id, write, "auto", ben)).toMatchObject({ ok: true, data: { revision: 2, setBy: ben } });
    expect(await writes(app.id, first.id)).toEqual({ level: "auto", reason: "setting" });
  }, 90_000);

  test("nobody makes a setting that could never apply", async () => {
    const { id } = running.get("full")!;
    const [anna, agent] = [await agents.addPerson(), await agents.addTeam()];
    const refusal = async (capability: string, level: AgentRuleLevel) => {
      const result = await setAgentRule({ agentId: agent.id, capability, level, setBy: anna }, sql);
      return result.ok ? null : `${result.error.code} ${result.error.message}`;
    };
    for (const level of ["auto", "ask", "never"] as const)
      expect(await refusal(`${id}.door.open`, level)).toBe(`BAD_INPUT Only people do ${id}.door.open, so an agent has no setting for it.`);
    expect(await refusal(`${id}.bed.share`, "auto")).toBe(
      `BAD_INPUT ${id}.bed.share changes who has access, so an agent always asks first.`,
    );
    const hidden = (await getCapability(id))!.manifest.queries.filter((query) => query.appOnly).map((query) => `${id}.${query.localId}`);
    for (const capability of [`${id}.plant.sing`, `${id}.`, id, "nobody.plant.water", "", ...hidden])
      expect(await refusal(capability, "ask")).toStartWith("NOT_FOUND");
    expect(await readAgentRules(agent.id)).toEqual([]);

    expect(await refusal(`${id}.bed.share`, "ask")).toBeNull();
    expect(await refusal(`${id}.bed.share`, "never")).toBeNull();
    expect(await refusal(`${id}.plant.list`, "never")).toBeNull();
    expect(await readAgentRules(agent.id)).toHaveLength(2);
  });

  test("of two people at the same moment one wins completely", async () => {
    const { id } = running.get("full")!;
    const [anna, ben, agent] = [await agents.addPerson(), await agents.addPerson(), await agents.addTeam()];
    const capability = `${id}.helper.write`;
    for (let round = 0; round < 10; round += 1) {
      const both = await Promise.all([
        setAgentRule({ agentId: agent.id, capability, level: "auto", setBy: anna }, sql),
        setAgentRule({ agentId: agent.id, capability, level: "never", setBy: ben }, sql),
      ]);
      expect(both.map((result) => result.ok)).toEqual([true, true]);
      const rules = await readAgentRules(agent.id);
      expect(rules).toHaveLength(1);
      expect([`auto ${anna}`, `never ${ben}`]).toContain(`${rules[0]?.level} ${rules[0]?.setBy}`);
      await clearAgentRule({ agentId: agent.id, capability }, sql);
    }
  });

  test("a setting ends with its agent, and stays without a name when the person is gone", async () => {
    const { id } = running.get("full")!;
    const [anna, ben] = [await agents.addPerson(), await agents.addPerson()];
    const [kept, deleted] = [await agents.addTeam(), await agents.addTeam()];
    const capability = `${id}.helper.write`;
    for (const agent of [kept, deleted])
      expect((await setAgentRule({ agentId: agent.id, capability, level: "auto", setBy: anna }, sql)).ok).toBe(true);

    await sql`DELETE FROM auth.users WHERE id = ${anna}::uuid`;
    expect(await readAgentRules(kept.id)).toEqual([{ agentId: kept.id, capability, level: "auto", revision: 1, setBy: null }]);

    await sql`DELETE FROM ai.agents WHERE id = ${deleted.id}::uuid`;
    expect(await readAgentRules(deleted.id)).toEqual([]);
    // The answer leaves the transaction of the caller usable.
    await sql.begin(async (tx) => {
      expect(await setAgentRule({ agentId: deleted.id, capability, level: "ask", setBy: ben }, tx)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND", message: "Agent not found" },
      });
      expect((await setAgentRule({ agentId: kept.id, capability, level: "ask", setBy: ben }, tx)).ok).toBe(true);
    });
    expect(await readAgentRules(kept.id)).toMatchObject([{ level: "ask", setBy: ben }]);
  });

  test("a setting belongs to the transaction of the caller", async () => {
    const { id } = running.get("full")!;
    const [anna, agent] = [await agents.addPerson(), await agents.addTeam()];
    const capability = `${id}.helper.write`;
    const undone = sql.begin(async (tx) => {
      await setAgentRule({ agentId: agent.id, capability, level: "auto", setBy: anna }, tx);
      throw new Error("The agent did not change");
    });
    await expect(undone).rejects.toThrow("The agent did not change");
    expect(await readAgentRules(agent.id)).toEqual([]);
  });
});
