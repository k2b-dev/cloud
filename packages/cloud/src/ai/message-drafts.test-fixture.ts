import { sql } from "../runtime/clients";
import { inBrowser } from "./agents/chat-access.test-fixture";
import { readMessageDraft, saveMessageDraft } from "./message-drafts";
import type { AiDraftContentPart } from "./types";

/** The text in the input of a chat, as this person finds it in their browser. */
export const draftOf = async (conversationId: string, userId: string) =>
  readMessageDraft({ authority: await inBrowser(userId), conversationId });

/** Writes in the input as this person does it in their browser. */
export const writeDraft = async (conversationId: string, userId: string, content: string | AiDraftContentPart[]) => {
  const authority = await inBrowser(userId);
  const { revision } = await readMessageDraft({ authority, conversationId });
  const parts = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  return sql.begin((tx) => saveMessageDraft(tx, { authority, conversationId, expectedRevision: revision, content: parts }));
};
