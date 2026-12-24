import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as server from "@k2b/cloud/server";
import * as charts from "@k2b/editor/markdown/lib/chart-blocks";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { renderNotebookBook } from "../lib/book-renderer";
import { testPermissions } from "../permissions.test-fixture";
import { loadBookBlockPreview, loadBookNote, resolveBookQueries } from "./book";
import * as query from "./note-query";

import * as notes from "./notes";

useUnitClients();

const params = {
  permissions: testPermissions("22222222-2222-4222-8222-222222222222"),
  notebookId: "11111111-1111-4111-8111-111111111111",
  notebookShortId: "book01",
  noteShortId: "note01",
  userId: "22222222-2222-4222-8222-222222222222",
  locale: "en",
};
const note = {
  id: "33333333-3333-4333-8333-333333333333",
  shortId: params.noteShortId,
  notebookId: params.notebookId,
  parentId: null,
  title: "Saved heading",
  position: 0,
  hasChildren: false,
  historyIncomplete: false,
  yjsSnapshotAt: "2026-09-03T10:00:00Z",
  contentMd: "# Saved heading\n\n:::toc\n:::\n\n## Next page",
  yjsSnapshot: "private-collaboration-state",
  yjsRestoreRevision: "0",
  createdBy: params.userId,
  createdAt: "2026-09-03T10:00:00Z",
  updatedAt: "2026-09-03T10:00:00Z",
  lockedAt: null,
} satisfies notes.NoteWithContent;
const active: Array<{ mockRestore(): void }> = [];
const track = <T extends { mockRestore(): void }>(spy: T): T => {
  active.push(spy);
  return spy;
};
afterEach(() => {
  for (const spy of active.splice(0)) spy.mockRestore();
});

function fixture(allowed = true, currentNote: notes.NoteWithContent | null = note) {
  params.permissions = testPermissions(params.userId);
  const access = track(spyOn(server, "getEffectivePermissions")).mockResolvedValue(allowed ? ["write", "write"] : ["none", "none"]);
  const content = track(spyOn(notes, "getWithContentByShortId")).mockResolvedValue(currentNote);
  const queries = track(spyOn(query, "resolveNoteQuery")).mockResolvedValue({
    columns: ["$title"],
    items: [],
    total: 0,
    limit: 25,
    truncated: false,
    diagnostics: [],
  });
  const unexpectedWrite = async (): Promise<never> => {
    throw new Error("Book rendering must not persist a draft");
  };
  const save = track(spyOn(notes, "save")).mockImplementation(unexpectedWrite);
  const edit = track(spyOn(notes, "editContent")).mockImplementation(unexpectedWrite);
  const update = track(spyOn(notes, "update")).mockImplementation(unexpectedWrite);
  return { access, content, queries, save, edit, update };
}

describe("authorized Book documents and server block previews", () => {
  test("previews parse charts only once and preserve diagnostic order", async () => {
    fixture();
    const parse = track(spyOn(charts, "parseNotebookChartBlocks"));
    const result = await loadBookBlockPreview({
      ...params,
      markdown: ":::chart\ntype: stat\ntitle: Value\n:::\n\n:::toc\nmax-depth: 9\n:::\n\n:::query\nsource: secrets\n:::",
    });
    expect(parse).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.preview.diagnostics.map(({ line }) => line)).toEqual([11, 7, 1]);
  });

  test("trusted platform admins retain Book and preview access without a notebook ACL", async () => {
    const calls = fixture(false, { ...note, contentMd: ":::query\nsource: notes\n:::" });
    expect(await loadBookNote({ ...params, permissions: testPermissions(params.userId, true), bypassAccess: true })).not.toBeNull();
    expect(
      (
        await loadBookBlockPreview({
          ...params,
          permissions: testPermissions(params.userId, true),
          bypassAccess: true,
          markdown: ":::query\nsource: notes\n:::",
        })
      ).kind,
    ).toBe("ok");
    expect(calls.access).not.toHaveBeenCalled();
    expect(calls.queries.mock.calls.every(([args]) => args.bypassAccess === true)).toBe(true);
  });

  test("platform admins still cannot preview a draft of a locked note", async () => {
    fixture(false, { ...note, lockedAt: note.updatedAt });
    expect(
      await loadBookBlockPreview({ ...params, permissions: testPermissions(params.userId, true), bypassAccess: true, markdown: "Draft" }),
    ).toEqual({ kind: "denied" });
  });

  test("platform admins still cannot address a note through another notebook", async () => {
    fixture(false, { ...note, notebookId: "44444444-4444-4444-8444-444444444444" });
    expect(await loadBookNote({ ...params, permissions: testPermissions(params.userId, true), bypassAccess: true })).toBeNull();
    expect(
      await loadBookBlockPreview({ ...params, permissions: testPermissions(params.userId, true), bypassAccess: true, markdown: "Draft" }),
    ).toEqual({ kind: "not_found" });
  });

  test("denied reads and drafts do not load content or resolve queries", async () => {
    const calls = fixture(false);
    expect(await loadBookNote(params)).toBeNull();
    expect(await loadBookBlockPreview(params)).toEqual({ kind: "denied" });
    expect(await loadBookBlockPreview({ ...params, markdown: ":::query\nsource: notes\n:::" })).toEqual({ kind: "denied" });
    expect(calls.content).not.toHaveBeenCalled();
    expect(calls.queries).not.toHaveBeenCalled();
    expect(calls.access).toHaveBeenCalledTimes(1);
  });

  test("changing the notebook while a Book read is pending cannot redirect it", async () => {
    const other = "44444444-4444-4444-8444-444444444444";
    fixture(true, { ...note, notebookId: other });
    const input = { ...params };
    const pending = loadBookNote(input);
    input.notebookId = other;
    expect(await pending).toBeNull();
  });
  test("a reader may preview the saved page but cannot preview even an empty draft", async () => {
    const calls = fixture();
    calls.access.mockResolvedValue(["read", "read"]);
    expect((await loadBookBlockPreview(params)).kind).toBe("ok");
    expect((await loadBookBlockPreview({ ...params, markdown: "" })).kind).toBe("denied");
  });

  test("another notebook's note is not rendered or queried", async () => {
    const calls = fixture(true, { ...note, notebookId: "44444444-4444-4444-8444-444444444444" });
    expect(await loadBookNote(params)).toBeNull();
    expect(await loadBookBlockPreview(params)).toEqual({ kind: "not_found" });
    expect(await loadBookBlockPreview({ ...params, markdown: ":::query\nsource: notes\n:::" })).toEqual({ kind: "not_found" });
    expect(calls.queries).not.toHaveBeenCalled();
  });

  test("missing notes are a not-found result", async () => {
    fixture(true, null);
    expect(await loadBookNote(params)).toBeNull();
    expect(await loadBookBlockPreview(params)).toEqual({ kind: "not_found" });
  });

  test("saved previews require only read access and use the canonical renderer", async () => {
    const calls = fixture(true, { ...note, lockedAt: note.updatedAt });
    const result = await loadBookBlockPreview(params);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    const canonical = renderNotebookBook({
      markdown: note.contentMd,
      notebookId: params.notebookShortId,
      locale: "en",
      linkMode: "readonly",
    });
    expect(result.preview.markdown).toBe(note.contentMd);
    expect(result.preview.blocks).toEqual(canonical.blocks);
    expect(result.preview.headings).toEqual([
      { id: "heading-saved-heading", line: 1 },
      { id: "heading-next-page", line: 6 },
    ]);
    expect(result.preview.diagnostics).toEqual([]);
    expect(calls.access).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("yjsSnapshot");
  });

  test("draft previews require Write, normalize newlines, and never persist", async () => {
    const calls = fixture();
    const markdown = "# Draft\r\n\r\n:::toc\r\n:::\r\n\r\n## Changed";
    const result = await loadBookBlockPreview({ ...params, markdown });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.preview.markdown).toBe(markdown.replace(/\r\n/g, "\n"));
    expect(result.preview.headings.map(({ id }) => id)).toEqual(["heading-draft", "heading-changed"]);
    expect(result.preview.blocks).toEqual(
      renderNotebookBook({ markdown, notebookId: params.notebookShortId, locale: "en", linkMode: "write" }).blocks,
    );
    expect(calls.access).toHaveBeenCalledTimes(1);
    for (const call of [calls.save, calls.edit, calls.update]) expect(call).not.toHaveBeenCalled();
    expect(note.contentMd).toContain("Saved heading");
  });

  test("an empty draft is a Write operation, not a fallback to saved content", async () => {
    const calls = fixture();
    const result = await loadBookBlockPreview({ ...params, markdown: "" });
    expect(result).toEqual({ kind: "ok", preview: { markdown: "", blocks: [], headings: [], diagnostics: [] } });
    expect(calls.access).toHaveBeenCalledTimes(1);
  });

  test("locked notes deny draft previews before resolving queries", async () => {
    const calls = fixture(true, { ...note, lockedAt: note.updatedAt });
    expect(await loadBookBlockPreview({ ...params, markdown: ":::query\nsource: notes\n:::" })).toEqual({ kind: "denied" });
    expect(calls.queries).not.toHaveBeenCalled();
  });

  test("queries use the current note context and localized canonical result HTML", async () => {
    const calls = fixture();
    const markdown = ":::query\nsource: notes\n:::";
    const result = await loadBookBlockPreview({ ...params, locale: "de", markdown });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(calls.queries).toHaveBeenCalledWith(
      expect.objectContaining({ notebookId: params.notebookId, noteId: note.id, userId: params.userId }),
    );
    expect(result.preview.blocks[0]?.html).toContain("Keine passenden Notizen");
    expect(result.preview.blocks[0]?.line).toBe(1);
  });

  test("PDF queries resolve for a service account inside its bound notebook", async () => {
    const calls = fixture();
    const serviceAccountId = "55555555-5555-4555-8555-555555555555";
    await resolveBookQueries({
      notebookId: params.notebookId,
      noteId: note.id,
      userId: null,
      serviceAccountId,
      boundNotebookId: params.notebookId,
      markdown: ":::query\nsource: notes\n:::",
    });
    expect(calls.queries).toHaveBeenCalledWith(
      expect.objectContaining({ notebookId: params.notebookId, userId: null, serviceAccountId, boundNotebookId: params.notebookId }),
    );
  });

  test("PDF queries stop before the next query once the export is cancelled", async () => {
    const calls = fixture();
    const controller = new AbortController();
    calls.queries.mockImplementation(async () => {
      controller.abort();
      return { columns: [], items: [], total: 0, limit: 50, truncated: false, diagnostics: [] };
    });
    const results = await resolveBookQueries({
      notebookId: params.notebookId,
      noteId: note.id,
      userId: params.userId,
      markdown: ":::query\nsource: notes\n:::\n\n:::query\nsource: notes\n:::",
      signal: controller.signal,
    });
    expect(calls.queries).toHaveBeenCalledTimes(1);
    expect([...results.keys()]).toEqual([1]);
  });

  test("invalid directives return localized diagnostics without running a query", async () => {
    const calls = fixture();
    const result = await loadBookBlockPreview({
      ...params,
      locale: "de",
      markdown: ":::query\nsource: secrets\n:::\n\n:::toc\nmax-depth: 9\n:::",
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.preview.diagnostics.map(({ line }) => line)).toEqual([2, 6]);
    expect(result.preview.diagnostics.every(({ message }) => message.includes("Ungültiger Block"))).toBe(true);
    expect(calls.queries).not.toHaveBeenCalled();
  });

  test("query execution failures appear in diagnostics, not just rendered HTML", async () => {
    const calls = fixture();
    calls.queries.mockResolvedValue({
      columns: [],
      items: [],
      total: 0,
      limit: 25,
      truncated: false,
      diagnostics: [{ code: "unavailable" }],
    });
    const result = await loadBookBlockPreview({ ...params, locale: "de", markdown: ":::query\nsource: notes\n:::" });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") expect(result.preview.diagnostics).toEqual([{ line: 1, message: "Diese Abfrage ist nicht verfügbar." }]);
  });
});

for (const [locale, message] of [
  ["en", "Invalid block at line 7. chart.y: Unknown column Kosen."],
  ["de", "Ungültiger Block in Zeile 7. chart.y: Unbekannte Spalte Kosen."],
] as const) {
  test(`chart preview diagnoses the y line in ${locale}`, async () => {
    fixture();
    const result = await loadBookBlockPreview({
      ...params,
      locale,
      markdown: ":::chart\ntype: bar\ntitle: Sales\ncolumns: [Month, Revenue]\nrows:\n  - [Jan, 12]\ny: Kosen\nx: Month\n:::",
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.preview.diagnostics).toEqual([{ line: 7, message }]);
    expect(result.preview.blocks[0]?.html).toContain(locale === "en" ? "Unknown column Kosen." : "Unbekannte Spalte Kosen.");
  });
}

for (const [locale, message] of [
  ["en", "The block @sales has errors. Fix it first."],
  ["de", "Der Block @sales enthält Fehler. Behebe sie zuerst."],
] as const) {
  test(`invalid chart sources have an actionable message in ${locale}`, async () => {
    fixture();
    const result = await loadBookBlockPreview({
      ...params,
      locale,
      markdown: "@sales\n:::data\nrevenue: 12\nrevenue: 18\n:::\n\n:::chart\ntype: stat\ntitle: Revenue\ndata: @sales\nvalue: revenue\n:::",
    });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.preview.diagnostics).toEqual([
      { line: 10, message: `${locale === "en" ? "Invalid block at line 10." : "Ungültiger Block in Zeile 10."} chart.data: ${message}` },
    ]);
    expect(result.preview.blocks[0]?.html).toContain(message);
  });
}
