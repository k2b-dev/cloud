import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as server from "@k2b/cloud/server";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { testPermissions } from "../permissions.test-fixture";
import * as activity from "./activity";
import * as notebooks from "./notebooks";
import * as notes from "./notes";
import * as tags from "./tags";
import * as treeLevels from "./tree-levels";
import * as workspaceEvents from "./workspace-events";

await import("../frontend/[id]/_components/detail/ssr-test-plugin");
const { loadBookRoute } = await import("./book-route");

useUnitClients();

const params = {
  permissions: testPermissions("22222222-2222-4222-8222-222222222222"),
  notebookId: "11111111-1111-4111-8111-111111111111",
  notebookShortId: "book01",
  userId: "22222222-2222-4222-8222-222222222222",
  locale: "en",
  origin: "https://cloud.example.test",
  href: "/app/notebooks/book01/notes/note01?mode=book",
};
const timestamp = "2026-09-03T10:00:00Z";
const notebook: notebooks.Notebook = {
  id: params.notebookId,
  shortId: params.notebookShortId,
  name: "Handbook",
  description: null,
  icon: null,
  homepageNoteId: null,
  homepageNoteShortId: null,
  defaultPresentationMode: "write",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "Untitled",
  createdBy: params.userId,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const note: notes.NoteWithContent = {
  id: "33333333-3333-4333-8333-333333333333",
  shortId: "note01",
  notebookId: notebook.id,
  parentId: null,
  title: "Welcome",
  position: 0,
  hasChildren: false,
  historyIncomplete: false,
  yjsSnapshotAt: timestamp,
  contentMd: "# Welcome\n\nOur **handbook**.",
  yjsSnapshot: "private-collaboration-state",
  yjsRestoreRevision: "0",
  createdBy: params.userId,
  createdAt: timestamp,
  updatedAt: timestamp,
  lockedAt: null,
};
const active: Array<{ mockRestore(): void }> = [];
const track = <T extends { mockRestore(): void }>(spy: T): T => {
  active.push(spy);
  return spy;
};
afterEach(() => {
  for (const spy of active.splice(0)) spy.mockRestore();
});
function fixture() {
  params.permissions = testPermissions(params.userId);
  const permission = track(spyOn(server, "getEffectivePermissions")).mockResolvedValue(["read", "read"]);
  const cursor = track(spyOn(workspaceEvents, "latestCursor")).mockResolvedValue("100-0");
  const get = track(spyOn(notebooks, "get")).mockResolvedValue(notebook);
  const tree = track(spyOn(treeLevels, "countNotes")).mockResolvedValue(1);
  const content = track(spyOn(notes, "getWithContentByShortId")).mockResolvedValue(note);
  const tagList = track(spyOn(tags, "listForNotebook")).mockResolvedValue([{ tag: "team", count: 101 }]);
  const authors = track(spyOn(activity, "noteAuthors")).mockResolvedValue({ createdBy: null, lastEditedBy: null });
  return { permission, cursor, get, tree, content, tagList, authors };
}

describe("authorized Book refresh routes", () => {
  test("names who wrote the note, who changed it last and when, so the head follows the note", async () => {
    const calls = fixture();
    const lena = { kind: "user" as const, id: "u-lena", displayName: "Lena Hartwig", avatarHash: null };
    calls.authors.mockResolvedValue({ createdBy: lena, lastEditedBy: lena });
    const result = await loadBookRoute(params);
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.snapshot).toMatchObject({ authors: { createdBy: lena, lastEditedBy: lena }, updatedAt: timestamp });
    expect(calls.authors).toHaveBeenCalledWith({ noteId: note.id });
  });
  test("a note whose people cannot be read still opens, without them", async () => {
    const calls = fixture();
    calls.authors.mockRejectedValue(new Error("activity unavailable"));
    const result = await loadBookRoute(params);
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.snapshot.authors).toBeNull();
    expect(result.snapshot.html).toContain("handbook");
  });
  test("exposes incomplete recovered history in the reading snapshot", async () => {
    const calls = fixture();
    calls.content.mockResolvedValue({ ...note, historyIncomplete: true });
    const result = await loadBookRoute(params);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.snapshot.historyIncomplete).toBe(true);
  });
  test("trusted platform admins load Book pages without a direct notebook grant", async () => {
    const calls = fixture();
    calls.permission.mockResolvedValue(["none", "none"]);
    const result = await loadBookRoute({ ...params, permissions: testPermissions(params.userId, true), bypassAccess: true });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.snapshot.canWrite).toBe(true);
    expect(result.snapshot.html).toContain("handbook");
    expect(calls.permission).not.toHaveBeenCalled();
  });

  test("denied requests read no notebook, note, tags, or cursor", async () => {
    const { permission, ...reads } = fixture();
    permission.mockResolvedValue(["none", "none"]);
    expect(await loadBookRoute(params)).toEqual({ kind: "denied" });
    for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
  });

  test("rejects external, cross-notebook, non-Book and malformed targets before reading a snapshot", async () => {
    const { permission: _permission, ...reads } = fixture();
    for (const href of [
      "https://evil.example/app/notebooks/book01/notes/note01",
      "https://name:password@cloud.example.test/app/notebooks/book01/notes/note01",
      "/app/notebooks/other1/notes/note01",
      "/app/notebooks/book010/notes/note01",
      "/app/notebooks/book01/notes/not-a-short-id",
      "/app/notebooks/book01/tags/%XX",
      "/app/notebooks/book01/notes/note01?mode=write",
      "/app/notebooks/book01/notes/note01?mode=graph",
      "/app/notebooks/book01/settings",
      "/app/notebooks/book01/tags/team/extra",
      // a tag is a filter of the notes list now: its address leaves Book for the list
      "/app/notebooks/book01/tags/team",
      "/app/notebooks/book01/notes?tag=team",
    ])
      expect(await loadBookRoute({ ...params, href })).toEqual({ kind: "invalid" });
    for (const read of Object.values(reads)) expect(read).not.toHaveBeenCalled();
  });

  test("returns rendered public-only note snapshots and captures the cursor before content", async () => {
    const calls = fixture();
    const order: string[] = [];
    calls.cursor.mockImplementation(async () => {
      order.push("cursor");
      return "100-0";
    });
    calls.get.mockImplementation(async () => {
      order.push("notebook");
      return notebook;
    });
    calls.content.mockImplementation(async () => {
      order.push("content");
      return note;
    });
    const result = await loadBookRoute({ ...params, href: "/app/notebooks/book01/notes/note01#heading-welcome" });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(order).toEqual(["cursor", "notebook", "content"]);
    expect(result.snapshot).toMatchObject({
      href: "/app/notebooks/book01/notes/note01?mode=book#heading-welcome",
      selectedNoteId: "note01",
      canWrite: false,
      cursor: "100-0",
      locked: false,
    });
    expect(result.snapshot.html).toContain("<strong>handbook</strong>");
    // The navigation reads its own levels; the snapshot only says whether there are pages.
    expect(result.snapshot.hasNotes).toBe(true);
    expect(result.snapshot).not.toHaveProperty("tree");
    const encoded = JSON.stringify(result.snapshot);
    for (const secret of ["contentMd", "yjsSnapshot", "private-collaboration-state", note.id, notebook.id, params.userId])
      expect(encoded).not.toContain(secret);
  });

  test("a valid note URL cannot render a note from another notebook", async () => {
    const calls = fixture();
    calls.content.mockResolvedValue({ ...note, notebookId: "44444444-4444-4444-8444-444444444444" });
    expect(await loadBookRoute(params)).toEqual({ kind: "not_found" });
  });

  test("refreshes update author controls and lock metadata from current state", async () => {
    const calls = fixture();
    calls.permission.mockResolvedValue(["admin", "admin"]);
    calls.content.mockResolvedValue({ ...note, lockedAt: timestamp });
    const result = await loadBookRoute(params);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error(result.kind);
    expect(result.snapshot).toMatchObject({ canWrite: true, locked: true });
  });

  test("root refreshes render an empty state and expose newly added navigation without loading a note", async () => {
    const calls = fixture();
    calls.tree.mockResolvedValue(0);
    const empty = await loadBookRoute({ ...params, href: "/app/notebooks/book01?mode=book", locale: "de" });
    expect(empty.kind).toBe("ok");
    if (empty.kind !== "ok") throw new Error(empty.kind);
    expect(empty.snapshot).toMatchObject({ hasNotes: false, selectedNoteId: null, title: null, locked: false });
    // the state the page draws at first: a title above one sentence
    expect(empty.snapshot.html).toMatch(/<h2[^>]*>Noch keine Seiten<\/h2>/);
    expect(empty.snapshot.html).toContain("Hier erscheinen die Notizen dieses Notizbuchs als Seiten.");

    calls.tree.mockResolvedValue(1);
    const populated = await loadBookRoute({ ...params, href: "/app/notebooks/book01/", locale: "de" });
    expect(populated.kind).toBe("ok");
    if (populated.kind !== "ok") throw new Error(populated.kind);
    expect(populated.snapshot.hasNotes).toBe(true);
    expect(populated.snapshot.html).toMatch(/<h2[^>]*>Keine Seite geöffnet<\/h2>/);
    expect(populated.snapshot.html).toContain("Wähle eine Seite aus, um sie zu lesen.");
    expect(calls.content).not.toHaveBeenCalled();
  });
});
