import { type FileViewPreviewKind, getFileViewPreviewKind } from "@k2b/ui";

export type PreviewAttachment = { id: string; filename: string; mimeType: string; sizeBytes: number };

/**
 * How the Lightbox shows this attachment, or null when it has no preview. The content endpoint serves images other
 * than SVG and PDFs inline, which the Lightbox needs. It serves audio and video only as downloads, so they have none.
 */
export const attachmentPreviewKind = (attachment: PreviewAttachment): FileViewPreviewKind | null => {
  const kind = getFileViewPreviewKind({ path: attachment.filename, mediaType: attachment.mimeType, size: attachment.sizeBytes });
  if (kind === "image") return attachment.mimeType.startsWith("image/") && attachment.mimeType !== "image/svg+xml" ? kind : null;
  if (kind === "pdf") return attachment.mimeType === "application/pdf" ? kind : null;
  return kind === "audio" || kind === "video" ? null : kind;
};
