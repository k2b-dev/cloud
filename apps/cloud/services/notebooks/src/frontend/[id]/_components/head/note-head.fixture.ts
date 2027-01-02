import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import { drawnInEditor, partsOf } from "../../../../lib/drawn-parts";
import { countWords, extractHeadingLines, hasOwnContents, isTitled, outlineSections } from "../../../../lib/note-insights";
import type { NoteHeadData } from "../../../../service/note-head";

/** What stands under the title of a note with this text, as the server reads it, for a person who may write. */
export const noteHeadOf = (text: string, data: Partial<NoteHeadData> = {}): NoteHeadData => {
  const { links, files, tasks } = partsOf(drawnInEditor(text));
  return {
    noteId: "note01",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    noteAuthors: { createdBy: null, lastEditedBy: null },
    initialActivity: { data: [], nextCursor: null },
    tocItems: outlineSections(text, extractHeadingLines(text), tasks),
    titled: isTitled(text),
    ownContents: hasOwnContents(text),
    tasks,
    tags: noteTags(text),
    properties: [],
    propertyValues: readProperties(text),
    people: {},
    words: countWords(text),
    textBytes: new TextEncoder().encode(text).length,
    fileIds: files,
    attachments: [],
    backlinks: [],
    backlinksTotal: 0,
    linkedIds: links,
    outgoing: [],
    versions: { items: [], total: 0 },
    yesterday: null,
    ...data,
  };
};
