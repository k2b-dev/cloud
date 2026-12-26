import { expect, test } from "bun:test";
import { earlyViewOf } from "../frontend/[id]/_components/editor/early-view.fixture";
import { earlyViewHtml } from "../frontend/[id]/_components/editor/note-preview";
import { extractAttachmentIds } from "../frontend/lib/editor/attachment-url";
import { renderNotebookBook } from "./book-renderer";
import { readNoteText } from "./note-code";
import { aroundCode, CODE_KINDS } from "./note-code.fixture";
import { extractNoteLinks } from "./note-links";
import { extractTasks } from "./note-tasks";

type Named = { notes: string[]; files: string[]; tasks: boolean[] };

/** What stands under the title, from the text alone. */
const read = (text: string): Named => {
  const { shown } = readNoteText(text);
  return { notes: extractNoteLinks(shown), files: extractAttachmentIds(shown), tasks: extractTasks(text).map((task) => task.done) };
};

/** The links, files and boxes that a drawn text shows. */
const drawnIn = async (html: string, note: string, file: string): Promise<Named> => {
  const named: Named = { notes: [], files: [], tasks: [] };
  const id = (address: string | null) => /\/(?:notes|attachments)\/(\w{6})/.exec(address ?? "")?.[1] ?? address ?? "";
  await new HTMLRewriter()
    .on(`[${note}][data-reference="note"]`, { element: (element) => void named.notes.push(id(element.getAttribute(note))) })
    .on(`[${file}][data-reference="file"]`, { element: (element) => void named.files.push(id(element.getAttribute(file))) })
    .on('input[type="checkbox"]', { element: (element) => void named.tasks.push(element.hasAttribute("checked")) })
    .transform(new Response(html))
    .text();
  return named;
};
const inEditor = (text: string) => drawnIn(earlyViewHtml(earlyViewOf(text), undefined), "data-note-href", "data-attachment");
const inBook = (text: string) => drawnIn(renderNotebookBook({ markdown: text, notebookId: "ABC123", locale: "en" }).html, "href", "href");

for (const [kind, code] of Object.entries(CODE_KINDS))
  test(`code, ${kind}: a link, a file and a task count exactly where the editor and Book draw them`, async () => {
    const example = code("Inside", "FileIn");
    expect(read(example)).toEqual({ notes: [], files: [], tasks: [] });
    for (const text of [example, aroundCode(example, true), aroundCode(example, false)]) {
      const named = read(`# Plan\n\n${text}`);
      expect(named).toEqual(await inEditor(`# Plan\n\n${text}`));
      expect(named).toEqual(await inBook(`# Plan\n\n${text}`));
    }
    expect(read(aroundCode(example, true)).notes).toEqual(kind === "never closed" ? ["Above1"] : ["Above1", "Below1"]);
  });

test("what is no code stays, and every character keeps its place", () => {
  const text = "a\r\n```md\n[x](attach://File01)\n```\n> ~~~\n> note://note01\n\n[`y`](attach://File02) \\`z\\`";
  expect(readNoteText(text).shown).toBe(
    ["a", "     ", " ".repeat(20), "   ", ">    ", " ".repeat(15), "", "[   ](attach://File02) \\`z\\`"].join("\n"),
  );
  expect(readNoteText(null)).toEqual({ text: "", shown: "", boxes: [] });
});

test("only a box that the text draws is a task", async () => {
  for (const text of [
    "Words\n    - [ ] below them",
    "<div>\n- [ ] in HTML\n</div>",
    "- [ ]\n- [ ] ",
    "> - [ ] quoted",
    "- One\n    - [ ] Two\n        - [x] Three",
  ])
    expect([text, read(text).tasks]).toEqual([text, (await inEditor(`# Plan\n\n${text}`)).tasks]);
});

test("the words of a task keep their code", () => {
  expect(extractTasks("- [ ] Run `bun test`\n- [x] `done`\n- [ ]`none`")).toEqual([
    { line: 1, text: "Run bun test", done: false },
    { line: 2, text: "done", done: true },
  ]);
});
