import { parser, TaskList } from "@lezer/markdown";

/** The editor's own reader of Markdown, without the marks that say nothing about code or tasks. */
const reader = parser.configure([TaskList, { remove: ["Entity", "Emphasis", "HardBreak", "Link", "Image", "LinkEnd"] }]);
const CODE = new Set(["FencedCode", "CodeBlock", "InlineCode"]);

export type NoteText = {
  /** The text with "\n" as its line ends. */
  text: string;
  /** The same text with spaces in place of its code, so all other characters keep their place. */
  shown: string;
  /** Where the "[ ]" of each task begins. */
  boxes: number[];
};

/**
 * What in the text of a note is code and what is a task, as the editor draws it. Code is a block, also in a quote or a
 * list, or a part of a line. What stands there is an example, no task, link or file: every place that reads those from
 * a text asks here.
 */
export const readNoteText = (md: string | null): NoteText => {
  const text = (md ?? "").replace(/\r\n?/g, "\n");
  const boxes: number[] = [];
  let shown = "";
  let from = 0;
  reader.parse(text).iterate({
    enter: (node) => {
      if (node.name === "TaskMarker") boxes.push(node.from);
      if (!CODE.has(node.name)) return;
      shown += text.slice(from, node.from) + text.slice(node.from, node.to).replace(/[^\n]/g, " ");
      from = node.to;
      return false;
    },
  });
  return { text, shown: shown + text.slice(from), boxes };
};
