import { sql } from "../runtime/clients";
import { inBrowser } from "./agents/chat-access.test-fixture";
import { addDraftFile } from "./message-draft-files";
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

/** An upload as a page sends it. */
export const fileForm = (name: string, content: string | Uint8Array<ArrayBuffer>, type = "text/plain"): FormData => {
  const form = new FormData();
  form.append("file", new File([content], name, { type }));
  return form;
};

/** A file that this person attached in their browser. Their draft does not name it yet. */
export const attach = async (conversationId: string, userId: string, name: string, content: string, mediaType = "text/plain") => {
  const file = { id: crypto.randomUUID(), name, mediaType, bytes: new TextEncoder().encode(content) };
  const stored = await sql.begin(async (tx) => {
    await tx`SELECT id FROM ai.conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;
    return addDraftFile(tx, { conversationId, userId }, file);
  });
  return { type: "upload" as const, ...stored };
};
