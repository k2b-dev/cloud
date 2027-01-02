import type { ChatMention } from "@k2b/ui";
import type { AiQuoteDraft } from "../quote-markers";
import type { AiDraftContentPart } from "../types";
import { aiChatAttachments, aiUploadAttachment } from "./composer-adapter";
import type { AiComposerAttachment } from "./message-utils";

/** Hydrate the same ordered content used by the server draft and queued messages. */
export function aiComposerDraft(content: readonly AiDraftContentPart[]): {
  text: string;
  mentions: ChatMention[];
  attachments: AiComposerAttachment[];
  quotes: AiQuoteDraft[];
} {
  let text = "";
  const mentions: ChatMention[] = [];
  const attachments: AiComposerAttachment[] = [];
  const quotes: AiQuoteDraft[] = [];
  for (const part of content) {
    if (part.type === "text") {
      text += part.text;
      continue;
    }
    if (part.type === "quote") {
      quotes.push({ messageId: part.messageId, ...(part.from ? { from: part.from } : {}), text: part.text });
      continue;
    }
    const attachment: AiComposerAttachment =
      part.type === "resource"
        ? {
            kind: "resource",
            id: `resource:${part.ref.type}:${part.ref.id}`,
            ref: part.ref,
            name: part.title ?? part.ref.id,
            icon: part.icon ?? "ti ti-link",
            href: part.href,
          }
        : part.type === "upload"
          ? aiUploadAttachment(part)
          : {
              kind: "stored-file",
              id: `file:${part.path}:${part.version}`,
              path: part.path,
              name: part.path.split("/").at(-1) || part.path,
              version: part.version,
              mediaType: part.mediaType,
              size: part.size,
              icon: "ti ti-file",
            };
    if (part.type !== "upload" && part.inline) {
      mentions.push({ start: text.length, end: text.length + attachment.name.length, attachment: aiChatAttachments([attachment])[0]! });
      text += attachment.name;
    } else attachments.push(attachment);
  }
  return { text, mentions, attachments, quotes };
}
