import { describe, expect, spyOn, test } from "bun:test";
import type { AttachmentContent } from "./attachments";
import * as attachmentStore from "./attachments";
import { buildNotebookExportFiles, createZip, exportFilename, exportNotebookZip } from "./export";
import * as propertyStore from "./note-property-definitions";
import type { Notebook } from "./notebooks";
import * as notebookStore from "./notebooks";
import type { Note } from "./notes";
import * as noteStore from "./notes";

const notebook: Notebook = {
  id: "11111111-1111-4111-8111-111111111111",
  shortId: "nb1234",
  name: "Tech Docs",
  description: "Technical documentation",
  icon: "ti-book",
  homepageNoteId: null,
  homepageNoteShortId: null,
  defaultPresentationMode: "book",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "New Document",
  createdBy: "22222222-2222-4222-8222-222222222222",
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-02T00:00:00.000Z",
};

const notes: Note[] = [
  {
    id: "33333333-3333-4333-8333-333333333333",
    shortId: "noteA1",
    notebookId: notebook.id,
    parentId: null,
    title: "API Overview",
    position: 0,
    hasChildren: false,
    historyIncomplete: false,
    yjsSnapshotAt: null,
    contentMd: "# API Overview\n\nSee [Details](note://noteB2).\n\n![Diagram](attach://attA01)\n",
    createdBy: null,
    createdAt: "2026-05-03T00:00:00.000Z",
    updatedAt: "2026-05-04T00:00:00.000Z",
    lockedAt: null,
  },
  {
    id: "44444444-4444-4444-8444-444444444444",
    shortId: "noteB2",
    notebookId: notebook.id,
    parentId: "33333333-3333-4333-8333-333333333333",
    title: "Details",
    position: 1,
    hasChildren: false,
    historyIncomplete: false,
    yjsSnapshotAt: null,
    contentMd: "# Details\n",
    createdBy: null,
    createdAt: "2026-05-03T00:00:00.000Z",
    updatedAt: "2026-05-04T00:00:00.000Z",
    lockedAt: null,
  },
];

const attachment: AttachmentContent = {
  id: "55555555-5555-4555-8555-555555555555",
  shortId: "attA01",
  notebookId: notebook.id,
  filename: "Architecture Diagram.png",
  mimeType: "image/png",
  sizeBytes: 3,
  kind: "image",
  createdBy: null,
  createdAt: "2026-05-05T00:00:00.000Z",
  content: new Uint8Array([1, 2, 3]),
};

describe("notebook export", () => {
  test("preserves legacy script source without exporting an execution setting", () => {
    const contentMd = "# Legacy\n\n```script\nkit.ui.text('hello');\n```\n";
    const files = buildNotebookExportFiles({ notebook, notes: [{ ...notes[0]!, contentMd }], attachments: [] });
    expect(files.some((file) => typeof file.content === "string" && file.content.includes(contentMd))).toBe(true);
    expect(String(files.find((file) => file.path === "notebook.json")?.content)).not.toContain("scriptsEnabled");
  });

  test("names the properties once and keeps their values at the top of each note, above a warning", () => {
    const block = "@_properties\n:::data\nstatus: open\n:::\n";
    const properties = [{ key: "status", name: "State", kind: "text" as const }];
    const files = buildNotebookExportFiles({
      notebook,
      notes: [{ ...notes[0]!, contentMd: `${block}# Market\n`, historyIncomplete: true }],
      attachments: [],
      properties,
    });
    const content = (path: string) => String(files.find((file) => file.path === path)?.content);
    expect(JSON.parse(content("notebook.json"))).toMatchObject({ properties });
    expect(content("notes/noteA1--api-overview.md")).toContain(`---\n${block}> **Some note changes`);
  });

  test("builds a readable portable file set", () => {
    const files = buildNotebookExportFiles({
      notebook,
      notes,
      attachments: [attachment],
      exportedAt: new Date("2026-05-28T00:00:00.000Z"),
    });

    expect(files.map((file) => file.path)).toEqual([
      "attachments.json",
      "attachments/attA01--Architecture-Diagram.png",
      "notebook.json",
      "notes/noteA1--api-overview.md",
      "notes/noteB2--details.md",
      "README.md",
      "tree.json",
    ]);

    const overview = files.find((file) => file.path === "notes/noteA1--api-overview.md")?.content;
    expect(overview).toContain('id: "noteA1"');
    expect(overview).not.toContain("shortId:");
    expect(overview).not.toContain(notes[0]!.id);
    expect(overview).toContain("[Details](./noteB2--details.md)");
    expect(overview).toContain("![Diagram](../attachments/attA01--Architecture-Diagram.png)");

    const details = files.find((file) => file.path === "notes/noteB2--details.md")?.content;
    expect(details).toContain('parentId: "noteA1"');

    const notebookJson = String(files.find((file) => file.path === "notebook.json")?.content);
    expect(JSON.parse(notebookJson)).toMatchObject({
      version: 2,
      notebook: { id: "nb1234", homepageNoteId: null, name: "Tech Docs", defaultPresentationMode: "book" },
    });
    expect(notebookJson).not.toContain(notebook.id);
    expect(notebookJson).not.toContain('"shortId"');

    const treeJson = String(files.find((file) => file.path === "tree.json")?.content);
    expect(treeJson).toContain('"id": "noteA1"');
    expect(treeJson).toContain('"id": "noteB2"');
    expect(treeJson).not.toContain(notes[0]!.id);
    expect(treeJson).not.toContain('"shortId"');

    const attachmentsJson = String(files.find((file) => file.path === "attachments.json")?.content);
    expect(JSON.parse(attachmentsJson)[0]).toMatchObject({ id: "attA01", notebookId: "nb1234" });
    expect(attachmentsJson).not.toContain(attachment.id);
    expect(attachmentsJson).not.toContain('"shortId"');
  });

  test("creates a ZIP archive with local and central directory records", () => {
    const zip = createZip(
      [
        { path: "README.md", content: "hello\n" },
        { path: "notes/example.md", content: "# Example\n" },
      ],
      new Date("2026-05-28T00:00:00.000Z"),
    );

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(zip.byteLength - 22 + 10, true)).toBe(2);
  });

  test("uses a safe date-stamped archive filename", () => {
    expect(exportFilename(notebook, new Date("2026-05-28T12:00:00.000Z"))).toBe("tech-docs-2026-05-28.zip");
  });
});

test("preserves an incomplete-history warning with exported note content", () => {
  const files = buildNotebookExportFiles({
    notebook,
    notes: notes.map((note) => ({ ...note, historyIncomplete: note.shortId === "noteA1" })),
    attachments: [],
  });
  const incomplete = files.find((file) => file.path.startsWith("notes/noteA1--"))!.content;
  const complete = files.find((file) => file.path.startsWith("notes/noteB2--"))!.content;
  expect(incomplete).toContain("historyIncomplete: true");
  expect(incomplete).toContain("Some note changes could not be recovered");
  expect(incomplete).toContain("# API Overview");
  expect(complete).not.toContain("historyIncomplete");
  expect(complete).not.toContain("could not be recovered");
});

test("export trees follow hand order, numeric titles, and public IDs", () => {
  const base = notes[0]!;
  const siblings = [
    { ...base, id: "internal-a", shortId: "noteZ1", title: "Chapter 10" },
    { ...base, id: "internal-z", shortId: "noteA1", title: "Chapter 2" },
    { ...base, id: "internal-b", shortId: "noteB1", title: "Chapter 2" },
  ];
  const tree = (items: Note[]) => {
    const files = buildNotebookExportFiles({ notebook, notes: items, attachments: [] });
    return JSON.parse(String(files.find((file) => file.path === "tree.json")!.content)) as { id: string }[];
  };
  expect(tree(siblings).map((note) => note.id)).toEqual(["noteA1", "noteB1", "noteZ1"]);
  expect(tree(siblings.map((note, index) => ({ ...note, position: index + 1 }))).map((note) => note.id)).toEqual([
    "noteZ1",
    "noteA1",
    "noteB1",
  ]);
});

test("exports multiple keyset batches with bounded blob reads and identical portable files", async () => {
  const exportedAt = new Date("2026-05-28T00:00:00.000Z");
  const pages = Array.from({ length: 205 }, (_, index) => ({
    ...notes[index % 2]!,
    id: String(index).padStart(6, "0"),
    shortId: `n${String(index).padStart(5, "0")}`,
    parentId: index === 0 ? null : "000000",
  }));
  pages[0]!.contentMd = "# First\n[Last](note://n00204) ![Blob](attach://a00012)\n";
  const blobs = Array.from({ length: 13 }, (_, index) => ({
    ...attachment,
    id: `blob-${index}`,
    shortId: `a${String(index).padStart(5, "0")}`,
  }));
  const expectedAttachments = blobs.filter((_, index) => index !== 5);
  const lookup = spyOn(notebookStore, "get").mockResolvedValue(notebook);
  const list = spyOn(noteStore, "list").mockImplementation(async () => {
    throw new Error("unbounded content read");
  });
  const batches = spyOn(noteStore, "readBatch").mockImplementation(async (params) => {
    const start = params.after === undefined ? 0 : Number(params.after) + 1;
    return pages.slice(start, start + 100).map((note) => ({ ...note, contentMd: params.includeContent === false ? null : note.contentMd }));
  });
  const metadata = spyOn(attachmentStore, "list").mockResolvedValue(blobs);
  const properties = spyOn(propertyStore, "listUnchecked").mockResolvedValue([]);
  let active = 0;
  let peak = 0;
  const contents = spyOn(attachmentStore, "getContent").mockImplementation(async ({ id }) => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active -= 1;
    return id === "blob-5" ? null : blobs.find((blob) => blob.id === id)!;
  });
  try {
    const result = await exportNotebookZip({ notebookId: notebook.id, exportedAt });
    const expectedFiles = buildNotebookExportFiles({ notebook, notes: pages, attachments: expectedAttachments, exportedAt });
    expect(result?.files).toEqual(expectedFiles);
    expect(result?.zip).toEqual(createZip(expectedFiles, exportedAt));
    expect(peak).toBe(4);
    expect(active).toBe(0);
    expect(list).not.toHaveBeenCalled();
    expect(batches.mock.calls.map(([params]) => [params.includeContent === false, params.after])).toEqual([
      [true, undefined],
      [true, "000099"],
      [true, "000199"],
      [true, "000204"],
      [false, undefined],
      [false, "000099"],
      [false, "000199"],
      [false, "000204"],
    ]);
  } finally {
    lookup.mockRestore();
    list.mockRestore();
    batches.mockRestore();
    metadata.mockRestore();
    properties.mockRestore();
    contents.mockRestore();
  }
});

test("a note deleted while the export reads its text is left out", async () => {
  const exportedAt = new Date("2026-05-28T00:00:00.000Z");
  const pages = notes.map((note, index) => ({ ...note, id: String(index).padStart(6, "0"), shortId: `n${index}`, parentId: null }));
  const [kept] = pages;
  const lookup = spyOn(notebookStore, "get").mockResolvedValue(notebook);
  // The first pass still sees both notes; by the second one, the other one is gone.
  const batches = spyOn(noteStore, "readBatch").mockImplementation(async (params) =>
    params.after !== undefined ? [] : params.includeContent === false ? pages.map((note) => ({ ...note, contentMd: null })) : [kept!],
  );
  const metadata = spyOn(attachmentStore, "list").mockResolvedValue([]);
  const properties = spyOn(propertyStore, "listUnchecked").mockResolvedValue([]);
  try {
    const result = await exportNotebookZip({ notebookId: notebook.id, exportedAt });
    const full = buildNotebookExportFiles({ notebook, notes: pages, attachments: [], exportedAt });
    const expected = buildNotebookExportFiles({ notebook, notes: [kept!], attachments: [], exportedAt });
    expect(full.length).toBe(expected.length + 1);
    expect(result?.files.map((file) => file.path)).toEqual(expected.map((file) => file.path));
    // The kept note still carries its text.
    const text = (result?.files ?? []).map((file) => (typeof file.content === "string" ? file.content : ""));
    expect(text.some((content) => content.includes("# API Overview"))).toBe(true);
  } finally {
    lookup.mockRestore();
    batches.mockRestore();
    metadata.mockRestore();
    properties.mockRestore();
  }
});
