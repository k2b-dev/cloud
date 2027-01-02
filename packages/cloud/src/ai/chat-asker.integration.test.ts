import { afterAll, beforeAll, expect, test } from "bun:test";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import { createAccess } from "../server/services/access";
import { approvals } from "../services/approvals";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { defaultAgentId, prepareAgents } from "./agents/agents.test-fixture";
import { type ChatLevel, chatLevelReaches } from "./agents/chat-access";
import { addChat, asAccount, inBrowser, passedOn } from "./agents/chat-access.test-fixture";
import { chatsOfAskerSql } from "./chat-asker";
import {
  createAiConversationArtifact,
  createAiConversationView,
  readAiConversationFile,
  statAiConversationFile,
  writeAiConversationFile,
} from "./files-store";
import { AiConversationCreationError } from "./new-chat";
import { countAiOpenQuestions, listAiOpenQuestions } from "./open-questions";
import { aiResourceMarker } from "./resource-markers";
import { createAiShortId } from "./short-id";
import { AiMainChatKept, aiConversations } from "./store";
import type { AiChatAsker, AiChatAskerInput, AiConversationService } from "./types";

type Chat = { id: string; shortId: string };
/** Whether the function did its work in this chat for the one who asks. */
type Ask = (asker: AiChatAsker, chat: Chat) => Promise<boolean>;
/** `listed`: it shows the chats of the default agent of the person, and only the threads. */
type Entry = {
  needs: "listed" | "read" | "use";
  /** Only a thread can be archived or copied, and a private chat is a main chat. */
  threads?: true;
  ask: Ask;
};

/** Every function of the service that takes an asker. A new one without an entry below does not pass the type check. */
type AskedFunction = {
  [Name in keyof AiConversationService]: Parameters<AiConversationService[Name]>[0] extends AiChatAskerInput ? Name : never;
}[keyof AiConversationService];
type Creates = "createConversation" | "createPlaceConversation";

const bytes = new TextEncoder().encode("Example");
const refOf = (chat: Chat) => ({ type: "example.item", id: chat.shortId });
const placeAt = (chat: Chat) =>
  sql`UPDATE ai.conversations SET place_type = 'example.item', place_id = ${chat.shortId}, place_title = 'Example' WHERE id = ${chat.id}::uuid`;
const addFile = (chat: Chat) => sql`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
  VALUES (${chat.id}::uuid, '/example.txt', ${bytes}, 'text/plain', ${bytes.byteLength}, 'assistant')`;
const userOf = (asker: AiChatAsker) => {
  if ("storedPersonId" in asker) return asker.storedPersonId;
  if (asker.accessSubject.type !== "user") throw new Error("Only a person asks here");
  return asker.accessSubject.userId;
};
/** The approval asks the person who asks here, so only the chat decides. Without anybody it asks the person of the chat. */
const addApproval = async (asker: AiChatAsker | null | undefined, chat: Chat): Promise<string> => {
  const [owner] = await sql<{ id: string }[]>`SELECT agent.owner_user_id AS id FROM ai.conversations chat
    JOIN ai.agents agent ON agent.id = chat.agent_id WHERE chat.id = ${chat.id}::uuid`;
  const person = asker ? userOf(asker) : owner!.id;
  const [turn] = await sql<{ id: string }[]>`INSERT INTO ai.turns (short_id, conversation_id, status, run_config)
    VALUES (${createAiShortId()}, ${chat.id}::uuid, 'waiting_for_action', '{"kind":"chat"}'::jsonb) RETURNING id`;
  const request = await approvals.request({
    appId: "mail",
    action: "draft.send",
    requester: { kind: "assistant_turn", appId: "assistant", ref: `${turn!.id}/send` },
    subjectId: person,
    approverUserId: person,
    assurance: "standard",
    sentence: "Send this draft",
    input: {},
    expiresInMs: 600_000,
  });
  if (!request.ok) throw new Error("The prepared approval is missing");
  await sql`INSERT INTO ai.pending_actions (conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope, approval_id)
    VALUES (${chat.id}::uuid, ${turn!.id}::uuid, 'send', 'approval', 'pending', 'mail.draft.send', '{}'::jsonb, 'draft', ${request.id}::uuid)`;
  return request.id;
};
const succeeds = (work: Promise<unknown>, ...refusals: string[]) =>
  work.then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && refusals.includes(error.message)) return false;
      throw error;
    },
  );
const shows = (chats: readonly { id: string }[], chat: Chat) => chats.some(({ id }) => id === chat.id);

const SERVICE: Record<Exclude<AskedFunction, Creates>, Entry> = {
  findPlaceConversation: {
    needs: "listed",
    ask: async (asker, chat) => {
      await placeAt(chat);
      return (await aiConversations.findPlaceConversation({ asker, ref: refOf(chat) }))?.id === chat.id;
    },
  },
  listConversations: { needs: "listed", ask: async (asker, chat) => shows(await aiConversations.listConversations({ asker }), chat) },
  listSidebarConversations: {
    needs: "listed",
    ask: async (asker, chat) => shows(await aiConversations.listSidebarConversations({ asker }), chat),
  },
  listConversationsPage: {
    needs: "listed",
    ask: async (asker, chat) => shows((await aiConversations.listConversationsPage({ asker, page: 1, perPage: 100 })).items, chat),
  },
  getConversationCounts: {
    needs: "listed",
    ask: async (asker, chat) => {
      const before = await aiConversations.getConversationCounts({ asker });
      await placeAt(chat);
      return (await aiConversations.getConversationCounts({ asker })).places.total === before.places.total + 1;
    },
  },
  getConversation: {
    needs: "read",
    ask: async (asker, chat) => (await aiConversations.getConversation({ asker, conversationId: chat.id }))?.id === chat.id,
  },
  getConversationByShortId: {
    needs: "read",
    ask: async (asker, chat) => (await aiConversations.getConversationByShortId({ asker, shortId: chat.shortId }))?.id === chat.id,
  },
  listRecentSentResourceRefs: {
    needs: "listed",
    ask: async (asker, chat) => {
      const message = { role: "user", content: [{ type: "text", text: aiResourceMarker({ ref: refOf(chat) }) }] };
      await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message)
        VALUES (${createAiShortId()}, ${chat.id}::uuid, 1, 'message', 'user', ${JSON.stringify(message)}::text::jsonb)`;
      return (await aiConversations.listRecentSentResourceRefs({ asker })).some(({ ref }) => ref.id === chat.shortId);
    },
  },
  listUserConversationResources: {
    needs: "listed",
    ask: async (asker, chat) => {
      await aiConversations.indexConversationResources({ conversationId: chat.id, resources: [{ ref: refOf(chat), title: "Example" }] });
      const { resources } = await aiConversations.listUserConversationResources({ asker, place: "none" });
      return resources.some(({ ref }) => ref.id === chat.shortId);
    },
  },
  getConversationToUse: {
    needs: "use",
    ask: async (asker, chat) => (await aiConversations.getConversationToUse({ asker, conversationId: chat.id })).ok,
  },
  archivePlaceConversation: {
    needs: "use",
    threads: true,
    ask: async (asker, chat) => {
      await placeAt(chat);
      return aiConversations.archivePlaceConversation({ asker, conversationId: chat.id, ref: refOf(chat) });
    },
  },
  forkConversation: {
    needs: "use",
    threads: true,
    ask: (asker, chat) =>
      succeeds(
        aiConversations.forkConversation({ asker, sourceConversationId: chat.id, throughSeq: 0 }),
        "The conversation from this request is no longer available.",
      ),
  },
  updateConversationMetadata: {
    needs: "use",
    ask: async (asker, chat) =>
      (await aiConversations.updateConversationMetadata({ asker, conversationId: chat.id, title: "New name" }))?.title === "New name",
  },
  setConversationPinned: {
    needs: "use",
    ask: async (asker, chat) => Boolean(await aiConversations.setConversationPinned({ asker, conversationId: chat.id, pinned: true })),
  },
  setConversationDone: {
    needs: "use",
    ask: async (asker, chat) => (await aiConversations.setConversationDone({ asker, conversationId: chat.id, done: true })).ok,
  },
  archiveConversation: {
    needs: "use",
    threads: true,
    ask: async (asker, chat) => Boolean(await aiConversations.archiveConversation({ asker, conversationId: chat.id })),
  },
  restoreConversation: {
    needs: "use",
    threads: true,
    ask: async (asker, chat) => {
      await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chat.id}::uuid`;
      return Boolean(await aiConversations.restoreConversation({ asker, conversationId: chat.id }));
    },
  },
  markConversationViewed: {
    needs: "use",
    ask: (asker, chat) => aiConversations.markConversationViewed({ asker, conversationId: chat.id }),
  },
  createCompactionTurn: {
    needs: "use",
    ask: (asker, chat) =>
      succeeds(
        aiConversations.createCompactionTurn({ asker, conversationId: chat.id, modelId: "example", runConfig: { kind: "compact" } }),
        "Conversation not found.",
      ),
  },
  findPendingTurnActionByApproval: {
    needs: "use",
    ask: async (asker, chat) => {
      const approvalId = await addApproval(asker, chat);
      return (await aiConversations.findPendingTurnActionByApproval({ asker, approvalId })) !== null;
    },
  },
};

const FUNCTIONS: Record<string, Entry> = {
  statAiConversationFile: {
    needs: "read",
    ask: async (asker, chat) => {
      await addFile(chat);
      return (await statAiConversationFile({ asker, conversationId: chat.id, path: "/example.txt" })) !== null;
    },
  },
  readAiConversationFile: {
    needs: "read",
    ask: async (asker, chat) => {
      await addFile(chat);
      return (await readAiConversationFile({ asker, conversationId: chat.id, path: "/example.txt" })) !== null;
    },
  },
  createAiConversationArtifact: {
    needs: "use",
    ask: (asker, chat) =>
      succeeds(
        createAiConversationArtifact({
          asker,
          conversationId: chat.id,
          path: "/example.txt",
          bytes,
          mediaType: "text/plain",
          producerCallKey: "example",
        }),
        "Conversation access denied",
      ),
  },
  writeAiConversationFile: {
    needs: "use",
    ask: (asker, chat) =>
      succeeds(
        writeAiConversationFile({
          asker,
          conversationId: chat.id,
          path: "/example.txt",
          bytes,
          mediaType: "text/plain",
          expectedVersion: null,
        }),
        "Conversation access denied",
      ),
  },
  createAiConversationView: {
    needs: "use",
    ask: (asker, chat) =>
      succeeds(
        createAiConversationView({
          asker,
          conversationId: chat.id,
          turnId: "turn",
          runId: "run",
          index: 0,
          view: { version: 1, blocks: [{ kind: "Text", text: "Example" }] },
        }),
        "Conversation access denied",
      ),
  },
  listAiOpenQuestions: {
    needs: "read",
    ask: async (asker, chat) => {
      const id = await addApproval(asker, chat);
      const { items } = await listAiOpenQuestions({ asker, locale: "en", timeZone: "UTC" });
      return items.some((item) => item.id === id);
    },
  },
  countAiOpenQuestions: {
    needs: "read",
    ask: async (asker, chat) => {
      const before = await countAiOpenQuestions(asker);
      await addApproval(asker, chat);
      return (await countAiOpenQuestions(asker)) === before + 1;
    },
  },
};

/** The contract "who asks" (#7525): each function asks the one rule itself and knows its own level. */
databaseSuite()("who asks for a chat", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const agents = prepareAgents();
  let [member, stranger, team, teamAccount] = ["", "", "", ""];
  /** A new private chat of the member. A person has only one with an agent, so each comes with an agent of its own. */
  const addPrivateChat = async () =>
    addChat({
      agentId: (await agents.addPrivateChats({ grants: [{ principal: { type: "user", userId: member }, level: "read" }] })).id,
      privateTo: member,
    });
  const askers: { name: string; level: ChatLevel; listed?: true; asker: AiChatAsker; chat: () => Promise<string> }[] = [];

  beforeAll(async () => {
    database = await useMigratedDatabase("chat_asker");
    [member, stranger] = [await agents.addPerson("Anna Example"), await agents.addPerson("Ben Example")];
    const grants = [{ principal: { type: "user" as const, userId: member }, level: "read" as const }];
    const shared = await agents.addTeam({ grants });
    [team, teamAccount] = [shared.id, shared.accountId];
    const own = () => addChat({ userId: member });
    await defaultAgentId(member);
    const further = (await agents.addPersonal(member)).id;
    const inFurther = () => addChat({ agentId: further });
    const inTeam = () => addChat({ agentId: team });
    const browser = await inBrowser(member);
    askers.push(
      { name: "the person in a chat of their default agent", level: "manage", listed: true, asker: browser, chat: own },
      { name: "a program for them there", level: "manage", listed: true, asker: await passedOn(browser), chat: own },
      { name: "the stored person there", level: "manage", listed: true, asker: { storedPersonId: member }, chat: own },
      { name: "a stranger there", level: "none", asker: await inBrowser(stranger), chat: own },
      { name: "the person in a chat of a further agent of theirs", level: "manage", asker: browser, chat: inFurther },
      { name: "the person in their private chat", level: "manage", asker: browser, chat: addPrivateChat },
      { name: "a program for them in their private chat", level: "read", asker: await passedOn(browser), chat: addPrivateChat },
      { name: "the stored person in their private chat", level: "read", asker: { storedPersonId: member }, chat: addPrivateChat },
      { name: "the person in the chat of a team", level: "use", asker: browser, chat: inTeam },
      { name: "the stored person in the chat of a team", level: "use", asker: { storedPersonId: member }, chat: inTeam },
      { name: "a stranger", level: "none", asker: await inBrowser(stranger), chat: addPrivateChat },
      { name: "a stored stranger", level: "none", asker: { storedPersonId: stranger }, chat: inTeam },
    );
  }, 60_000);
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await database?.drop();
  }, 60_000);

  const chatOf = async (id: string): Promise<Chat> => {
    const [chat] = await sql<Chat[]>`SELECT id, short_id AS "shortId" FROM ai.conversations WHERE id = ${id}::uuid`;
    if (!chat) throw new Error("The prepared chat is missing");
    return chat;
  };

  for (const [name, { needs, threads, ask }] of Object.entries({ ...SERVICE, ...FUNCTIONS }))
    test(`${name} needs "${needs}"`, async () => {
      for (const { name: who, level, listed = false, asker, chat } of askers) {
        if (threads && chat === addPrivateChat) continue;
        const may = needs === "listed" ? listed : chatLevelReaches(level, needs);
        expect(`${who}: ${await ask(asker, await chatOf(await chat()))}`).toBe(`${who}: ${may}`);
      }
    });

  test("without somebody who asks, no function opens a chat or changes one", async () => {
    const chatRows = () => sql`SELECT id, title, pinned_at, done, last_viewed_at FROM ai.conversations ORDER BY id`;
    // `null` too: somebody who passes on what they have not checked must not open the way of Cloud itself.
    for (const nobody of [undefined, null] as unknown as AiChatAsker[])
      for (const [name, { ask }] of Object.entries({ ...SERVICE, ...FUNCTIONS })) {
        const chat = await chatOf(await addChat({ userId: member }));
        const before = await chatRows();
        expect(await ask(nobody, chat).catch((error: unknown) => error), `${name}, ${nobody}`).toBeInstanceOf(TypeError);
        expect({ name, chats: await chatRows() }).toEqual({ name, chats: before });
        // `restoreConversation` gets a chat that its preparation has archived: that one has to stay archived.
        const [{ archived } = {}] = await sql<{ archived: boolean }[]>`
          SELECT archived_at IS NOT NULL AS archived FROM ai.conversations WHERE id = ${chat.id}::uuid`;
        expect({ name, archived }).toEqual({ name, archived: name === "restoreConversation" });
      }
    // The work of Cloud itself that holds a chat already asks nobody.
    const held = await addChat({ userId: member });
    expect((await aiConversations.getConversationUnchecked({ conversationId: held }))?.id).toBe(held);
  });

  test("a stored person without an id is nobody, and starts no chat", async () => {
    const chatsNow = async () => (await sql`SELECT count(*)::int AS chats FROM ai.conversations`)[0].chats as number;
    const before = await chatsNow();
    const nobody = { storedPersonId: "" };
    await expect(aiConversations.createConversation({ asker: nobody })).rejects.toThrow("The stored person is missing.");
    await expect(aiConversations.createConversation({ asker: nobody, requestId: crypto.randomUUID() })).rejects.toThrow(
      "The stored person is missing.",
    );
    expect(await chatsNow()).toBe(before);
  });

  test("a refusal names the way only for one's own private chat", async () => {
    const chat = await chatOf(await addPrivateChat());
    const ask = async (asker: AiChatAsker, shortId = chat.shortId) => {
      const found = await aiConversations.getConversationToUse({ asker, shortId });
      return found.ok ? "ok" : found.reason;
    };
    const browser = await inBrowser(member);
    expect(await ask(browser)).toBe("ok");
    expect(await ask(await passedOn(browser))).toBe("only_in_person");
    expect(await ask({ storedPersonId: member })).toBe("only_in_person");
    expect(await ask(await inBrowser(stranger))).toBe("not_found");
    expect(await ask(await inBrowser(stranger), createAiShortId())).toBe("not_found");
  });

  test("a query that locks a chat asks for a request and for a stored person alike", async () => {
    const chat = await addChat({ userId: member });
    const lock = (asker: AiChatAsker) =>
      sql.begin(async (tx) => {
        const mayUse = chatsOfAskerSql(asker, { atLeast: "use", alias: "chat" });
        return (await tx`SELECT chat.id FROM ai.conversations chat WHERE chat.id = ${chat}::uuid AND ${mayUse} FOR UPDATE`).length;
      });
    expect(await lock(await inBrowser(member))).toBe(1);
    expect(await lock({ storedPersonId: member })).toBe(1);
    expect(await lock(await inBrowser(stranger))).toBe(0);
    expect(await lock({ storedPersonId: stranger })).toBe(0);
  });

  test("a private chat has no copy, and says so only to whoever could write there", async () => {
    const copyFor = async (asker: AiChatAsker) =>
      aiConversations.forkConversation({ asker, sourceConversationId: await addPrivateChat(), throughSeq: 0 }).then(
        () => "a copy",
        (error: unknown) => (error instanceof AiConversationCreationError ? error.reason : error),
      );
    const browser = await inBrowser(member);
    expect(await copyFor(browser)).toBe("no_threads");
    for (const asker of [await passedOn(browser), { storedPersonId: member }, await inBrowser(stranger)])
      expect(await copyFor(asker)).toBe("unavailable");
  });

  test("a main chat is never archived, and says so only to whoever could write there", async () => {
    const archive = (asker: AiChatAsker, conversationId: string) =>
      aiConversations.archiveConversation({ asker, conversationId }).catch((error: unknown) => error);
    const [main] = await sql<{ id: string }[]>`SELECT id FROM ai.conversations
      WHERE agent_id = ${await defaultAgentId(member)}::uuid AND is_main`;
    const browser = await inBrowser(member);
    for (const chat of [main!.id, await addPrivateChat()]) {
      expect(await archive(browser, chat)).toBeInstanceOf(AiMainChatKept);
      expect(await archive(await inBrowser(stranger), chat)).toBe(false);
      expect(await sql`SELECT 1 FROM ai.conversations WHERE id = ${chat}::uuid AND archived_at IS NULL`).toHaveLength(1);
    }
    expect(await archive(await passedOn(browser), await addPrivateChat())).toBe(false);
  });

  test("a service account has no chat of its own, and its own request opens one of a team with its grant", async () => {
    const asker = await asAccount(teamAccount);
    await expect(aiConversations.createConversation({ asker })).rejects.toMatchObject({ reason: "no_person" });
    const inTeam = await addChat({ agentId: team });
    const found = async () => (await aiConversations.getConversation({ asker, conversationId: inTeam }))?.id;
    expect(await found()).toBeUndefined();
    const access = await createAccess({ principal: { type: "service_account", serviceAccountId: teamAccount }, permission: "read" });
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO ai.agent_access (agent_id, access_id, short_id) VALUES (${team}::uuid, ${access.data.id}::uuid, ${createAiShortId()})`;
    expect(await found()).toBe(inTeam);
    expect(await countAiOpenQuestions(asker)).toBe(0);
    expect(await listAiOpenQuestions({ asker, locale: "en", timeZone: "UTC" })).toMatchObject({ items: [], count: 0 });
    for (const list of [aiConversations.listConversations({ asker }), aiConversations.listSidebarConversations({ asker })])
      expect(await list).toEqual([]);
  });
});
