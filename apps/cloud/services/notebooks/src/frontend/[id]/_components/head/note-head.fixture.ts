import { readNoteText } from "../../../../lib/note-code";
import { countWords, hasOwnContents } from "../../../../lib/note-insights";
import { extractNoteLinks } from "../../../../lib/note-links";
import { extractOutline, extractTasks } from "../../../../lib/note-tasks";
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
  fileIds: extractAttachmentIds(readNoteText(text).shown),
  attachments: [],
  backlinks: [],
  backlinksTotal: 0,
  linkedIds: extractNoteLinks(readNoteText(text).shown),
  outgoing: [],
  versions: { items: [], total: 0 },
  yesterday: null,
  ...data,
});
