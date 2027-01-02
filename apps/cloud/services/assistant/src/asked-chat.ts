import { type AiConversation, aiConversations } from "@k2b/cloud/ai";
import type { RequestAuthority } from "@k2b/cloud/server";
import { err, fail, i18n, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";

const words = i18n.define({
  baseLocale: "en",
  messages: {
    en: { onlyInPerson: "Only you can write in this chat. Open it in the browser." },
    de: { onlyInPerson: "Nur du kannst in diesem Chat schreiben. Öffne ihn im Browser." },
  },
});
/** Why a program gets no further in the private chat of its person, and the way that is open. */
export const onlyInPersonText = (locale: string): string => words.resolve([locale]).t.onlyInPerson;

/** The chat under the ID that people see or under the internal one. */
const referenceOf = (chat: string) => (z.uuid().safeParse(chat).success ? { conversationId: chat } : { shortId: chat });

/** The chat for a request that only reads in it, or null. A chat of somebody else and a missing one read the same. */
export const chatToRead = async (chat: string, asker: RequestAuthority): Promise<AiConversation | null> => {
  const reference = referenceOf(chat);
  return "conversationId" in reference
    ? aiConversations.getConversation({ ...reference, asker })
    : aiConversations.getConversationByShortId({ ...reference, asker });
};

/** The chat for a request that writes, answers or starts something in it, or the answer for the person. */
export const chatToUse = async (chat: string, asker: RequestAuthority, locale: string): Promise<Result<AiConversation>> => {
  const found = await aiConversations.getConversationToUse({ ...referenceOf(chat), asker });
  if (found.ok) return ok(found.conversation);
  return fail(found.reason === "only_in_person" ? err.forbidden(onlyInPersonText(locale)) : err.notFound("Conversation"));
};

/** A chat together with the request that has just read it, so that the first view of a page does not read it once more. */
export type ChatOfRequest = { chat: AiConversation; readBy: RequestAuthority };

/** The handed chat counts only for the very request that read it. For every other one the rule decides here. */
export const chatOfRequest = async (chat: string, asker: RequestAuthority, handed?: ChatOfRequest): Promise<AiConversation | null> =>
  handed?.readBy === asker && handed.chat.shortId === chat ? handed.chat : chatToRead(chat, asker);
