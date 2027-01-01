import type { ChatAttachment, ChatMention, ChatModelOption, ChatSubmitInput } from "@k2b/ui";
import { aiDraftUpload } from "../draft-content";
import { AI_TURN_IMAGE_MAX_TOTAL_BYTES } from "../limits";
import type { AiQuoteDraft } from "../quote-markers";
import type { AiResourceMarker } from "../resource-markers";
import { type AiDraftContentPart, type AiDraftUpload, type AiUserContentPart, isAiImageMediaType } from "../types";
import {
  type AiComposerAttachment,
  FILE_INPUT_ACCEPT,
  imageSrc,
  MAX_ATTACHMENTS,
  type PendingAiImage,
  type PendingAiVfsFile,
  readImageFile,
  readVfsFile,
  VFS_FILE_MAX_BYTES,
} from "./message-utils";
import { aiChatMessages } from "./messages";

export type { AiComposerAttachment } from "./message-utils";

export const AI_PASTED_TEXT_ATTACHMENT_THRESHOLD = 8_000;
export const AI_COMPOSER_TEXT_MAX_CHARS = 20_000;
const AI_COMPOSER_TEXT_MAX_BYTES = AI_COMPOSER_TEXT_MAX_CHARS * 4;
const AI_PASTED_TEXT_FILE_NAME = /^pasted-(?:text|[a-f0-9]{8})(?:-\d+)?\.txt$/i;

export type AiComposerSendInput = {
  draftContent?: AiDraftContentPart[];
  message?: string;
  content?: AiUserContentPart[];
  files?: File[];
  resources?: AiResourceMarker[];
  /** Passages quoted from the conversation, above the field. */
  quotes?: AiQuoteDraft[];
  storedFiles?: Array<{ path: string; mediaType: string; size: number; version: number }>;
  /** Files of the draft whose upload has finished. */
  uploads?: AiDraftUpload[];
};

export type AiComposerFileResult = {
  attachments: AiComposerAttachment[];
  errors: string[];
  discarded: number;
};

export const aiComposerFileAccept = FILE_INPUT_ACCEPT;

/**
 * The `maxTotalBytes` for `chooseFiles` while a composer holds `attached` attachments. Files from Cloud apps are read into
 * the browser before `readAiComposerFiles` checks them, so together they stay within what the draft can still take:
 * each free slot at most the largest file the composer attaches. 0 when every slot is taken.
 */
export const aiComposerChooseMaxBytes = (attached: number): number => Math.max(0, MAX_ATTACHMENTS - attached) * VFS_FILE_MAX_BYTES;

export const aiChatModelOptions = (
  profiles: readonly import("../../shared/ai-models").AiPeopleModels["options"][number][],
): ChatModelOption[] =>
  profiles.map((profile) => ({
    id: profile.id,
    label: [profile.label, profile.variantLabel].filter(Boolean).join(" · "),
    description: profile.description,
    image: profile.icon.kind === "image" ? profile.icon.src : undefined,
    icon: "ti ti-sparkles",
  }));

const isTextAttachment = (
  attachment: AiComposerAttachment,
): attachment is Extract<AiComposerAttachment, { kind: "file" | "stored-file" | "upload" }> =>
  (attachment.kind === "file" || attachment.kind === "stored-file" || attachment.kind === "upload") &&
  (attachment.mediaType.startsWith("text/") || ["application/json", "application/xml", "application/yaml"].includes(attachment.mediaType));

const attachmentName = (attachment: AiComposerAttachment): string =>
  isTextAttachment(attachment) && AI_PASTED_TEXT_FILE_NAME.test(attachment.name) ? "Pasted text" : attachment.name;

const isUploadedImage = (attachment: AiComposerAttachment): boolean =>
  attachment.kind === "upload" && isAiImageMediaType(attachment.mediaType);

export const aiChatAttachments = (
  attachments: readonly AiComposerAttachment[],
  options: {
    onShowText?: (attachment: AiComposerAttachment) => void | Promise<void>;
    /** Where an uploaded image of the draft can be seen. */
    uploadUrl?: (id: string) => string | null | undefined;
    /** The reader's locale for the label of `onShowText`. */
    locale?: string;
  } = {},
): ChatAttachment[] =>
  attachments.map((attachment) => ({
    id: attachment.id,
    name: attachmentName(attachment),
    size: "size" in attachment ? attachment.size : undefined,
    kind: attachment.kind === "image" || isUploadedImage(attachment) ? "image" : attachment.kind === "resource" ? "resource" : "file",
    icon:
      attachment.kind === "image" || isUploadedImage(attachment)
        ? "ti ti-photo"
        : isTextAttachment(attachment)
          ? "ti ti-file-text"
          : attachment.icon.startsWith("ti ")
            ? attachment.icon
            : `ti ${attachment.icon}`,
    href: attachment.kind === "resource" ? attachment.href : undefined,
    previewUrl:
      attachment.kind === "image"
        ? imageSrc(attachment)
        : isUploadedImage(attachment)
          ? (options.uploadUrl?.(attachment.id) ?? undefined)
          : undefined,
    data: attachment,
    action:
      options.onShowText && isTextAttachment(attachment) && attachment.size <= AI_COMPOSER_TEXT_MAX_BYTES
        ? {
            id: "show-text",
            label: aiChatMessages(options.locale ?? "en").showInTextField,
            icon: "ti ti-text-plus",
            onSelect: () => options.onShowText?.(attachment),
          }
        : undefined,
  }));

export const createAiPastedTextFile = (text: string): File =>
  new File([text], `pasted-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}.txt`, { type: "text/plain" });

export const shouldAttachAiPastedText = (text: string, currentTextLength = 0): boolean =>
  text.length >= AI_PASTED_TEXT_ATTACHMENT_THRESHOLD || currentTextLength + text.length > AI_COMPOSER_TEXT_MAX_CHARS;

const isAiComposerAttachment = (value: unknown): value is AiComposerAttachment => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AiComposerAttachment>;
  return (
    ["image", "file", "upload", "stored-file", "resource"].includes(candidate.kind ?? "") &&
    typeof candidate.id === "string" &&
    typeof candidate.name === "string"
  );
};

export const aiComposerAttachmentRecords = (attachments: readonly ChatAttachment[]): AiComposerAttachment[] =>
  attachments.map((attachment) => attachment.data).filter(isAiComposerAttachment);

export const aiComposerSendInput = (input: ChatSubmitInput): AiComposerSendInput => {
  const attachments = aiComposerAttachmentRecords(input.attachments);
  if (input.mentions?.length) {
    const draftContent: AiDraftContentPart[] = [];
    let offset = 0;
    for (const mention of [...(input.mentions ?? [])].sort((a, b) => a.start - b.start)) {
      if (mention.start < offset || mention.end > input.text.length || mention.start >= mention.end) continue;
      const attachment = aiComposerAttachmentRecords([mention.attachment])[0];
      if (!attachment || attachment.kind === "file" || attachment.kind === "image") continue;
      if (mention.start > offset) draftContent.push({ type: "text", text: input.text.slice(offset, mention.start) });
      draftContent.push(composerAttachmentPart(attachment, true));
      offset = mention.end;
    }
    if (offset < input.text.length) draftContent.push({ type: "text", text: input.text.slice(offset) });
    for (const attachment of attachments) {
      if (attachment.kind !== "file" && attachment.kind !== "image") draftContent.push(composerAttachmentPart(attachment));
    }
    const files = attachments.flatMap((attachment) => (attachment.kind === "file" || attachment.kind === "image" ? [attachment.file] : []));
    return { draftContent, files: files.length ? files : undefined };
  }
  const files = attachments.filter(
    (attachment): attachment is PendingAiImage | PendingAiVfsFile => attachment.kind === "image" || attachment.kind === "file",
  );
  const resources = attachments
    .filter((attachment) => attachment.kind === "resource")
    .map((attachment) => ({ ref: attachment.ref, title: attachment.name, icon: attachment.icon, href: attachment.href }));
  const storedFiles = attachments
    .filter((attachment) => attachment.kind === "stored-file")
    .map(({ path, mediaType, size, version }) => ({ path, mediaType, size, version }));
  const uploads = attachments.filter((attachment) => attachment.kind === "upload").map(aiDraftUpload);
  const content =
    attachments.length > 0
      ? ([...(input.text ? [{ type: "text" as const, text: input.text }] : [])] satisfies AiUserContentPart[])
      : undefined;

  return {
    message: input.text || undefined,
    content: content?.length ? content : undefined,
    files: files.length ? files.map((attachment) => attachment.file) : undefined,
    resources: resources.length ? resources : undefined,
    storedFiles: storedFiles.length ? storedFiles : undefined,
    uploads: uploads.length ? uploads : undefined,
  };
};

export const readAiComposerFiles = async (
  files: readonly File[],
  options: {
    acceptsImages?: boolean;
    currentCount?: number;
    currentImageBytes?: number;
    /** The reader's locale for the reasons a file cannot be attached. */
    locale?: string;
  },
): Promise<AiComposerFileResult> => {
  const t = aiChatMessages(options.locale ?? "en");
  const remaining = Math.max(0, MAX_ATTACHMENTS - (options.currentCount ?? 0));
  const candidates = files.slice(0, remaining);
  const errors: string[] = [];
  const attachments: AiComposerAttachment[] = [];
  let imageBytes = options.currentImageBytes ?? 0;

  for (const file of candidates) {
    if (file.type.startsWith("image/") && options.acceptsImages === false) {
      errors.push(t.attachImageNeedsModel({ name: file.name }));
      continue;
    }
    if (file.type.startsWith("image/") && imageBytes + file.size > AI_TURN_IMAGE_MAX_TOTAL_BYTES) {
      errors.push(t.attachImagesTooLarge({ name: file.name, megabytes: AI_TURN_IMAGE_MAX_TOTAL_BYTES / (1024 * 1024) }));
      continue;
    }
    try {
      attachments.push(file.type.startsWith("image/") ? await readImageFile(file) : await readVfsFile(file));
      if (file.type.startsWith("image/")) imageBytes += file.size;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : t.attachFailed({ name: file.name }));
    }
  }

  return {
    attachments,
    errors,
    discarded: Math.max(0, files.length - candidates.length),
  };
};

const composerAttachmentPart = (
  attachment: Exclude<AiComposerAttachment, { kind: "image" | "file" }>,
  inline = false,
): AiDraftContentPart => {
  if (attachment.kind === "resource")
    return { type: "resource", ref: attachment.ref, title: attachment.name, icon: attachment.icon, href: attachment.href, inline };
  if (attachment.kind === "upload") return { type: "upload", ...aiDraftUpload(attachment) };
  return {
    type: "file",
    path: attachment.path,
    version: attachment.version,
    mediaType: attachment.mediaType,
    size: attachment.size,
    inline,
  };
};

/** A file of the draft as the composer shows it. */
export const aiUploadAttachment = (upload: AiDraftUpload): Extract<AiComposerAttachment, { kind: "upload" }> => ({
  kind: "upload",
  ...aiDraftUpload(upload),
  icon: "ti ti-file",
});

/** The files of a draft among `attachments` by their uploads, finished or not. */
export const aiComposerUploads = (attachments: readonly AiComposerAttachment[]): AiDraftUpload[] =>
  attachments.flatMap((attachment) =>
    attachment.kind === "upload" || attachment.kind === "file" || attachment.kind === "image" ? [aiDraftUpload(attachment)] : [],
  );

/** How much of the limit for images in one message `attachments` take. */
export const aiComposerImageBytes = (attachments: readonly AiComposerAttachment[]): number =>
  aiComposerUploads(attachments).reduce((sum, file) => sum + (isAiImageMediaType(file.mediaType) ? file.size : 0), 0);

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
