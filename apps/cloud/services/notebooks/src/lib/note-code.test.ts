import { expect, test } from "bun:test";
import { bookPage, editorPage, shownIn } from "./drawn.fixture";
import { drawnInEditor, partsOf } from "./drawn-parts";
import { aroundCode, CODE_KINDS } from "./note-code.fixture";
import type { NoteParts } from "./note-insights";

const named = ({ links, files, tasks }: NoteParts) => ({ links, files, tasks: tasks.map(({ done }) => done) });
/** What stands under the title of an open note, and in Book. */
const inEditor = (text: string) => named(partsOf(drawnInEditor(text)));
const inBook = (text: string) => named(bookPage(text).parts);

for (const [kind, code] of Object.entries(CODE_KINDS))
  test(`code, ${kind}: a link, a file and a task count exactly where the editor and Book draw them`, async () => {
    const example = code("Inside", "FileIn");
    for (const count of [inEditor, inBook]) expect(count(example)).toEqual({ links: [], files: [], tasks: [] });
    for (const text of [example, aroundCode(example, true), aroundCode(example, false)].map((text) => `# Plan\n\n${text}`)) {
      expect(inEditor(text)).toEqual(await shownIn(editorPage(text)));
      expect(inBook(text)).toEqual(await shownIn(bookPage(text).html));
      expect(inBook(text)).toEqual(inEditor(text));
    }
    expect(inEditor(aroundCode(example, true)).links).toEqual(kind === "never closed" ? ["Above1"] : ["Above1", "Below1"]);
  });

test("only a box that the text draws is a task", async () => {
  for (const [text, boxes] of [
    ["Words\n    - [ ] below them", 0],
    ["<div>\n- [ ] in HTML\n</div>", 0],
    ["- One\n    - [ ] Two\n        - [x] Three", 2],
    ["- [ ]\tafter a tab", 1],
    ["$$\n- [ ] in a formula\n$$", 0],
    ["<!--\n- [ ] in a comment\n-->", 0],
  ] as const) {
    const page = `# Plan\n\n${text}`;
    expect([text, inEditor(page).tasks.length]).toEqual([text, boxes]);
    expect([text, inEditor(page).tasks]).toEqual([text, (await shownIn(editorPage(page))).tasks]);
    expect([text, inBook(page).tasks]).toEqual([text, (await shownIn(bookPage(page).html)).tasks]);
  }
});

test("the words of a task keep their code, in the editor and in Book", () => {
  const text = "- [ ] Run `bun test`\n- [x] `done`\n- [ ]`none`";
  const tasks = [
    { line: 1, text: "Run bun test", done: false },
    { line: 2, text: "done", done: true },
  ];
  expect(partsOf(drawnInEditor(text)).tasks).toEqual(tasks);
  expect(bookPage(text).parts.tasks.map(({ text, done }) => ({ text, done }))).toEqual(tasks.map(({ text, done }) => ({ text, done })));
});
