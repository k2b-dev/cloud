import { anchorHash, parseNoteLink } from "@k2b/editor/markdown/lib/heading-anchors";
import type { PrettyTableOptions } from "@k2b/editor/markdown/pretty-table";
import { extractAttachmentId } from "@k2b/editor/markdown/urls";

export const notebookTableOptions = (notebookId?: string): PrettyTableOptions => ({
  resolveUrl: (kind, ref) => {
    if (kind === "tag") return notebookId ? `/app/notebooks/${notebookId}/tags/${encodeURIComponent(ref.toLowerCase())}` : "#";
    const file = extractAttachmentId(ref);
    if (notebookId && file) return `/api/notebooks/${notebookId}/attachments/${file}/content?v=1`;
    const note = parseNoteLink(ref);
    return notebookId && note ? `/app/notebooks/${notebookId}/notes/${note.noteId}${anchorHash(note.anchor)}` : ref;
  },
});
