import { isSafeMarkdownUrl } from "@k2b/editor/markdown/urls";
import { text } from "@k2b/stdlib";

export { isSafeMarkdownUrl } from "@k2b/editor/markdown/urls";

/**
 * Browser-side helpers for the `attach://<shortId>` URL scheme + the click
 * download flow. Used by both lib/editor decorations and the editor
 * components — neutral location to avoid backwards-layered imports.
 *
 * Server-safe regex copies live in `service/attachments.ts`.
 */
import { prompts } from "@k2b/ui";
import { notebookWorkspaceMessages } from "../../[id]/messages";

export type AttachmentRef = {
  id: string;
  kind: "image" | "file";
  filename: string;
};

/** Markdown form for inserting an attachment reference. Image vs file.
 *  Uses the short-id `attach://` scheme — see `service/attachments.ts`
 *  for why we picked `attach://` over `file://`. */
export const attachmentMarkdown = (att: AttachmentRef): string =>
  att.kind === "image" ? `![${att.filename}](attach://${att.id})` : `[${att.filename}](attach://${att.id})`;

/** A size in the locale of the request, in decimal units ("1,83 MB" in German), from stdlib. */
export const formatBytes = (bytes: number, locale: string): string => text.pprintBytes(bytes, { mode: "si", locale });

const ATTACHMENT_URL_RE = /^attach:\/\/([0-9a-zA-Z]{6})$/;
const ATTACHMENT_REF_RE_GLOBAL = /attach:\/\/([0-9a-zA-Z]{6})/g;

export const extractAttachmentId = (url: string): string | null => url.match(ATTACHMENT_URL_RE)?.[1] ?? null;

/** Extract all unique attachment short-ids referenced in a markdown body.
 *  Browser-safe twin of `service/attachments.ts:extractIds`. */
export const extractAttachmentIds = (md: string | null): string[] => {
  if (!md) return [];
  const ids = new Set<string>();
  for (const m of md.matchAll(ATTACHMENT_REF_RE_GLOBAL)) ids.add(m[1]!);
  return Array.from(ids);
};

/** Notebook-scoped content URL with public short IDs end-to-end. */
export const buildAttachmentContentUrl = (notebookId: string, attachmentId: string): string =>
  `/api/notebooks/${encodeURIComponent(notebookId)}/attachments/${encodeURIComponent(attachmentId)}/content?v=1`;

const ATTACHMENT_CONTENT_PATH_RE = /^\/api\/notebooks\/([0-9a-zA-Z-]+)\/attachments\/([0-9a-zA-Z]{6})\/content$/;

/** The notebook and attachment a same-origin content URL points to, as Book renders `attach://` links. */
export const attachmentFromContentUrl = (href: string, base: string): { notebookId: string; attachmentId: string } | null => {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin) return null;
  const [, notebookId, attachmentId] = ATTACHMENT_CONTENT_PATH_RE.exec(url.pathname) ?? [];
  return notebookId && attachmentId ? { notebookId, attachmentId } : null;
};

/**
 * Shared click-to-download flow used by image widgets and file pills.
 * Confirms first to avoid accidental downloads while editing.
 */
export const confirmAndDownload = async (filename: string, url: string): Promise<void> => {
  if (!isSafeMarkdownUrl(url)) return;
  const t = notebookWorkspaceMessages.resolve([document.documentElement.lang]).t;
  const confirmed = await prompts.confirm(t.downloadAttachmentQuestion({ filename }), {
    title: t.downloadAttachment,
    icon: "ti ti-download",
    confirmText: t.download,
  });
  if (!confirmed) return;
  window.open(url, "_blank", "noopener,noreferrer");
};
