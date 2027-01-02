import { describe, expect, test } from "bun:test";
import { applyTextChanges } from "@k2b/editor/markdown/lib/property-block";
import { renderNotebookBook } from "./book-renderer";
import { changeColumns, type DrawnDatabase, databaseBlocks, NEW_DATABASE } from "./database-block";
import { applyNoteEdits, NOTE_EDIT_CHANGED, type NoteEditOperation } from "./note-edit";

const text = (...lines: string[]) => lines.join("\n");

describe("the block in the text", () => {
  test("names its columns by key, in their order, each once", () => {
    const [block] = databaseBlocks(text("# Orders", "", ":::database", "columns: due, status , due, 9x, a b", ":::", "", "end"));
    expect(block).toMatchObject({ line: 3, closed: true, columns: ["due", "status"] });
    expect(databaseBlocks(NEW_DATABASE)).toMatchObject([{ line: 1, columns: [] }]);
    expect(databaseBlocks("```\n:::database\n:::\n```")).toEqual([]);
  });

  test("new columns keep every line that is not known here", () => {
    const source = text(":::database", "view: board by status", "columns: status", "where: status = open", ":::");
    expect(applyTextChanges(source, [changeColumns(source, ["status", "due"])])).toBe(
      text(":::database", "view: board by status", "columns: status, due", "where: status = open", ":::"),
    );
    expect(applyTextChanges(source, [changeColumns(source, [])])).toContain("\ncolumns:\nwhere:");
    const without = text(":::database", "view: board", ":::");
    expect(applyTextChanges(without, [changeColumns(without, ["due"])])).toBe(text(":::database", "columns: due", "view: board", ":::"));
  });
});

describe("the two changes of a cell", () => {
  const edit = (content: string, operation: NoteEditOperation) => applyNoteEdits(content, [operation]).content;

  test("a title replaces the words of the first heading and nothing else", () => {
    expect(edit("# Boat\n\n## Sail\n", { kind: "set-title", title: "Ship" })).toBe("# Ship\n\n## Sail\n");
    expect(edit("@_properties\n:::data\nstatus: open\n:::\n# Boat\n", { kind: "set-title", title: "Ship" })).toBe(
      "@_properties\n:::data\nstatus: open\n:::\n# Ship\n",
    );
    expect(() => edit("# Boat\n", { kind: "set-title", title: "Ship", ifTitle: "Barge" })).toThrow(NOTE_EDIT_CHANGED);
  });

  test("a value is compared as it is read, not as it was typed", () => {
    const content = "@_properties\n:::data\nprice: 2.50\n:::\n# Boat\n";
    expect(edit(content, { kind: "write-property", property: "price", written: "3", ifWritten: "2.5" })).toContain("price: 3\n");
    expect(() => edit(content, { kind: "write-property", property: "price", written: "3", ifWritten: "2" })).toThrow(NOTE_EDIT_CHANGED);
  });
});

describe("Book, the PDF and a version", () => {
  const page: DrawnDatabase = {
    title: "Orders",
    properties: [
      { key: "status", name: "Status", kind: "text" },
      { key: "price", name: "Price <b>", kind: "euro" },
      { key: "done", name: "Done", kind: "checkbox" },
    ],
    rows: [
      { id: "note02", title: "Boat <img>", icon: "emoji:⛵", locked: false, values: [{ key: "price", value: 12.5 }] },
      { id: "note03", title: "", icon: null, locked: true, values: [{ key: "status", value: "<script>open" }] },
    ],
    total: 120,
    offset: 50,
    limit: 50,
  };
  const markdown = text("# Orders", "", ":::database", "columns: price, gone, status", ":::", "", ":::database", ":::");
  const draw = (input: Partial<Parameters<typeof renderNotebookBook>[0]> = {}) =>
    renderNotebookBook({ markdown, notebookId: "book01", noteId: "note01", locale: "en", databases: new Map([[3, page]]), ...input });

  test("Book shows a page of the table with its columns, and pages through the rest", () => {
    const { html, blocks } = draw();
    expect(html).toContain("Database: every row is a note below “Orders”");
    expect([...html.matchAll(/<th scope="col">(.*?)<\/th>/g)].map(([, name]) => name)).toEqual(["Title", "Price &lt;b&gt;", "Status"]);
    expect(html).toContain("/app/notebooks/book01/notes/note02?mode=book");
    expect(html).toContain("€12.50");
    expect(html).toContain("&lt;script&gt;open");
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain("Untitled");
    expect(html).toMatch(/data-query-page="3"/);
    expect(blocks.map(({ line }) => line)).toEqual([3, 7]);
    // A note shows one database.
    expect(blocks[1]!.html).toContain("A note shows one database.");
  });

  test("a PDF says how many rows it leaves out", () => {
    const { html, omissions } = draw({ print: true, databases: new Map([[3, { ...page, offset: 0, limit: 2 }]]) });
    expect(html).toContain("The first 2 of 120 notes are shown.");
    expect(html).not.toContain("data-query-page");
    expect(omissions.map(({ code, kind }) => [code, kind])).toEqual([["invalid_block", "database"]]);
  });

  test("the open note gets the table that people write in, and a reader the same without its buttons", () => {
    const [write] = draw({ linkMode: "write" }).blocks;
    expect(write!.html).toContain('data-note="note02"');
    expect(write!.html).toMatch(/data-nb-db-new/);
    expect(write!.html).toContain("Boat &lt;img&gt;");
    const [read] = draw({ linkMode: "readonly" }).blocks;
    expect(read!.html).toContain("mode=readonly");
    expect(read!.html).not.toMatch(/data-nb-db-new|nb-db-plus|nb-db-dots/);
  });

  test("a version shows the block as it was written, and missing rows say so", () => {
    expect(draw({ querySource: true, databases: undefined }).html).toContain("columns: price, gone, status");
    const { html, omissions } = draw({ databases: undefined, print: true });
    expect(html).toContain("The notes of this database are not available.");
    expect(omissions.map(({ kind }) => kind)).toEqual(["database", "database"]);
  });
});
