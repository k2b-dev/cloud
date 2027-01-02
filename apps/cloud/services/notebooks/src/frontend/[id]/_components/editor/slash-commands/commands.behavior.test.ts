import { describe, expect, test } from "bun:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SlashAction, SlashEntry } from "@k2b/editor";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../../packages/ui/test/dom";
import type { NoteQueryResult } from "../../../../../service/note-query";

const loading = createDomTestHarness();
const { slashCompletionSource } = await import("@k2b/editor");
const { renderNotebookBook } = await import("../../../../../lib/book-renderer");
const { insertEntries } = await import(".");
const { slashCommands } = await import("./commands");
loading.cleanup();

const entriesIn = (locale: string) => insertEntries({ notebookId: "Book01", notebookName: "Plans", locale, openTablePicker: () => {} });
/** Every entry, those of the second step too, and what opens that step as an entry like the others. */
const all = (entries: readonly SlashEntry[]): SlashAction[] =>
  entries.flatMap((entry) => {
    if (!("items" in entry)) return [entry];
    const { items, backLabel: _, ...step } = entry;
    return [{ ...step, run: () => {} }, ...items];
  });
const find = (entries: SlashAction[], typed: string) => {
  const doc = `/${typed}`;
  const state = EditorState.create({ doc, selection: { anchor: doc.length } });
  return slashCompletionSource(entries)(new CompletionContext(state, doc.length, false))?.options.map((option) => option.label) ?? [];
};

/** What found each entry before the menu had groups and sentences: its words in any language, and its two labels. */
const before: Record<string, { words: string; labels: [en: string, de: string] }> = {
  map: { words: "map karte", labels: ["Map", "Karte"] },
  h1: { words: "h1 heading1 title", labels: ["Heading 1", "Überschrift 1"] },
  h2: { words: "h2 heading2 subtitle", labels: ["Heading 2", "Überschrift 2"] },
  h3: { words: "h3 heading3", labels: ["Heading 3", "Überschrift 3"] },
  h4: { words: "h4 heading4", labels: ["Heading 4", "Überschrift 4"] },
  h5: { words: "h5 heading5", labels: ["Heading 5", "Überschrift 5"] },
  h6: { words: "h6 heading6", labels: ["Heading 6", "Überschrift 6"] },
  quote: { words: "quote blockquote citation", labels: ["Quote", "Zitat"] },
  divider: { words: "divider hr separator rule", labels: ["Divider", "Trennlinie"] },
  list: { words: "list bullet ul unordered", labels: ["Bullet list", "Aufzählung"] },
  numbered: { words: "numbered ol ordered enumerate", labels: ["Numbered list", "Nummerierte Liste"] },
  todo: { words: "todo checkbox task tasks", labels: ["Checklist", "Aufgabenliste"] },
  code: { words: "code codeblock pre snippet", labels: ["Code block", "Codeblock"] },
  mermaid: { words: "mermaid diagram graph flowchart", labels: ["Mermaid diagram", "Mermaid-Diagramm"] },
  math: { words: "math katex tex latex formula equation", labels: ["Math block", "Mathematikblock"] },
  js: { words: "js javascript node", labels: ["JavaScript block", "JavaScript-Block"] },
  py: { words: "py python", labels: ["Python block", "Python-Block"] },
  sql: { words: "sql query", labels: ["SQL block", "SQL-Block"] },
  json: { words: "json", labels: ["JSON block", "JSON-Block"] },
  bash: { words: "bash sh shell", labels: ["Shell block", "Shell-Block"] },
  template: { words: "template vorlage templates", labels: ["Template", "Vorlage"] },
  table: { words: "table tabelle", labels: ["Table", "Tabelle"] },
  data: { words: "data dataset properties kv attrs", labels: ["Data block", "Datenblock"] },
  link: { words: "link url href hyperlink", labels: ["Link", "Link"] },
  note: { words: "note wikilink crosslink wiki ref link2note", labels: ["Link to note", "Notiz verlinken"] },
  file: { words: "file image photo picture img pic attach attachment media ref-file", labels: ["Reference file", "Datei referenzieren"] },
  upload: { words: "upload new-file new-attachment", labels: ["Upload file", "Datei hochladen"] },
  tag: { words: "tag tags label category hashtag", labels: ["Tag", "Tag"] },
  callout: { words: "callout notice box", labels: ["Callout", "Hinweis"] },
  info: { words: "info tip hint", labels: ["Info", "Information"] },
  success: { words: "success ok done", labels: ["Success", "Erfolg"] },
  warning: { words: "warning warn caution alert", labels: ["Warning", "Warnung"] },
  danger: { words: "danger error critical fail", labels: ["Danger", "Gefahr"] },
  now: { words: "now timestamp datetime", labels: ["Date + time", "Datum und Uhrzeit"] },
  date: { words: "date today", labels: ["Today's date", "Heutiges Datum"] },
  time: { words: "time", labels: ["Current time", "Aktuelle Uhrzeit"] },
  tomorrow: { words: "tomorrow nextday", labels: ["Tomorrow's date", "Morgiges Datum"] },
  yesterday: { words: "yesterday prevday", labels: ["Yesterday's date", "Gestriges Datum"] },
  uuid: { words: "uuid guid", labels: ["UUID", "UUID"] },
  id: { words: "id shortid readableid", labels: ["Readable ID", "Lesbare ID"] },
  lorem: { words: "lorem placeholder ipsum filler", labels: ["Lorem ipsum", "Lorem ipsum"] },
  switch: { words: "switch goto jump open nav", labels: ["Switch to note", "Notiz wechseln"] },
};
/** The languages that had entries of their own. */
const renamed: Record<string, string> = { js: "/javascript", py: "/python" };

describe("the words that find an entry", () => {
  for (const locale of ["en", "de"]) {
    const entries = all(entriesIn(locale));
    test.each(Object.entries(before))(`%s is found by every word of before (${locale})`, (name, { words, labels }) => {
      const label = renamed[name] ?? `/${name}`;
      for (const word of words.split(" ")) {
        // "-" closes the menu, so nobody ever got further than the part before it.
        if (word.includes("-")) continue;
        expect({ word, first: find(entries, word)[0] }).toEqual({ word, first: label });
      }
      const shown = labels[locale === "de" ? 1 : 0];
      for (const shownWord of [...shown.split(/[ -]+/), shown]) {
        const word = shownWord.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
        if (word) expect({ word, found: find(entries, word).includes(label) }).toEqual({ word, found: true });
      }
    });

    test(`the new entries are found by what people call them (${locale})`, () => {
      for (const [word, label] of [
        ["contents", "/contents"],
        ["inhaltsverzeichnis", "/contents"],
        ["toc", "/contents"],
        ["notes", "/subnotes"],
        ["unternotizen", "/subnotes"],
        ["chart", "/chart"],
        ["diagramm", "/chart"],
        ["rust", "/rust"],
        ["shell", "/bash"],
      ] as const)
        expect({ word, first: find(entries, word)[0] }).toEqual({ word, first: label });
    });
  }

  test("the headings come first for a single letter", () => {
    expect(find(all(entriesIn("en")), "h")[0]).toMatch(/^\/h/);
  });
});

test("every entry has a sign, a name and one sentence without Markdown, and groups stand together", () => {
  for (const locale of ["en", "de"]) {
    const entries = entriesIn(locale);
    for (const entry of all(entries)) {
      expect(entry.icon).toMatch(/^ti-[a-z0-9-]+$/);
      expect(entry.label).not.toBe("");
      expect(entry.description).toMatch(/^[A-ZÄÖÜ]/);
      expect(entry.description).not.toMatch(/[`#*_[\]:<>|]|---|markdown|yyyy/i);
    }
    const names = all(entries).map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    const groups = entries.map((entry) => entry.group);
    expect(groups.filter((group, index) => group !== groups[index - 1])).toEqual([...new Set(groups)]);
  }
});

test("only entries that stay in their line are offered in a cell of a table", () => {
  const entries = insertEntries({ notebookId: "Book01", notebookName: "Plans", openTablePicker: () => {}, inCell: () => true });
  const state = EditorState.create();
  const offered = entries.filter((entry) => entry.isEnabled?.(state) !== false).map((entry) => entry.name);
  expect(offered).toEqual(slashCommands.filter((command) => "inline" in command && command.inline).map((command) => command.name));
  expect(offered).toContain("date");
  expect(offered).not.toContain("table");
});

describe("the new blocks work at once", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  /** Runs an entry on the empty line below a heading, as the menu and the plus do. */
  const insert = (name: string, locale: string) => {
    const dom = createDomTestHarness();
    const doc = "# Plan\n\n## Next steps\n";
    const view = new EditorView({
      parent: dom.root,
      state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [history()] }),
    });
    const entry = entriesIn(locale).find((one) => one.name === name);
    if (!entry || "items" in entry) throw new Error(`Missing ${name}`);
    void entry.run(view);
    const { state } = view;
    const text = state.doc.toString();
    // The person goes on below the block, on an empty line.
    expect(state.selection.main).toMatchObject({ empty: true, head: state.doc.length });
    expect(state.doc.lineAt(state.selection.main.head).text).toBe("");
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy();
    dom.cleanup();
    return text;
  };
  const draw = (markdown: string, locale: string, queryResults?: ReadonlyMap<number, NoteQueryResult>) =>
    renderNotebookBook({ markdown, notebookId: "Book01", locale, queryResults }).html;

  test("the contents list the headings of this note", () => {
    const html = draw(insert("contents", "en"), "en");
    expect(html).toContain('<nav class="notebook-book-toc"');
    expect(html.slice(html.indexOf("<nav"))).toContain("Next steps");
  });

  test("the chart shows numbers that its title calls an example", () => {
    for (const [locale, title] of [
      ["en", "Example: replace these numbers"],
      ["de", "Beispiel: Zahlen ersetzen"],
    ] as const) {
      const html = draw(insert("chart", locale), locale);
      expect(html).toContain("<svg");
      expect(html).toContain(title);
      expect(html).not.toContain("notebook-book-diagnostic");
    }
  });

  test("the list asks for the notes directly below this one and says in words when there are none", () => {
    const text = insert("subnotes", "en");
    const line = text.slice(0, text.indexOf(":::query")).split("\n").length;
    const none: NoteQueryResult = { items: [], total: 0, limit: 25, truncated: false, columns: [], diagnostics: [] };
    expect(draw(text, "en", new Map([[line, none]]))).toContain("There are no notes below this one yet.");
    expect(draw(text, "de", new Map([[line, none]]))).toContain("Unter dieser Notiz gibt es noch keine weiteren Notizen.");
  });
});
