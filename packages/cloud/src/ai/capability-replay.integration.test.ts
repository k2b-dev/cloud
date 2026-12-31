import { afterAll, beforeAll, expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { suiteFor, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { compileCapabilities } from "../_internal/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import { sql } from "../runtime/clients";
import { buildAiCapabilityCatalog } from "./capabilities";
import { executeAiCapability } from "./capability-execution";
import { userResourceContext } from "./projects.test-fixture";
import { aiConversations } from "./store";

const owner = "51000000-0000-4000-8000-000000000001";
const { actor } = userResourceContext({ type: "user", userId: owner });
if (actor.kind !== "user") throw new Error("fixture actor must be a user");

const action = (idempotency: "none" | "required") => {
  const { manifest } = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "One item." } },
      queries: {},
      actions: {
        create: {
          title: "Create item",
          description: "Create one item.",
          input: z.object({ title: z.string().describe("Item title.") }).strict(),
          data: z.object({ id: z.string() }).strict(),
          destructive: false,
          openWorld: false,
          idempotency,
          run: async () => ok({ data: { id: "created" } }),
        },
      },
    }),
  );
  const endpoint = "http://demo:3000/api/_internal/capabilities/v1";
  return buildAiCapabilityCatalog([{ appId: "demo", appName: "Demo", appIcon: "ti ti-box", appDescription: "", endpoint, manifest }])[0]!;
};

suiteFor("database")("a step with an effect when another worker takes over its answer", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("capability_replay");
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${owner}::uuid, 'capability-replay-owner', 'local', 'user')`;
  }, 30_000);
  afterAll(async () => {
    await database?.drop();
  });

  const work = async (idempotency: "none" | "required") => {
    const chat = await aiConversations.createConversation({ ownerUserId: owner });
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chat.id,
      modelId: "fixture",
      runConfig: { kind: "chat", input: "Create it", toolSource: { kind: "none" } },
      userMessage: { role: "user", content: [{ type: "text", text: "Create it" }] },
    });
    await sql`UPDATE ai.turns SET status = 'running' WHERE id = ${turn.id}::uuid`;
    /** The key of each effect that reached the app. */
    const effects: (string | null)[] = [];
    const run = (answer: () => Response) =>
      executeAiCapability({
        conversationId: chat.id,
        turnId: turn.id,
        authority: { actor, accessSubject: { type: "user", userId: owner }, credentialKind: "session", scopes: [] },
        entry: action(idempotency),
        args: { title: "Test" },
        context: {
          callId: "call-1",
          signal: new AbortController().signal,
          requestApproval: async () => true,
          requestClientTool: async <T>() => undefined as T,
        },
        dependencies: {
          dispatch: async ({ request, onUpstreamAttempt }) => {
            onUpstreamAttempt?.();
            effects.push(request.headers.get("idempotency-key"));
            return answer();
          },
        },
      });
    return { run, effects };
  };
  const created = () => Response.json({ data: { id: "created" } });
  const workerGone = () => {
    throw new Error("The worker is gone.");
  };

  test("one that had begun does not run again by itself", async () => {
    const { run, effects } = await work("none");
    await expect(run(workerGone)).rejects.toThrow("The worker is gone.");
    await expect(run(created)).rejects.toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN" });
    expect(effects).toHaveLength(1);
  });

  test("one that had finished before its result was stored does not run again by itself", async () => {
    const { run, effects } = await work("none");
    expect(await run(created)).toEqual({ data: { id: "created" } });
    await expect(run(created)).rejects.toMatchObject({ code: "ACTION_OUTCOME_UNKNOWN" });
    expect(effects).toHaveLength(1);
  });

  test("one that waited for an approval had no effect yet, so it runs once afterwards", async () => {
    const { run, effects } = await work("none");
    expect(effects).toHaveLength(0);
    expect(await run(created)).toEqual({ data: { id: "created" } });
    expect(effects).toHaveLength(1);
  });

  test("an app that recognizes a repeat by its key gets the same key", async () => {
    const { run, effects } = await work("required");
    await expect(run(workerGone)).rejects.toThrow("The worker is gone.");
    expect(await run(created)).toEqual({ data: { id: "created" } });
    expect(effects[0]).toMatch(/^ai-[a-f0-9]{64}$/);
    expect(effects).toEqual([effects[0]!, effects[0]!]);
  });
});
