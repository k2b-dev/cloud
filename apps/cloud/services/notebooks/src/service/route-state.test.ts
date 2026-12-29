import { describe, expect, spyOn, test } from "bun:test";
import { notebooksService } from "./index";
import { loadEditableNoteRouteData } from "./route-state";

const base = {
  requestId: "route-state-test",
  notebookId: "11111111-1111-4111-8111-111111111111",
  notebookShortId: "book01",
  origin: "https://cloud.example.test",
  canWrite: true,
  defaultPresentationMode: "write" as const,
  userId: "22222222-2222-4222-8222-222222222222",
  bypassAccess: false,
};

describe("notebook route state public IDs", () => {
  test("does not serve editable state for Book defaults, explicit read views, or read grants", async () => {
    const href = "/app/notebooks/book01/notes/note01";
    for (const args of [
      { ...base, href, defaultPresentationMode: "book" as const },
      { ...base, href, defaultPresentationMode: "readonly" as const },
      { ...base, href: `${href}?mode=book` },
      { ...base, href: `${href}?mode=readonly` },
      { ...base, href: `${href}?mode=write`, canWrite: false },
    ])
      expect(await loadEditableNoteRouteData(args)).toEqual({ kind: "fallback", reason: "readonly" });
  });
  test("rejects legacy UUID note URLs before resolving data", async () => {
    const result = await loadEditableNoteRouteData({
      ...base,
      href: "/app/notebooks/book01/notes/33333333-3333-4333-8333-333333333333",
    });

    expect(result).toEqual({ kind: "fallback", reason: "invalid-target" });
  });

  test("rejects non-canonical notebook IDs", async () => {
    const result = await loadEditableNoteRouteData({
      ...base,
      href: "/app/notebooks/11111111-1111-4111-8111-111111111111/notes/note01",
    });

    expect(result).toEqual({ kind: "fallback", reason: "invalid-target" });
  });
});

test("the authorized route snapshot carries authors, outgoing links, and tags into soft-navigation detail", async () => {
  const timestamp = "2026-10-01T10:00:00.000Z";
  const author = { kind: "user" as const, id: base.userId, displayName: "Jana Berger", avatarHash: "avatar" };
  const authors = { createdBy: author, lastEditedBy: author };
  const noteId = "33333333-3333-4333-8333-333333333333";
  const note = spyOn(notebooksService.note, "getByShortId").mockResolvedValue({
    id: noteId,
    shortId: "note01",
    notebookId: base.notebookId,
    title: "Test",
    contentMd: "# Test\n\nSee #cold-chain and [Glossary](note://note02).",
    historyIncomplete: false,
    lockedAt: null,
    parentId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    createdBy: base.userId,
    position: 0,
    hasChildren: false,
    yjsSnapshotAt: null,
  });
  const backlinks = spyOn(notebooksService.note.backlinks, "list").mockResolvedValue({ items: [], total: 0 });
  const linked = {
    noteId: "note02",
    title: "Glossary",
    notebookId: "book02",
    notebookName: "Private",
    updatedAt: timestamp,
    icon: null,
    sentence: null,
  };
  const outgoing = spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([linked]);
  const authorsRead = spyOn(notebooksService.activity, "noteAuthors").mockResolvedValue(authors);
  const activityRead = spyOn(notebooksService.activity, "list").mockResolvedValue({ items: [], nextCursor: null });
  const versionsRead = spyOn(notebooksService.note.versions, "list").mockResolvedValue({ versions: [], total: 0 });
  const yesterdayRead = spyOn(notebooksService.note.versions, "latestBefore").mockResolvedValue(null);
  try {
    const result = await loadEditableNoteRouteData({ ...base, href: "/app/notebooks/book01/notes/note01" });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("Expected editable route state");
    expect(result.state.detail.head.noteAuthors).toEqual(authors);
    expect(authorsRead).toHaveBeenCalledWith({ noteId });
    expect(result.state.detail.head.outgoing).toEqual([linked]);
    expect(result.state.detail.tags).toEqual(["cold-chain"]);
    // Outgoing links follow the backlinks' access rule, including the admin bypass.
    expect(outgoing).toHaveBeenCalledWith({
      noteId,
      shortIds: ["note02"],
      userId: base.userId,
      bypassAccess: base.bypassAccess,
      limit: 100,
    });
    // Backlinks are bounded the same way: the first page and the total (#4417).
    expect(backlinks).toHaveBeenCalledWith({ noteId, userId: base.userId, bypassAccess: base.bypassAccess, limit: 100 });
    expect(result.state.detail.head.backlinksTotal).toBe(0);
    expect(result.state.detail.head.initialActivity).toEqual({ data: [], nextCursor: null });
    expect(activityRead).toHaveBeenCalledWith({ notebookId: base.notebookId, noteId, userId: base.userId, bypassAccess: false, limit: 10 });
    activityRead.mockRejectedValueOnce(new Error("Activity unavailable"));
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = await loadEditableNoteRouteData({ ...base, href: "/app/notebooks/book01/notes/note01" });
      expect(failed.kind === "ok" && failed.state.detail.head.initialActivity).toBeNull();
      expect(logged).toHaveBeenCalledWith("[notebooks:note-head]", "A part under the title failed", {
        requestId: base.requestId,
        part: "activity",
        error: "Activity unavailable",
      });
    } finally {
      logged.mockRestore();
    }
  } finally {
    note.mockRestore();
    backlinks.mockRestore();
    outgoing.mockRestore();
    authorsRead.mockRestore();
    activityRead.mockRestore();
    versionsRead.mockRestore();
    yesterdayRead.mockRestore();
  }
});
