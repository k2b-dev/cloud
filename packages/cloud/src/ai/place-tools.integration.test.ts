import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createAssistantPlaceFixture, PLACE_FIXTURE_APP_ID, PLACE_FIXTURE_TYPE } from "../../../../scripts/fixtures/assistant-place";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { compileCapabilities } from "../_internal/capabilities";
import type { dispatchCapability } from "../api/capabilities";
import { sql } from "../runtime/clients";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat, inBrowser } from "./agents/chat-access.test-fixture";
import { buildAiCapabilityCatalog } from "./capabilities";
import { executeAiCapability } from "./capability-execution";
import type { runPlaceProvider } from "./place-provider";

const ref = { type: PLACE_FIXTURE_TYPE, id: "marta" };

/** `place-tools.test.ts` keeps its chat in memory. Here the stored rights decide who still gets to the place. */
databaseSuite()("a call at the place of a chat", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  beforeAll(async () => {
    database = await useMigratedDatabase("place_tools");
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  test("only a person with rights to the chat reaches the application, and only as long as they have them", async () => {
    const [member, stranger] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    const team = await agents.addTeam({ grants: [{ principal: { type: "user", userId: member }, level: "read" }] });
    const conversationId = await addChat({ agentId: team.id });
    await sql`UPDATE ai.conversations SET place_type = ${ref.type}, place_id = ${ref.id}, place_title = 'Marta'
      WHERE id = ${conversationId}::uuid`;
    const { manifest } = compileCapabilities(PLACE_FIXTURE_APP_ID, createAssistantPlaceFixture().capabilities);
    const app = { appId: PLACE_FIXTURE_APP_ID, appName: "Contacts", appDescription: "Invented", appIcon: "", endpoint: "", manifest };
    const entry = buildAiCapabilityCatalog([app], "en", { ref, tools: ["reply.set"] }).find(({ kind }) => kind === "action");
    if (!entry) throw new Error("The prepared action is missing");
    const provider = mock<typeof runPlaceProvider>(async () => ({ title: "Marta", context: "", tools: ["reply.set"], skills: [] }));
    const dispatch = mock<typeof dispatchCapability>(async () => Response.json({ data: { written: true } }));
    const call = async (personId: string) => {
      const authority = await inBrowser(personId);
      if (authority.actor.kind !== "user") throw new Error("A person calls here");
      return executeAiCapability({
        conversationId,
        authority: { ...authority, actor: authority.actor },
        entry,
        args: { text: "Hello" },
        context: {
          callId: "call",
          signal: new AbortController().signal,
          requestApproval: async () => true,
          requestClientTool: async () => {
            throw new Error("No client");
          },
        },
        dependencies: { dispatch, place: { provider, getConsent: async () => ({ allowed: true, revision: 1 }) } },
      });
    };
    const reached = () => [provider.mock.calls.length, dispatch.mock.calls.length];

    await expect(call(stranger)).rejects.toMatchObject({ code: "PLACE_REJECTED" });
    expect(reached()).toEqual([0, 0]);
    // The same call of somebody with rights arrives, so nothing but the rights refused the one above.
    expect(await call(member)).toEqual({ data: { written: true } });
    expect(reached()).toEqual([1, 1]);

    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid)`;
    await expect(call(member)).rejects.toMatchObject({ code: "PLACE_REJECTED" });
    expect(reached()).toEqual([1, 1]);
  });
});
