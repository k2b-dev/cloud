import { countWords, extractOutline, extractTasks, hasOwnContents, withoutCode } from "../../../../lib/note-insights";
import { extractNoteLinks } from "../../../../lib/note-links";
import type { NoteHeadData } from "../../../../service/note-head";
import { extractAttachmentIds } from "../../../lib/editor/attachment-url";

/** What stands under the title of a note with this text, as the server reads it, for a person who may write. */
export const noteHeadOf = (text: string, data: Partial<NoteHeadData> = {}): NoteHeadData => ({
  noteId: "note01",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  noteAuthors: { createdBy: null, lastEditedBy: null },
  initialActivity: { data: [], nextCursor: null },
  tocItems: extractOutline(text),
  ownContents: hasOwnContents(text),
  tasks: extractTasks(text),
  words: countWords(text),
  fileIds: extractAttachmentIds(withoutCode(text)),
  attachments: [],
  backlinks: [],
  backlinksTotal: 0,
  linkedIds: extractNoteLinks(withoutCode(text)),
  outgoing: [],
  versions: { items: [], total: 0 },
  yesterday: null,
  ...data,
});
