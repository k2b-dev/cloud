import { countWords, extractOutline, hasOwnContents, isTitled } from "../../../../lib/note-insights";
import type { NoteHeadData } from "../../../../service/note-head";

/** What stands under the title of a note with this text, as the server reads it, for a person who may write. */
export const noteHeadOf = (text: string, data: Partial<NoteHeadData> = {}): NoteHeadData => ({
  noteId: "note01",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  noteAuthors: { createdBy: null, lastEditedBy: null },
  initialActivity: { data: [], nextCursor: null },
  tocItems: extractOutline(text),
  titled: isTitled(text),
  ownContents: hasOwnContents(text),
  words: countWords(text),
  versions: { items: [], total: 0 },
  yesterday: null,
  ...data,
});
