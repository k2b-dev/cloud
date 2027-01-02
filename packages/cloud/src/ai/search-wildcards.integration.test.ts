import { beforeAll, expect, test } from "bun:test";
import type { Message } from "@k2b/nessi";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { migrateCloudAi } from "./migrate";
import { aiConversations } from "./store";

// A search reads %, _ and \ as text (#6030): "_" finds the chat whose text has an underscore, not every chat.
// These characters make no full-text lexeme, so only the LIKE match can find them.
const suite = databaseSuite();
const texts = ["50% done", "plan_b", "path\\to", "plain"];

const textOf = (message: Message) => {
  if (!("content" in message)) return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => (typeof part === "string" ? [part] : part.type === "text" ? [part.text] : [])).join("");
};

suite("AI conversation search wildcards", () => {
  beforeAll(async () => {
    await migrateCloudAi();
  });

  test("conversation and message searches read %, _ and \\ as text, not as wildcards", async () => {
    const suffix = crypto.randomUUID();
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`ai-search-wildcards-${suffix}`}, 'local', 'user', 'AI search wildcards')
      RETURNING id
    `;
    const userId = user!.id;
    const conversationIds: string[] = [];
    try {
      for (const title of texts) {
        conversationIds.push((await aiConversations.createConversation({ asker: { storedPersonId: userId }, title })).id);
      }
      const chat = await aiConversations.createConversation({ asker: { storedPersonId: userId }, title: "Messages" });
      conversationIds.push(chat.id);
      const store = aiConversations.createSessionStore({ conversationId: chat.id });
      for (const text of texts) await store.append({ role: "assistant", content: [{ type: "text", text }] });

      const titles = async (search: string) =>
        (await aiConversations.listConversations({ asker: { storedPersonId: userId }, search }))
          .map((conversation) => conversation.title)
          .sort();
      const messages = async (query: string) =>
        (await aiConversations.searchConversationMessages({ conversationId: chat.id, query })).messages.map((row) => textOf(row.message));

      // The chat list also finds a chat by its messages, so "Messages" matches each character through one of them.
      expect(await titles("%")).toEqual(["50% done", "Messages"]);
      expect(await titles("_")).toEqual(["Messages", "plan_b"]);
      expect(await titles("\\")).toEqual(["Messages", "path\\to"]);
      expect(await messages("%")).toEqual(["50% done"]);
      expect(await messages("_")).toEqual(["plan_b"]);
      expect(await messages("\\")).toEqual(["path\\to"]);
    } finally {
      for (const conversationId of conversationIds) await sql`DELETE FROM ai.conversations WHERE id = ${conversationId}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
    }
  });
});
