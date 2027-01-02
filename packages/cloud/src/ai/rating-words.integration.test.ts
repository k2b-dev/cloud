import { afterAll, beforeAll, expect, test } from "bun:test";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestAppSession, createTestSession } from "../services/session/session.test-fixture";
import { defaultAgentId, prepareAgents } from "./agents/agents.test-fixture";
import { inBrowser } from "./agents/chat-access.test-fixture";
import { aiRoutes } from "./routes";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

const WORDS = "The price is missing";

/** Anna manages the team, Ben asked, and Clara reads the same chat. */
suiteFor(
  "database",
  "nats",
  "valkey",
)("the words of a rating", () => {
  const agents = prepareAgents();
  const people = {} as Record<"anna" | "ben" | "clara", string>;
  const headers = {} as Record<string, Record<string, string>>;
  let teamShortId = "";
  useRegisteredTestApp("core", { kind: "signedIn" });

  beforeAll(async () => {
    for (const name of ["anna", "ben", "clara"] as const) {
      const id = await agents.addPerson(`${name} Example`);
      people[name] = id;
      await defaultAgentId(id);
      const token = await createTestSession(id);
      headers[name] = { cookie: `session_token=${token}` };
      headers[`${name}'s phone`] = { cookie: `session_token=${(await createTestAppSession(id)).token}` };
      headers[`${name}'s API key`] = (await personalApiKeys(id, token)).full;
    }
    const team = await agents.addTeam({
      grants: (["anna", "ben", "clara"] as const).map((name) => ({
        principal: { type: "user" as const, userId: people[name] },
        level: name === "anna" ? ("admin" as const) : ("read" as const),
      })),
    });
    teamShortId = team.shortId;
  }, 60_000);
  afterAll(() => agents.cleanUp());

  const ask = (who: string, path: string, method = "GET", body?: unknown) =>
    aiRoutes.request(path, {
      method,
      headers: { ...headers[who], "content-type": "application/json", "accept-language": "en" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** A chat in which an answer ran for Ben, and then one for Clara. Each is rated by its person, and nobody rated the third. */
  const addRatedChat = async () => {
    const chat = await aiConversations.createConversation({ asker: await inBrowser(people.ben), agentShortId: teamShortId });
    const addAnswer = async (person: string, text: string) => {
      const config = JSON.stringify({ kind: "chat", accessSubject: { type: "user", userId: person } });
      const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, model_profile_id, run_config)
        VALUES (${createAiShortId()}, ${chat.id}::uuid, 'completed', 'example', ${config}::text::jsonb) RETURNING id`;
      const message = { role: "assistant", content: [{ type: "text", text }] };
      const shortId = createAiShortId();
      await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text, loop_id)
        SELECT ${shortId}, ${chat.id}::uuid, COALESCE(max(seq), 0) + 1, 'message', 'assistant', ${JSON.stringify(message)}::text::jsonb,
          ${text}, ${turn!.id} FROM ai.messages WHERE conversation_id = ${chat.id}::uuid`;
      return shortId;
    };
    const bens = await addAnswer(people.ben, "Linen for Ben");
    const claras = await addAnswer(people.clara, "Linen for Clara");
    const unrated = await addAnswer(people.ben, "Linen without a rating");
    const rate = async (who: string, message: string, words: object) => {
      const response = await ask(who, `/conversations/${chat.shortId}/messages/${message}/feedback`, "PUT", words);
      expect(response.status).toBe(200);
      return (await response.json()) as { feedback: object };
    };
    expect(await rate("ben", bens, { rating: "down", reasons: ["incomplete"], comment: WORDS })).toMatchObject({
      feedback: { rating: "down", reasons: ["incomplete"], comment: WORDS },
    });
    await rate("clara", claras, { rating: "up", reasons: [], comment: null });
    return { chat, bens, claras, unrated };
  };

  /** The first event of the open chat. */
  const openedState = async (who: string, chatId: string) => {
    const abort = new AbortController();
    const response = await aiRoutes.request(`/conversations/${chatId}/stream`, { headers: headers[who], signal: abort.signal });
    expect(response.status).toBe(200);
    const decoder = new TextDecoder();
    let text = "";
    for await (const piece of response.body!) {
      text += decoder.decode(piece, { stream: true });
      if (text.includes("\n\n")) break;
    }
    abort.abort();
    return text.slice(0, text.indexOf("\n\n")).split("\ndata: ")[1]!;
  };
  type Answer = { messages: { id: string; feedback: { rating: string; reasons: string[]; comment: string | null } | null }[] };

  test("everybody who reads the chat sees the thumb, and only the person for whom the answer ran gets the words", async () => {
    const { chat, bens, claras, unrated } = await addRatedChat();
    const ways: Record<string, (who: string) => Promise<string>> = {
      messages: async (who) => (await ask(who, `/conversations/${chat.shortId}/messages`)).text(),
      search: async (who) => (await ask(who, `/conversations/${chat.shortId}/messages/search?q=Linen`)).text(),
      "the chat itself": async (who) => (await ask(who, `/conversations/${chat.shortId}`)).text(),
      "the open chat": (who) => openedState(who, chat.shortId),
    };
    const readers = { ben: true, "ben's phone": true, "ben's API key": true, anna: false, clara: false, "clara's API key": false };
    for (const [way, read] of Object.entries(ways))
      for (const [who, own] of Object.entries(readers)) {
        const text = await read(who);
        const ratings = Object.fromEntries((JSON.parse(text) as Answer).messages.map(({ id, feedback }) => [id, feedback]));
        expect({ way, who, words: text.includes(WORDS) || text.includes("incomplete") }).toEqual({ way, who, words: own });
        expect({ way, who, ratings }).toMatchObject({
          way,
          who,
          ratings: {
            [bens]: { rating: "down", reasons: own ? ["incomplete"] : [], comment: own ? WORDS : null },
            [claras]: { rating: "up", reasons: [], comment: null },
            [unrated]: null,
          },
        });
      }
  });

  test("a copy of the chat brings no rating, for nobody", async () => {
    const { chat, unrated } = await addRatedChat();
    for (const who of ["ben", "clara"]) {
      const response = await ask(who, `/conversations/${chat.shortId}/messages/${unrated}/fork`, "POST", {});
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("Linen for Ben");
      expect(text).not.toContain(WORDS);
      const copy = (JSON.parse(text) as { conversation: { id: string } }).conversation.id;
      const [stored] = await sql<{ messages: number; ratings: number }[]>`
        SELECT count(*)::int AS messages, count(message.feedback_rating)::int AS ratings
        FROM ai.messages message JOIN ai.conversations chat ON chat.id = message.conversation_id WHERE chat.short_id = ${copy}`;
      expect(stored).toEqual({ messages: 3, ratings: 0 });
    }
  });

  test("the person who loses the agent gets nothing of their words anymore, and the administration keeps them", async () => {
    const { chat, bens } = await addRatedChat();
    await sql`DELETE FROM auth.access WHERE user_id = ${people.ben}::uuid`;
    expect((await ask("ben", `/conversations/${chat.shortId}/messages`)).status).toBe(404);
    const others = await (await ask("anna", `/conversations/${chat.shortId}/messages`)).text();
    expect(others).toContain('"rating":"down"');
    expect(others).not.toContain(WORDS);
    expect(await sql`SELECT feedback_comment FROM ai.messages WHERE short_id = ${bens}`.values()).toEqual([[WORDS]]);
  });
});
