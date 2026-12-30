import { beforeAll, expect, test } from "bun:test";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { session } from "../services/session/index";
import { createTestSession } from "../services/session/session.test-fixture";
import { parseAiSse } from "./client/transport";
import { migrateCloudAi } from "./migrate";
import type { AiStreamEvent, AiTurnBlock, AiWireEvent } from "./protocol";
import { capabilityResultView } from "./result-view";
import { aiRoutes } from "./routes";
import { aiConversations } from "./store";
import { publishAiWireEvent } from "./stream";

/** What an app of this release answers: a form with a date, and one that every release draws. */
const result = {
  data: { bike: "b1" },
  view: {
    version: 1,
    blocks: [
      {
        kind: "Form",
        id: "rent",
        title: "Rent a bike",
        submit: "Rent",
        then: { action: "bikes.action.rent" },
        fields: [
          { kind: "text", name: "name", label: "Name", value: "Aria" },
          { kind: "date", name: "day", label: "Rental day", value: "2027-05-01" },
        ],
      },
      {
        kind: "Form",
        id: "note",
        title: "Leave a note",
        submit: "Save",
        then: { action: "bikes.action.note" },
        fields: [{ kind: "text", name: "note", label: "Note" }],
      },
    ],
  },
};
const text = "Rent a bike\nName (text): Aria\nRental day (date): May 1, 2027\nRent";

suiteFor(
  "database",
  "nats",
  "valkey",
)("a chat page and the forms it can draw", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  beforeAll(migrateCloudAi);

  test.each([
    ["names no level", undefined, true],
    ["names the level before the date fields", "2", true],
    ["names the level of this release", "3", false],
  ] as const)("a page that %s", async (_name, level, older) => {
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`page-level-${crypto.randomUUID()}`}, 'local', 'user', 'Aria') RETURNING id`;
    const token = await createTestSession(user!.id);
    const chat = await aiConversations.createConversation({ ownerUserId: user!.id });
    const abort = new AbortController();
    const get = (path: string) =>
      aiRoutes.request(`/conversations/${chat.shortId}${path}`, {
        headers: { Authorization: `Bearer ${token}`, ...(level ? { "x-cloud-view-level": level } : {}) },
        signal: abort.signal,
      });
    /** The blocks a page draws: the form it does not know as text, the other one always as a form. */
    const seen = (view: { blocks: { kind: string; text?: string }[] } | undefined) =>
      view?.blocks.map((block) => (block.kind === "Text" ? block.text : block.kind));
    const expected = [older ? text : "Form", "Form"];
    try {
      const { turn } = await aiConversations.submitChatTurn({
        conversationId: chat.id,
        modelId: "test-model",
        runConfig: { kind: "chat", input: "Rent", toolSource: { kind: "none" } },
        userMessage: { role: "user", content: [{ type: "text", text: "Rent" }] },
      });
      const store = aiConversations.createSessionStore({ conversationId: chat.id, turnId: turn.id });
      await store.append({ role: "assistant", content: [{ type: "tool_call", id: "call", name: "bikes__query__rental", args: {} }] });
      await store.append({ role: "tool_result", callId: "call", name: "bikes__query__rental", result });
      const stored = JSON.stringify(await store.load());

      for (const path of ["", "/messages", "/messages/search?q=bike"]) {
        const response = await get(path);
        expect(response.status).toBe(200);
        const { messages } = (await response.json()) as { messages: { meta: { resultView?: { blocks: { kind: string }[] } } | null }[] };
        const views = messages.flatMap((message) => (message.meta?.resultView ? [seen(message.meta.resultView)] : []));
        // the search finds only what people and Gustav wrote
        if (!path.includes("search") || views.length) expect(views).toEqual([expected]);
      }

      const live: AiTurnBlock = {
        id: "live",
        kind: "tool",
        name: "bikes__query__rental",
        callId: "live",
        status: "completed",
        args: {},
        result,
      };
      const leaseOwner = "page-level";
      await aiConversations.claimTurn({
        conversationId: chat.id,
        turnId: turn.id,
        leaseOwner,
        leaseMs: 30_000,
        from: "queue",
        maxAttempts: 5,
        runBudgetMs: 60_000,
      });
      await aiConversations.saveTurnLiveState({ conversationId: chat.id, turnId: turn.id, leaseOwner, blocks: [live], seq: 1 });
      const response = await get("/stream");
      expect(response.headers.get("Content-Type")).toContain("text/event-stream");
      const events: AsyncIterator<AiStreamEvent> = parseAiSse(response, abort.signal)[Symbol.asyncIterator]();
      const state = (await events.next()).value as Extract<AiStreamEvent, { type: "state" }>;
      expect(state.type).toBe("state");
      expect(state.messages.flatMap((message) => (message.meta?.resultView ? [seen(message.meta.resultView)] : []))).toEqual([expected]);
      const drawn = (of: AiTurnBlock | undefined) => (of?.kind === "tool" ? seen(of.view) : undefined);
      expect(drawn(state.activeTurn?.blocks[0])).toEqual(expected);

      // a step that ends while the page is open
      const event: AiWireEvent = {
        v: 1,
        conversationId: chat.id,
        turnId: turn.id,
        attempt: 1,
        seq: 2,
        type: "block_set",
        block: { ...live, id: "next", callId: "next", view: capabilityResultView(result, live.name)! },
      };
      await publishAiWireEvent(event);
      const next = (await events.next()).value as AiStreamEvent;
      expect(next.type === "block_set" ? drawn(next.block) : next.type).toEqual(expected);

      // what is stored stays whole, for a page of this release
      expect(JSON.stringify(await store.load())).toBe(stored);
    } finally {
      abort.abort();
      await session.revoke(token);
      await sql`DELETE FROM ai.conversations WHERE id = ${chat.id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
    }
  });
});
