/** Links to notes in a text, as `note://<shortId>`. Public IDs have six readable characters. */
const NOTE_LINK_REGEX = /note:\/\/([0-9a-zA-Z]{6})/g;

/** The short IDs of all notes a Markdown text names, each once and in its order. */
export const extractNoteLinks = (contentMd: string | null): string[] => [
  ...new Set(Array.from((contentMd ?? "").matchAll(NOTE_LINK_REGEX), (match) => match[1]!)),
];
