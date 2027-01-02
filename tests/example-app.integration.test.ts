import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { generateCodeSdk } from "@k2b/cloud/code";
import { suiteFor, testInfra, useMigratedDatabase } from "../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("example_app");
  afterAll(() => database.drop());
}
await import("../scripts/fixtures/authorization-preload");

import { getApp, sql } from "@k2b/cloud";
import { type AppEventEnvelope, appEventGroup } from "@k2b/cloud/events";
import { z } from "zod";
import { getCapability, listCapabilities } from "../packages/cloud/src/_internal/registry";
import { AiTurnExecutor } from "../packages/cloud/src/ai/executor";
import { aiModelAccess } from "../packages/cloud/src/ai/model-access";
import { buildBlocksFromMessages } from "../packages/cloud/src/ai/protocol";
import { createAiProvider } from "../packages/cloud/src/ai/provider";
import { aiConversations } from "../packages/cloud/src/ai/store";
import type { AiModelProfile } from "../packages/cloud/src/ai/types";
import type { validateAiTurnRequest } from "../packages/cloud/src/ai/validate";
import { bindAppEvents } from "../packages/cloud/src/events/app-events";
import { createAppEventBroker, subscribeResourceEvent } from "../packages/cloud/src/services/app-events";
import {
  callExampleApp,
  EXAMPLE_APP_VERSIONS,
  type ExampleAppVersion,
  exampleApp,
  examplePerson,
  type RunningExampleApp,
  startExampleApp,
} from "./fixtures/example-app";

const MODEL = "example-model";
const chunk = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
/** One answer of the model. `received` is the result of its last call, as the request to the model holds it. */
type Answer = (received: string) => string[];
const PLANTS = exampleApp("bare").garden.plants.map(({ name }) => name);
/** A model that makes one call and then names the plants that it was told about. */
const calls = (name: string, input: unknown): Answer[] => [
  () => [
    chunk({
      choices: [
        {
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name, arguments: JSON.stringify(input) } }],
          },
        },
      ],
    }),
    chunk({ choices: [{ delta: {}, finish_reason: "tool_calls" }], usage }),
    "data: [DONE]\n\n",
  ],
  (received) => {
    const content = `Plants: ${PLANTS.filter((plant) => received.includes(plant)).join(", ") || "none"}`;
    return [chunk({ choices: [{ delta: { role: "assistant", content }, finish_reason: "stop" }], usage }), "data: [DONE]\n\n"];
  },
];

suiteFor(
  "database",
  "valkey",
  "nats",
)("the example app in a running Cloud", () => {
  const running = new Map<ExampleAppVersion, RunningExampleApp>();
  let answers: Answer[] = [];
  let model: ReturnType<typeof Bun.serve>;
  let userId = "";
  let access: ReturnType<typeof spyOn<typeof aiModelAccess, "assertAllowed">>;

  beforeAll(async () => {
    // Both versions run at the same time, each in a process of its own.
    await Promise.all(EXAMPLE_APP_VERSIONS.map(async (version) => void running.set(version, await startExampleApp(version))));
    model = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const { messages } = z
          .object({ messages: z.array(z.looseObject({ role: z.string(), content: z.unknown() })) })
          .parse(await request.json());
        const received = JSON.stringify(messages.findLast(({ role }) => role === "tool")?.content ?? "");
        return new Response((answers.shift()?.(received) ?? []).join(""), { headers: { "content-type": "text/event-stream" } });
      },
    });
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES ('example-person', 'local', 'user', 'Mia Muster') RETURNING id`;
    userId = row!.id;
  }, 60_000);
  afterAll(async () => {
    await Promise.all([...running.values()].map((app) => app.stop()));
    await model?.stop(true);
  }, 30_000);
  beforeEach(() => {
    access = spyOn(aiModelAccess, "assertAllowed").mockResolvedValue();
  });
  afterEach(() => access.mockRestore());

  const validateTurn: typeof validateAiTurnRequest = async () => {
    const profile: AiModelProfile = {
      id: MODEL,
      modelId: MODEL,
      providerId: MODEL,
      variantLabel: "Standard",
      description: "",
      icon: { kind: "provider" },
      showInPicker: true,
      label: "Example",
      provider: "openai-compatible",
      model: "example",
      enabled: true,
      capabilities: ["tools"],
      dataBoundary: "private",
      baseURL: `http://127.0.0.1:${model.port}/v1`,
    };
    return {
      settings: {
        assignments: [{ slot: "balanced", variantId: MODEL, revision: 1, updatedAt: "2026-10-16T00:00:00.000Z", updatedBy: null }],
        ok: true,
        enabled: true,
        globalInstructions: "",
        localClientInstructions: "",
        compactionInstructions: "",
        maxToolResultChars: 20_000,
        firecrawlConfigured: false,
        profiles: [profile],
      },
      resolved: { model: { id: MODEL }, profile, provider: createAiProvider(profile, "test") },
    };
  };

  /** One turn of a chat in which the model calls one capability of the app. The chat finds, reviews and runs it as always. */
  const turnWith = async (app: RunningExampleApp, localId: string, kind: "query" | "action", input: unknown) => {
    const name = `${app.id}.${localId}`;
    const actor = { kind: "user" as const, user: { ...examplePerson(userId) } };
    const conversation = await aiConversations.createConversation({ asker: { storedPersonId: userId }, preloadTools: [name] });
    answers = calls(`${app.id}__${kind}__${localId.replaceAll(".", "_dot_")}`, input);
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: conversation.id,
      modelId: MODEL,
      runConfig: {
        kind: "chat",
        input: "Look after the greenhouse",
        locale: "en",
        assistantChat: true,
        signedInSession: true,
        turnTrigger: { kind: "person", id: userId },
        actor,
        toolSource: { kind: "default", appTools: true },
        toolApprovalContext: { actorUserId: userId },
      },
      userMessage: { role: "user", content: [{ type: "text", text: "Look after the greenhouse" }] },
    });
    const target = { conversationId: conversation.id, turnId: turn.id };
    const claim = await aiConversations.claimTurn({
      ...target,
      leaseOwner: "example-app",
      leaseMs: 30_000,
      from: "queue",
      maxAttempts: 1,
      runBudgetMs: 60_000,
    });
    if (!claim) throw new Error("The turn was not claimed");
    await new AiTurnExecutor({
      leaseOwner: "example-app",
      heartbeatMs: 5_000,
      enqueueContinuation: async () => {},
      validateTurn,
      providerRetryDelaysMs: [1],
    }).run({ ...target, claim, signal: new AbortController().signal });
    const messages = await aiConversations.listTurnMessages({ conversationId: conversation.id, loopId: turn.id });
    const blocks = buildBlocksFromMessages(messages);
    const block = blocks.find((candidate) => candidate.kind === "tool" && candidate.name === name);
    return {
      conversationId: conversation.id,
      status: (await aiConversations.getTurn(target))?.status,
      asks: (await aiConversations.listPendingActionRecords(target)).length,
      block: block?.kind === "tool" ? block : undefined,
      text: blocks.flatMap((candidate) => (candidate.kind === "text" ? [candidate.text] : [])).join("\n"),
    };
  };

  describe.each([...EXAMPLE_APP_VERSIONS])("%s", (version) => {
    const full = version === "full";
    const app = () => running.get(version)!;

    test("stands in the directory with its capabilities, and Code gets an SDK for it", async () => {
      expect(await getApp(app().id)).toMatchObject({ id: app().id, name: "Greenhouse", baseUrl: app().baseUrl });
      const entry = (await listCapabilities()).find(({ appId }) => appId === app().id);
      expect(entry?.manifest.actions.map(({ localId }) => localId)).toEqual([
        "bed.share",
        "door.open",
        "helper.invite",
        "helper.write",
        "plant.move",
        "plant.remove",
        "plant.rename",
        "plant.water",
      ]);
      expect(entry?.manifest.events?.map(({ localId, place }) => [localId, place])).toEqual([
        ["plant.removed", full ? "bed" : undefined],
        ["plant.watered", full ? "bed" : undefined],
      ]);
      expect(generateCodeSdk([entry!.manifest], { mode: "personal" }).manifest.apps).toMatchObject([{ appId: app().id }]);
    });

    test("a chat reads its things, and they keep the title that came with the reference", async () => {
      const { status, block, text, conversationId } = await turnWith(app(), "plant.list", "query", {});
      expect(status).toBe("completed");
      // The model received the result as text, and the chat shows what it made of it.
      expect(text).toBe("Plants: Tomato by the door, Basil in the corner, Old fern");
      expect(block?.result).toMatchObject({
        data: [{ name: "Tomato by the door" }, { name: "Basil in the corner" }, { name: "Old fern" }],
      });
      const { sources } = await aiConversations.listConversationSources({ conversationId, kinds: ["resource"], observed: true });
      const tomato = sources.find(({ ref }) => ref?.id === "plant-tomato");
      expect(tomato).toMatchObject({ title: "Tomato by the door", context: full ? "South bed" : null, status: null });
      // Only a thing with a reader can be opened from the answer.
      const { refs } = block?.result as { refs: { id: string; title: string; href?: string }[] };
      const ref = refs.find(({ id }) => id === "plant-tomato");
      expect(ref?.title).toBe("Tomato by the door");
      expect(ref?.href).toBe(full ? `/open/${app().id}.plant/~plant-tomato` : undefined);
    });

    test("an action asks before it runs, unless the app says that a chat may do it alone", async () => {
      const outcome = async (localId: string, input: unknown) => {
        const { status, asks } = await turnWith(app(), localId, "action", input);
        return { status, asks };
      };
      const waits = { status: "waiting_for_action", asks: 1 } as const;
      expect(await outcome("plant.water", { id: "plant-basil" })).toEqual(full ? { status: "completed", asks: 0 } : waits);
      expect(await outcome("helper.invite", { name: "Jonas Probe" })).toEqual(waits);
      expect(await outcome("plant.remove", { id: "plant-fern" })).toEqual(waits);

      const { block } = await turnWith(app(), "plant.list", "query", {});
      expect(block?.result).toMatchObject({
        data: [{ id: "plant-tomato" }, { id: "plant-basil", waterings: full ? 1 : 0 }, { id: "plant-fern" }],
      });
    }, 30_000);

    test("its events reach the outbox, with a place only if the app names one", async () => {
      const sent: unknown[] = [];
      const example = exampleApp(version, {
        transaction: async (write) => {
          await sql.begin(async (tx) => {
            await write(tx);
            sent.push(...(await tx`SELECT payload FROM events.outbox WHERE app_id = ${example.id}`));
          });
        },
      });
      bindAppEvents(example.id, example.capabilities);
      await callExampleApp(example, "plant.water", { id: "plant-tomato" });
      expect(sent).toMatchObject([
        { payload: { type: `${example.id}.plant.watered`, subject: { id: "plant-tomato" }, data: { name: "Tomato by the door" } } },
      ]);
      expect(JSON.stringify(sent).includes('"place"')).toBe(full);
    });
  });

  test("a subscriber gets an event with a group and one without, each as the app declares it", async () => {
    const { id } = running.get("full")!;
    const arrived: AppEventEnvelope[] = [];
    // An event with a place goes to a subscriber of this place, as Code has one. The directory names the running app.
    const broker = createAppEventBroker({
      authorizeResource: async () => true,
      resourceConsumer: () => async (_binding, envelope) => void arrived.push(envelope),
    });
    await broker.reconcileSubscriptions();
    const [plant, bed] = [
      { type: `${id}.plant`, id: "plant-basil" },
      { type: `${id}.bed`, id: "bed-south" },
    ];
    for (const type of [`${id}.plant.watered`, `${id}.plant.removed`]) {
      const binding = {
        consumer: "example",
        key: type,
        revision: "1",
        mandateId: crypto.randomUUID(),
        mandateRevision: 1,
        mandateOwnerAppId: id,
        place: bed,
      };
      const subscription = await subscribeResourceEvent(sql, { appId: id, type, version: 1, binding });
      // It gets only what happens after it. The clocks of the database and of this process do not decide here.
      await sql`UPDATE events.app_subscriptions SET first_seen_at = '2000-01-01T00:00:00Z' WHERE id = ${subscription}`;
    }

    const published: AppEventEnvelope[] = [];
    const example = exampleApp("full", {
      id,
      transaction: (write) =>
        sql.begin(async (tx) => {
          await write(tx);
          // Taken in the same transaction, so that the outbox of the running app does not send them as well.
          const rows = await tx<{ payload: AppEventEnvelope }[]>`DELETE FROM events.outbox WHERE app_id = ${id} RETURNING payload`;
          published.push(...rows.map(({ payload }) => payload));
        }),
    });
    bindAppEvents(id, example.capabilities);
    await callExampleApp(example, "plant.water", { id: plant.id });
    await callExampleApp(example, "plant.remove", { id: plant.id });
    for (const [index, envelope] of published.entries()) await broker.accept(envelope, index + 1);
    await broker.work();

    // The two subscriptions do not wait for each other, so the order says nothing.
    const [removed, watered] = arrived.toSorted((one, other) => one.type.localeCompare(other.type));
    expect(arrived).toHaveLength(2);
    expect(watered).toMatchObject({ type: `${id}.plant.watered`, subject: plant, place: bed, group: bed });
    expect(removed).toMatchObject({ type: `${id}.plant.removed`, subject: plant, place: bed });
    expect(removed?.group).toBeUndefined();
    expect([watered, removed].map((envelope) => envelope && appEventGroup(envelope))).toEqual([bed, plant]);
  }, 30_000);

  test("an app that stops leaves the directory", async () => {
    let id: string;
    {
      await using app = await startExampleApp("bare");
      id = app.id;
      expect(await getApp(id)).not.toBeNull();
    }
    expect(await getApp(id)).toBeNull();
    expect(await getCapability(id)).toBeNull();
  }, 60_000);
});
