/** What Markdown reads beyond CommonMark, with the tables of the pages that show it. Every editor and search takes it from here. */
import { Autolink, type BlockContext, type MarkdownConfig, Strikethrough, Table, TaskList } from "@lezer/markdown";

/** The first line of a box in its `:::` form, with its type, and the last one. */
const BOX_LINES = /^ {0,3}:::((note|info|success|warning|danger)([ \t].*)?|[ \t]*)$/gim;
/** What the parser has read outside of lists and quotes. Its types leave this out. */
type Blocks = { children: { length: number; type: { name: string } }[]; positions: number[] };
/** For each text, how many of these blocks were searched for boxes, and the column of the box that is open below them, 0 for none. */
const boxes = new WeakMap<object, { read: number; open: number }>();

/** Whether `line` ends a box. The parser does not know boxes, so the first line of one stands in a paragraph above. */
const endsBox = (context: BlockContext, line: string): boolean => {
  const { children, positions }: Blocks = Reflect.get(context, "stack")[0];
  const box = boxes.get(context) ?? { read: 0, open: 0 };
  boxes.set(context, box);
  for (; box.read < children.length; box.read++) {
    const block = children[box.read]!;
    // Paragraphs and headings with an underline. They start behind their indentation.
    if (/^[PS]/.test(block.type.name)) {
      const from = positions[box.read]!;
      const text: string = Reflect.get(context, "input").read(Math.max(0, from - 3), from + block.length);
      const last = text.match(BOX_LINES)?.at(-1);
      if (last) box.open = /\w/.test(last) ? last.indexOf(":") + 1 : 0;
    }
  }
  return /^ {0,3}:::[ \t]*$/.test(line) && line.indexOf(":") < box.open;
};

/**
 * Tables. A line right under a list item or a quote that is not part of it by its own signs goes on with the text there, so
 * it begins no table; a blank line or an indented line does. The last line of a box ends the lists and quotes in the box.
 */
export const gfmTables: MarkdownConfig = {
  ...Table,
  parseBlock: Table.parseBlock?.map((block) => ({
    ...block,
    endLeaf: (context, line, leaf) => {
      // How many of the open items and quotes the line itself goes on with. The parser counts it, its types leave it out.
      const own: number = Reflect.get(line, "depth");
      return own < context.depth ? endsBox(context, line.text) : !!block.endLeaf?.(context, line, leaf);
    },
  })),
};

export const gfm = [gfmTables, TaskList, Strikethrough, Autolink];
