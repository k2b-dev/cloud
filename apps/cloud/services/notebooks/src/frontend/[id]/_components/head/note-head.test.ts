import { expect, test } from "bun:test";
import { CONTENTS_FROM, headHeadings, headState, keepKeys, noteHeadHtml, withNoteHead } from "./note-head";
import { noteHeadOf } from "./note-head.fixture";

const options = { now: "2026-11-20T12:00:00.000Z", timeZone: "Europe/Berlin", locale: "en", notebookId: "book01" };
const ada = { kind: "user" as const, id: "u-ada", displayName: "Ada Renz", avatarHash: null };
const file = {
  id: "File01",
  notebookId: "book01",
  filename: "a.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1,
  kind: "file" as const,
  createdBy: null,
  createdAt: options.now,
};
const link = { noteId: "note07", title: "Meeting", notebookId: "book01", notebookName: "Harbour", updatedAt: options.now };
const html = (text: string, data: Parameters<typeof noteHeadOf>[1] = {}) => noteHeadHtml(headState(noteHeadOf(text, data)), options);

test("a part without a value is missing, and each other one is a button", () => {
  const full = html("# Plan\n- [x] a\n- [ ] b", {
    noteAuthors: { createdBy: ada, lastEditedBy: ada },
    backlinks: [link],
    backlinksTotal: 3,
    outgoing: [link],
    attachments: [file],
  });
  expect([...full.matchAll(/<button type="button" class="nb-part" data-nb-part="(\w+)"/g)].map((match) => match[1])).toEqual([
    "change",
    "links",
    "files",
    "tasks",
  ]);
  for (const words of ["Ada Renz · last changed", "4 links", "1 file<", "1 of 2 done"]) expect(full).toContain(words);
  const bare = html("# Plan\n\nText");
  expect(bare.match(/data-nb-part/g)).toHaveLength(1);
  expect(bare).not.toContain("nb-contents");
});

test("the contents start at three headings, leave out the title, and give way to contents in the text", () => {
  const headings = (count: number) => Array.from({ length: count }, (_, index) => `## Part ${index + 1}`).join("\n");
  expect(html(`# Plan\n${headings(CONTENTS_FROM - 1)}`)).not.toContain("nb-contents");
  const shown = html(`# Plan\n${headings(CONTENTS_FROM)}`);
  expect(shown.match(/data-nb-heading/g)).toHaveLength(CONTENTS_FROM);
  expect(shown).not.toContain('data-nb-heading="plan"');
  expect(html(`# Plan\n:::toc\n:::\n${headings(5)}`)).not.toContain("nb-contents");
  expect(html(`# Plan\n\`\`\`md\n:::toc\n:::\n\`\`\`\n${headings(5)}`)).toContain("nb-contents");
  // one heading more than fits is shown at once; from two on they wait behind a button
  expect(html(headings(13)).match(/<li /g)).toHaveLength(13);
  expect(html(headings(14)).match(/<li /g)).toHaveLength(12);
  expect(html(headings(14))).toContain("2 more headings");
});

test("a heading too deep for the contents counts for the one above it", () => {
  const { tocItems } = noteHeadOf("# Plan\n## One\n### Two\n#### Three\n##### Four\n- [x] a\n- [ ] b\n## Five");
  const yesterday = tocItems.map(({ id, digest }) => ({ id, digest: id === "four" ? "old" : digest }));
  const writers = new Map([["four", [{ id: "u", name: "Ben", color: "#000" }]]]);
  const headings = headHeadings(tocItems, yesterday, writers);
  expect(headings.map(({ text, depth, changed, tasks }) => [text, depth, changed, tasks.total])).toEqual([
    ["One", 0, false, 0],
    ["Two", 1, false, 0],
    ["Three", 2, true, 2],
    ["Five", 0, false, 0],
  ]);
  expect(headings[2]!.writers.map((writer) => writer.name)).toEqual(["Ben"]);
  // without a version of yesterday nothing is marked
  expect(headHeadings(tocItems, null).some((heading) => heading.changed)).toBe(false);
});

test("only the note's title is left out of the contents: its first line, if that is a heading of the highest level", () => {
  const shown = (text: string) => headHeadings(noteHeadOf(text).tocItems, null).map((heading) => heading.text);
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday"];
  const week = days.map((day) => `# ${day}\n`).join("\n");
  expect(shown(`Welcome to all.\n\n${week}`)).toEqual(days);
  expect(shown(`\n${week}`)).toEqual(days);
  expect(shown(week)).toEqual(days.slice(1));
  expect(shown(`Plan\n===\n\n${week}`)).toEqual(days);
  expect(shown(`# \n\n${week}`)).toEqual(days);
  expect(shown(`## Plan\n\n${week}`)).toEqual(["Plan", ...days]);
});

test("each heading keeps its key while the text changes, also with other words and beside one with the same words", () => {
  const read = (text: string) => headHeadings(noteHeadOf(text).tocItems, null);
  const keys = (before: string, after: string) => {
    const from = read(before);
    return keepKeys(from, read(after)).map(({ key }) => from.find((heading) => heading.key === key)?.id ?? "new");
  };
  const text = "# Plan\n## Mon\na\n## Mon\nb\n## Tue\nc";
  expect(keys(text, text)).toEqual(["mon", "mon-1", "tue"]);
  expect(keys(text, "# Plan\n## Mon\nnew\n## Mon\na\n## Mon\nb\n## Tue\nc")).toEqual(["new", "mon", "mon-1", "tue"]);
  expect(keys(text, "# Plan\n## Mon\na\n## Monday\nb\n## Tue\nc")).toEqual(["mon", "mon-1", "tue"]);
  expect(keys(text, "# Plan\n## Mon\nb\n## Tue\nc and more")).toEqual(["mon-1", "tue"]);
  expect(keys(text, `${text}\n## Wed\n## Thu`)).toEqual(["mon", "mon-1", "tue", "new", "new"]);
  const all = keepKeys(read(text), read(`## Sun\n${text}\n## Wed`));
  expect(new Set(all.map(({ key }) => key)).size).toBe(all.length);
});

test("a failed comparison says so in the contents", () => {
  const text = "# Plan\n## A\n## B\n## C";
  expect(html(text)).not.toContain("data-nb-compare");
  expect(html(text, { yesterday: "failed" })).toContain("data-nb-compare");
});

test("names and headings are written as text, never as markup", () => {
  const evil = '<img src=x onerror="alert(1)">';
  const page = html(`# Plan\n## ${evil}\n## B\n## C`, {
    noteAuthors: { createdBy: null, lastEditedBy: { ...ada, displayName: evil, avatarHash: '"><script>' } },
  });
  expect(page).not.toContain("<img src=x");
  expect(page).not.toContain("<script>");
  expect(page).toContain("&lt;img src=x");
});

test("Book gets it below its title, after the symbol and the cover, and above a text without a title", () => {
  const look = '<div class="nb-look"><div class="nb-cover"></div><div>x</div></div>';
  expect(withNoteHead(`${look}<h1 id="a">Plan</h1><p>Text</p>`, "[head]", true)).toBe(`${look}<h1 id="a">Plan</h1>[head]<p>Text</p>`);
  // the first line decides: a heading that comes after a blank one is no title
  expect(withNoteHead(`<h1 id="a">Plan</h1><p>Text</p>`, "[head]", false)).toBe(`[head]<h1 id="a">Plan</h1><p>Text</p>`);
  expect(withNoteHead(`${look}<p>Text</p><h1>Later</h1>`, "[head]", false)).toBe(`${look}[head]<p>Text</p><h1>Later</h1>`);
  expect(withNoteHead("<p>Text</p>", null, false)).toBe("<p>Text</p>");
  // an empty page has none
  expect(withNoteHead(look, "[head]", false)).toBe(look);
  expect(withNoteHead("", "[head]", false)).toBe("");
});

const properties = [
  { key: "status", name: "Status <b>", kind: "text" as const },
  { key: "price", name: "Price", kind: "euro" as const },
  { key: "done", name: "Done", kind: "checkbox" as const },
];
const block = "@_properties\n:::data\nprice: soon\ndone: true\nstatus: <i>open\nold: 1\n:::\n";

test("the properties with a value stand as rows, with what a writer can change as buttons", () => {
  const state = headState(noteHeadOf(`${block}# Plan\n`, { properties }));
  const read = noteHeadHtml(state, options);
  const write = noteHeadHtml(state, { ...options, addsTags: true });
  for (const shown of [read, write]) {
    expect([...shown.matchAll(/data-nb-key="p:(\w+)"/g)].map((match) => match[1])).toEqual(["status", "price", "done"]);
    expect(shown).not.toMatch(/<b>|<i>|old/);
    expect(shown.match(/data-unfit/g)).toHaveLength(1);
  }
  expect(read).not.toMatch(/data-nb-value|data-nb-property|data-nb-add-property/);
  expect(write.match(/data-nb-value=/g)).toHaveLength(3);
  expect(write).toContain('role="checkbox" aria-checked="true"');
  expect(write).toContain("data-nb-add-property");
});

test("a note without a value has no row, and one that a person added stands empty until it has one", () => {
  const state = headState(noteHeadOf("# Plan\n", { properties }));
  expect(noteHeadHtml(state, { ...options, addsTags: true })).not.toContain("nb-prop");
  const added = noteHeadHtml({ ...state, added: new Set(["price"]) }, { ...options, addsTags: true });
  expect([...added.matchAll(/data-nb-key="p:(\w+)"/g)].map((match) => match[1])).toEqual(["price"]);
  expect(added).toContain("nb-prop-empty");
});
