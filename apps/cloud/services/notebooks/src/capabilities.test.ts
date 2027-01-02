import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import {
  assertCapabilityReview,
  assertDiscussionContainersPage,
  assertResourceOpenLink,
  assertResourceView,
  compileCapabilityManifest,
} from "@k2b/cloud/capabilities/testing";
import {
  CapabilityActionCallReviewSchema,
  type CapabilityActionDefinition,
  CapabilityActionReviewDataSchema,
  type CapabilityActionReviewResult,
  CapabilityActionReviewSchema,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityResultSchema,
  discussionsIssues,
  typeViewIssues,
  type User,
} from "@k2b/cloud/contracts";
import { resolveCapabilityResourceReader } from "@k2b/cloud/contracts/capabilities";
import * as cloudServer from "@k2b/cloud/server";
import { audit, coreSettings } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { useUnitClients } from "../../../../../scripts/fixtures/unit-clients";
import {
  decodeNotebookCapabilityCursor,
  decodeNotebookTreeCursor,
  notebookEnvelopeBytes,
  notebooksCapabilities,
  noteEditCapabilitySummary,
} from "./capabilities";
import {
  CommentCreateInputSchema,
  CommentListInputSchema,
  CommentReadInputSchema,
  NotebookReadInputSchema,
  NoteCreateInputSchema,
  NoteDetailDataSchema,
  NoteEditInputSchema,
  NoteLinksInputSchema,
  NoteMoveInputSchema,
  NoteReadInputSchema,
  NoteTreeDataSchema,
  NoteTreeInputSchema,
  TagListInputSchema,
  TagNotesDataSchema,
  TagNotesInputSchema,
} from "./capability-contracts";
import { notebookCapabilityMessages } from "./capability-messages";
import type { Annotation } from "./lib/annotation-contracts";
import { noteContentHash } from "./lib/note-edit";
import { testPermissions, withAuthority } from "./permissions.test-fixture";

const annotationFixture = (): Annotation => ({
  id: "77777777-7777-4777-8777-777777777777",
  noteId: "abc123",
  from: 0,
  to: 7,
  orphan: false,
  startRel: "",
  endRel: "",
  restoreRevision: "0",
  quote: "passage",
  prefix: "",
  suffix: "",
  body: "Review",
  suggestion: null,
  suggestionState: null,
  suggestionStateBy: null,
  suggestionStateAt: null,
  suggestionStateVia: null,
  stateVia: null,
  state: "open",
  stateBy: null,
  stateAt: null,
  author: { kind: "user", id: "11111111-1111-4111-8111-111111111111", name: "Notebook User" },
  via: null,
  createdAt: "2026-10-26T12:00:00.000Z",
  editedAt: null,
  canEdit: true,
  canDelete: true,
  replies: [],
  repliesNextCursor: null,
  headingPath: [],
  acceptedOperationId: null,
});

import * as activity from "./service/activity";
import * as annotationStore from "./service/annotations";
import * as bookStore from "./service/book";
import * as commentStore from "./service/comments";
import * as noteLinks from "./service/links";
import * as databaseStore from "./service/note-database";
import * as propertyStore from "./service/note-property-definitions";
import * as notebookStore from "./service/notebooks";
import * as noteStore from "./service/notes";
import * as noteSearch from "./service/search";
import * as noteTags from "./service/tags";

useUnitClients();
const userId = "11111111-1111-4111-8111-111111111111";
const serviceAccountId = "22222222-2222-4222-8222-222222222222";
const notebookId = "33333333-3333-4333-8333-333333333333";
const otherNotebookId = "44444444-4444-4444-8444-444444444444";
const otherNotebookShortId = "ghi789";
const noteId = "55555555-5555-4555-8555-555555555555";
const createdAt = "2026-08-02T08:00:00.000Z";
const activeSpies: Array<{ mockRestore(): void }> = [];

test("only exposes remembered approval for bounded notebook-local note changes", () => {
  const rememberable = compileCapabilityManifest("notebooks", notebooksCapabilities)
    .actions.filter((action) => action.approval === "rememberable")
    .map((action) => action.localId)
    .sort();
  expect(rememberable).toEqual(["annotation.create", "comment.create", "note.create", "note.edit", "note.move"]);
});

const trackedSpy = <T extends { mockRestore(): void }>(spy: T): T => {
  activeSpies.push(spy);
  return spy;
};

const user = {
  id: userId,
  uid: "notebooks-user",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Notebook",
  sn: "User",
  displayName: "Notebook User",
  mail: "notebooks@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const userContext = withAuthority({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId },
  user,
  locale: "en",
  requestId: "req-test",
  target: { type: "notebooks.notebook", id: "abc123" },
  origin: "app",
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext);

const resourceContext = (scopes: string[]) =>
  withAuthority({
    actor: {
      kind: "service_account",
      serviceAccount: {
        id: serviceAccountId,
        name: "Notebook resource account",
        kind: "resource_bound",
        status: "active",
        delegatedUserId: null,
        appId: "notebooks",
        resourceType: "notebook",
        resourceId: notebookId,
        createdBy: null,
        createdAt,
      },
      delegatedUser: null,
      scopes,
    },
    accessSubject: { type: "service_account", serviceAccountId },
    user: null,
    locale: "en",
    requestId: "req-test",
    origin: "app",
    signal: new AbortController().signal,
  }) satisfies CapabilityExecutionContext;

const notebook = {
  id: notebookId,
  shortId: "abc123",
  name: "Knowledge",
  description: "Team knowledge",
  icon: null,
  homepageNoteId: noteId,
  homepageNoteShortId: "def456",
  defaultPresentationMode: "write" as const,
  noteDeletePermission: "write" as const,
  defaultNoteTitleTemplate: "Untitled",
  createdBy: userId,
  createdAt,
  updatedAt: createdAt,
};

const note = {
  id: noteId,
  shortId: "def456",
  notebookId,
  parentId: null,
  title: "Knowledge index",
  position: 0,
  hasChildren: false,
  historyIncomplete: false,
  yjsSnapshotAt: createdAt,
  contentMd: '# Knowledge index\n\n#docs\n\n@facts\n:::data\n{"ready":true}\n:::',
  createdBy: userId,
  createdAt,
  updatedAt: createdAt,
  lockedAt: null,
};

// The note preview names its change date in the installation's zone; the unit tests read no settings store.
beforeEach(() => {
  trackedSpy(spyOn(coreSettings, "get")).mockResolvedValue("Europe/Berlin");
  trackedSpy(spyOn(propertyStore, "listUnchecked")).mockResolvedValue([]);
});

afterEach(() => {
  setSystemTime();
  for (const spy of activeSpies.splice(0)) spy.mockRestore();
});

describe("notebooks capabilities", () => {
  test("notebook list byte-limited pages resume at the consumed offset", async () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      ...notebook,
      shortId: String(index).padStart(6, "0"),
      description: "a" + "\u0001".repeat(499),
      permission: "read" as const,
    }));
    const list = trackedSpy(spyOn(notebookStore, "listWithPermission")).mockImplementation(async (input) => ({
      items: rows.slice(input.pagination?.offset ?? 0, (input.pagination?.offset ?? 0) + (input.pagination?.limit ?? 25)),
      total: rows.length,
    }));
    const operation = notebooksCapabilities.queries["notebook.list"];
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await operation.run(operation.input.parse({ limit: 100, cursor }), userContext);
      expect(result.ok).toBeTrue();
      if (!result.ok) return;
      expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
      expect(notebookEnvelopeBytes(result)).toBeLessThan(256 * 1024);
      expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ pagination: { limit: 100, offset: seen.length } }));
      seen.push(...result.data.data.map((item) => item.id));
      cursor = result.data.page.hasMore ? result.data.page.nextCursor : undefined;
    } while (cursor);
    expect(seen).toEqual(rows.map((item) => item.shortId));
    expect(list.mock.calls.length).toBeGreaterThan(1);
  });

  test("zero-block edit receipts preserve hashes, result and truncation truth", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    const beforeHash = noteContentHash(note.contentMd);
    const afterHash = noteContentHash(`${note.contentMd}\nUpdate`);
    const edit = trackedSpy(spyOn(noteStore, "editContent")).mockResolvedValue({
      ok: true,
      data: {
        note,
        content: `${note.contentMd}\nUpdate`,
        changed: true,
        beforeHash,
        afterHash,
        blocks: [{ name: "facts", type: "data", line: 5, startLine: 5, endLine: 8, hash: beforeHash }],
      },
    });
    trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
    const operation = notebooksCapabilities.actions["note.edit"];
    const result = await operation.run(
      operation.input.parse({
        noteId: note.shortId,
        blockLimit: 0,
        operations: [{ kind: "append", content: "Update" }],
        ifContentHash: beforeHash,
      }),
      userContext,
    );
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data).toMatchObject({
      changed: true,
      beforeHash,
      afterHash,
      blocks: [],
      blocksTruncated: true,
      note: { id: note.shortId },
    });
    expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    expect(edit.mock.calls[0]![0].data).not.toHaveProperty("blockLimit");
    expect(result.data.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }]);
  });

  test("compact notebook selection can go directly to local navigation", async () => {
    const list = trackedSpy(spyOn(notebookStore, "listWithPermission")).mockResolvedValue({
      items: [{ ...notebook, permission: "write" }],
      total: 1,
    });
    const operation = notebooksCapabilities.queries["notebook.browse"];
    const result = await operation.run(operation.input.parse({ minimumPermission: "write" }), userContext);
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data[0]).toEqual({
      ref: { type: "notebooks.notebook", id: notebook.shortId },
      title: notebook.name,
      preview: notebook.description,
      permission: "write",
      homepageNoteId: note.shortId,
      links: [{ rel: "open", href: `/app/notebooks/${notebook.shortId}` }],
    });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ requiredLevel: "write", pagination: { limit: 25, offset: 0 } }));
    expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
  });

  test("tree pages respect the full envelope ref limit and resume after the last returned row", async () => {
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const rows = Array.from({ length: 101 }, (_, index) => ({
      ...note,
      id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
      shortId: String(index).padStart(6, "0"),
    }));
    const list = trackedSpy(spyOn(noteStore, "listTreePage")).mockResolvedValue(rows);
    trackedSpy(spyOn(noteStore, "resolveIdsToShortIds")).mockResolvedValue(new Map());
    const operation = notebooksCapabilities.queries["note.tree"];
    const result = await operation.run(operation.input.parse({ notebookId: notebook.shortId, limit: 2000 }), userContext);
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data).toHaveLength(100);
    expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    expect(notebookEnvelopeBytes(result)).toBeLessThan(256 * 1024);
    if (!result.data.page.hasMore) throw new Error("Expected next tree page");
    expect(decodeNotebookTreeCursor(result.data.page.nextCursor)).toEqual({ ok: true, data: rows[99]!.id });
    list.mockResolvedValue([rows[100]!]);
    const next = await operation.run(
      operation.input.parse({ notebookId: notebook.shortId, cursor: result.data.page.nextCursor }),
      userContext,
    );
    expect(next.ok && next.data.data.map((entry) => entry.id)).toEqual([rows[100]!.shortId]);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ afterId: rows[99]!.id, limit: 101 }));
  });

  test("children browse roots without fetching the whole hierarchy and rejects a foreign parent", async () => {
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const list = trackedSpy(spyOn(noteStore, "listTreePage")).mockResolvedValue([]);
    trackedSpy(spyOn(noteStore, "resolveIdsToShortIds")).mockResolvedValue(new Map());
    const operation = notebooksCapabilities.queries["note.children"];
    expect((await operation.run(operation.input.parse({ notebookId: notebook.shortId }), userContext)).ok).toBeTrue();
    expect(list).toHaveBeenCalledWith({ notebookId, parentId: null, afterId: undefined, limit: 26 });
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue({ ...note, notebookId: otherNotebookId });
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue({ ...notebook, id: otherNotebookId });
    expect(
      (await operation.run(operation.input.parse({ notebookId: notebook.shortId, parentId: note.shortId }), userContext)).ok,
    ).toBeFalse();
    expect(list).toHaveBeenCalledTimes(1);
  });

  test("comment pages fit escaped UTF-8 bodies and continue without dropping rows", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const rows = Array.from({ length: 100 }, (_, index) => ({
      ...commentFixture(),
      shortId: String(index).padStart(6, "0"),
      content: "\u0001".repeat(5000),
    }));
    const list = trackedSpy(spyOn(commentStore, "listPage")).mockImplementation(async (input) => {
      const offset = input.offset ?? 0;
      const items = rows.slice(offset, offset + 100);
      return { items, page: 1, perPage: 100, total: 100, hasNext: false };
    });
    const operation = notebooksCapabilities.queries["comment.list"];
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const result = await operation.run(operation.input.parse({ noteId: note.shortId, limit: 100, cursor }), userContext);
      expect(result.ok).toBeTrue();
      if (!result.ok) return;
      expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
      expect(notebookEnvelopeBytes(result)).toBeLessThan(256 * 1024);
      seen.push(...result.data.data.map((item) => item.id));
      cursor = result.data.page.hasMore ? result.data.page.nextCursor : undefined;
    } while (cursor);
    expect(seen).toEqual(rows.map((item) => item.shortId));
    expect(list.mock.calls.length).toBeGreaterThan(1);
  });

  test("comment browsing keeps previews compact and does not advertise writes with read-only access", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    const permission = trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    trackedSpy(spyOn(commentStore, "listPage")).mockResolvedValue({
      items: [{ ...commentFixture(), content: "x".repeat(5000) }],
      page: 1,
      perPage: 25,
      total: 1,
      hasNext: false,
    });
    const operation = notebooksCapabilities.queries["comment.browse"];
    const result = await operation.run(operation.input.parse({ noteId: note.shortId }), userContext);
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data[0]).toMatchObject({ previewTruncated: true, canEdit: false, canDelete: false });
    expect(result.data.data[0]!.preview).toHaveLength(300);
    permission.mockResolvedValue("write");
    const writable = await operation.run(operation.input.parse({ noteId: note.shortId }), userContext);
    expect(writable.ok && writable.data.data[0]!.canEdit).toBeTrue();
  });

  test("read windows stay byte bounded and the last partial window is not a complete document", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const content = "\u0001".repeat(50_000);
    trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({
      ...note,
      contentMd: content,
      yjsSnapshot: null,
      yjsRestoreRevision: "0",
    });
    const operation = notebooksCapabilities.queries["note.read"];
    const first = await operation.run({ id: note.shortId, contentOffset: 0, contentLimit: 50_000 }, userContext);
    expect(first.ok).toBeTrue();
    if (!first.ok) return;
    expect(notebookEnvelopeBytes(first)).toBeLessThan(256 * 1024);
    expect(first.data.data.contentComplete).toBeFalse();
    const last = await operation.run(
      { id: note.shortId, contentOffset: first.data.data.nextContentOffset!, contentLimit: 50_000 },
      userContext,
    );
    expect(last.ok).toBeTrue();
    if (!last.ok) return;
    expect(last.data.data.contentComplete).toBeFalse();
    expect(last.data.data.nextContentOffset).toBeNull();
    expect(first.data.data.content + last.data.data.content).toBe(content);
    expect(first.data.data.contentHash).toBe(last.data.data.contentHash);
  });

  test("agent service accounts list, read and edit through their direct grant within their scopes", async () => {
    const agentId = "77777777-7777-4777-8777-777777777777";
    const agentContext = (scopes: string[]) =>
      withAuthority({
        ...resourceContext(scopes),
        actor: {
          ...resourceContext(scopes).actor,
          serviceAccount: {
            ...resourceContext(scopes).actor.serviceAccount,
            id: agentId,
            kind: "agent",
            appId: null,
            resourceType: null,
            resourceId: null,
          },
        },
        accessSubject: { type: "service_account", serviceAccountId: agentId },
      }) satisfies CapabilityExecutionContext;
    const list = trackedSpy(spyOn(notebookStore, "listWithPermission")).mockResolvedValue({
      items: [{ ...notebook, permission: "write" }],
      total: 1,
    });
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    const permission = trackedSpy(spyOn(notebookStore, "getPermission"));
    const grants = trackedSpy(spyOn(cloudServer, "getEffectivePermissions")).mockResolvedValue(["write", "write"]);
    trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({ ...note, yjsSnapshot: null, yjsRestoreRevision: "0" });
    const edit = trackedSpy(spyOn(noteStore, "editContent")).mockResolvedValue({
      ok: true,
      data: { note, content: note.contentMd, changed: true, beforeHash: "a", afterHash: "b", blocks: [] },
    });
    trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
    const agent = agentContext(["read", "write"]);
    const editInput = notebooksCapabilities.actions["note.edit"].input.parse({
      noteId: note.shortId,
      operations: [{ kind: "append", content: "x" }],
    });

    const listed = await notebooksCapabilities.queries["notebook.list"].run(
      notebooksCapabilities.queries["notebook.list"].input.parse({}),
      agent,
    );
    expect(listed.ok).toBeTrue();
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ userId: null, serviceAccountId: agentId, boundNotebookId: null }));
    expect(
      (await notebooksCapabilities.queries["note.read"].run({ id: note.shortId, contentOffset: 0, contentLimit: 1000 }, agent)).ok,
    ).toBeTrue();
    expect((await notebooksCapabilities.actions["note.edit"].run(editInput, agent)).ok).toBeTrue();
    expect(permission).toHaveBeenCalledWith({
      notebookId,
      permissions: expect.objectContaining({ context: expect.anything() }),
      requiredLevel: "write",
    });
    expect(agent.authority.accessSubject).toEqual({ type: "service_account", serviceAccountId: agentId });

    edit.mockClear();
    // Scopes cap the grant, and without a grant nothing is reachable.
    grants.mockResolvedValue(["admin", "admin"]);
    const readOnly = await notebooksCapabilities.queries["note.read"].run(
      { id: note.shortId, contentOffset: 0, contentLimit: 1 },
      agentContext(["read"]),
    );
    expect(readOnly.ok && readOnly.data.data.container.permission).toBe("read");
    expect((await notebooksCapabilities.actions["note.edit"].run(editInput, agentContext(["read"]))).ok).toBeFalse();
    grants.mockResolvedValue(["none", "none"]);
    expect(
      (await notebooksCapabilities.queries["note.read"].run({ id: note.shortId, contentOffset: 0, contentLimit: 1000 }, agent)).ok,
    ).toBeFalse();
    expect((await notebooksCapabilities.actions["note.edit"].run(editInput, agent)).ok).toBeFalse();
    expect(edit).not.toHaveBeenCalled();
  });

  test("compiles the expanded public manifest", () => {
    expect(() => compileCapabilityManifest("notebooks", notebooksCapabilities)).not.toThrow();
  });
  const commentFixture = () => ({
    id: "66666666-6666-4666-8666-666666666666",
    shortId: "mno345",
    noteId,
    authorUserId: userId,
    authorDisplayName: user.displayName,
    authorAvatarHash: null,
    content: "An observation",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    canEdit: true,
    canDelete: true,
  });
  const mockCommentAccess = () => {
    trackedSpy(spyOn(noteStore, "get")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    return trackedSpy(spyOn(commentStore, "getByShortId")).mockResolvedValue(commentFixture());
  };

  test("every declared Type has a reader open-link case or an explicit reason", async () => {
    mockCommentAccess();
    trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({ ...note, yjsSnapshot: null, yjsRestoreRevision: "0" });
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(noteStore, "resolveIdsToShortIds")).mockResolvedValue(new Map([[note.id, note.shortId]]));
    trackedSpy(spyOn(annotationStore, "readResource")).mockResolvedValue(ok(annotationFixture()));
    trackedSpy(spyOn(annotationStore, "authorize")).mockResolvedValue(ok({ note, canWrite: true, permissions: testPermissions(user.id) }));
    const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
      annotation: {
        reader: "annotation.read",
        read: async () => notebooksCapabilities.queries["annotation.read"].run({ id: annotationFixture().id }, userContext),
      },
      notebook: {
        reader: "notebook.read",
        read: async () => notebooksCapabilities.queries["notebook.read"].run({ id: notebook.shortId }, userContext),
      },
      note: {
        reader: "note.read",
        read: async () => notebooksCapabilities.queries["note.read"].run(NoteReadInputSchema.parse({ id: note.shortId }), userContext),
      },
      comment: {
        reader: "comment.read",
        read: async () => notebooksCapabilities.queries["comment.read"].run({ id: commentFixture().shortId }, userContext),
      },
    };
    expect(Object.keys(cases).sort()).toEqual(Object.keys(notebooksCapabilities.types).sort());
    for (const [typeId, type] of Object.entries(notebooksCapabilities.types)) {
      const fixture = cases[typeId];
      if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
      expect(fixture.reader).toBe(type.reader);
      const result = await fixture.read();
      if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
      assertResourceOpenLink(result.data);
    }
  });

  test("previews use the canonical service without returning source or HTML", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    const permission = trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const preview = trackedSpy(spyOn(bookStore, "loadBookBlockPreview")).mockResolvedValue({
      kind: "ok",
      preview: {
        markdown: "# Example",
        blocks: [{ line: 1, html: "private html" }],
        headings: [{ id: "heading-example", line: 1 }],
        diagnostics: [],
      },
    });
    const operation = notebooksCapabilities.queries["note.preview"];
    const result = await operation.run({ noteId: note.shortId }, userContext);
    expect(result.ok).toBeTrue();
    if (result.ok) {
      expect(result.data.data).toEqual({
        valid: true,
        contentHash: noteContentHash("# Example"),
        blockCount: 1,
        headingCount: 1,
        diagnostics: [],
        diagnosticsTruncated: false,
      });
      expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    }
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ userId, notebookId, markdown: undefined, bypassAccess: false }));
    expect((await operation.run({ noteId: note.shortId, markdown: "" }, userContext)).ok).toBeFalse();
    expect(preview).toHaveBeenCalledTimes(1);
    permission.mockResolvedValue("write");
    await operation.run({ noteId: note.shortId, markdown: "" }, userContext);
    expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ markdown: "" }));
    expect((await operation.run({ noteId: note.shortId }, resourceContext(["admin"]))).ok).toBeFalse();
    expect(preview).toHaveBeenCalledTimes(2);
  });

  test("preview bounds diagnostics without reporting truncated failures as valid", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    const preview = trackedSpy(spyOn(bookStore, "loadBookBlockPreview")).mockResolvedValue({
      kind: "ok",
      preview: {
        markdown: "",
        blocks: [],
        headings: [],
        diagnostics: Array.from({ length: 70 }, () => ({ line: 1, message: "x".repeat(1500) })),
      },
    });
    const operation = notebooksCapabilities.queries["note.preview"];
    const result = await operation.run({ noteId: note.shortId }, userContext);
    expect(result.ok).toBeTrue();
    if (result.ok) {
      expect(result.data.data.valid).toBeFalse();
      expect(result.data.data.diagnostics).toHaveLength(50);
      expect(result.data.data.diagnostics[0]!.message).toHaveLength(500);
      expect(result.data.data.diagnosticsTruncated).toBeTrue();
      expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    }
    preview.mockResolvedValue({ kind: "denied" });
    expect((await operation.run({ noteId: note.shortId, markdown: "" }, userContext)).ok).toBeFalse();
    preview.mockResolvedValue({ kind: "not_found" });
    expect((await operation.run({ noteId: note.shortId }, userContext)).ok).toBeFalse();
    expect(operation.input.safeParse({ noteId: note.shortId, markdown: "x".repeat(200_001) }).success).toBeFalse();
  });

  test("comment update and deletion use author-scoped services and explicit reviews", async () => {
    mockCommentAccess();
    const update = trackedSpy(spyOn(commentStore, "update")).mockResolvedValue({
      ok: true,
      data: { ...commentFixture(), content: "Corrected" },
    });
    const remove = trackedSpy(spyOn(commentStore, "remove")).mockResolvedValue({ ok: true, data: undefined });
    trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
    const input = { commentId: "mno345", content: "Corrected" };
    const edit = notebooksCapabilities.actions["comment.update"];
    const deletion = notebooksCapabilities.actions["comment.delete"];
    expect(edit.destructive).toBeFalse();
    expect(edit.idempotency).toBe("none");
    expect(deletion.destructive).toBeTrue();
    expect(deletion.idempotency).toBe("required");
    for (const operation of [edit, deletion]) {
      expect("approval" in operation).toBeFalse();
      const review = await operation.review(input, userContext);
      expect(review.ok).toBeTrue();
      if (review.ok) expect(CapabilityActionReviewSchema.safeParse(review.data).success).toBeTrue();
    }
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    const edited = await edit.run(input, userContext);
    const deleted = await deletion.run({ commentId: input.commentId }, userContext);
    expect(edited.ok).toBeTrue();
    expect(deleted.ok).toBeTrue();
    if (deleted.ok)
      expect(deleted.data.refs?.map(({ type, id }) => ({ type, id }))).toEqual([{ type: "notebooks.note", id: note.shortId }]);
    if (edited.ok) expect(capabilityResultSchema(edit.data).safeParse(edited.data).success).toBeTrue();
    if (deleted.ok) capabilityResultSchema(deletion.data).parse(deleted.data);
    expect(update).toHaveBeenCalledWith({ notebookId, noteId, commentId: input.commentId, authorUserId: userId, content: input.content });
    expect(remove).toHaveBeenCalledWith({ notebookId, noteId, commentId: input.commentId, authorUserId: userId });
  });

  test("comment mutations reject foreign, expired, inaccessible and service-account actors", async () => {
    const read = mockCommentAccess();
    const update = trackedSpy(spyOn(commentStore, "update"));
    const remove = trackedSpy(spyOn(commentStore, "remove"));
    const input = { commentId: "mno345", content: "Corrected" };
    for (const operation of [notebooksCapabilities.actions["comment.update"], notebooksCapabilities.actions["comment.delete"]]) {
      expect((await operation.run(input, resourceContext(["admin"]))).ok).toBeFalse();
      for (const comment of [
        { ...commentFixture(), authorUserId: serviceAccountId },
        { ...commentFixture(), createdAt },
      ]) {
        read.mockResolvedValue(comment);
        expect((await operation.review(input, userContext)).ok).toBeFalse();
        expect((await operation.run(input, userContext)).ok).toBeFalse();
      }
      read.mockResolvedValue(null);
      expect((await operation.run(input, userContext)).ok).toBeFalse();
    }
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  test("comment authorization is checked again after review and store refusals stay failures", async () => {
    const read = mockCommentAccess();
    trackedSpy(spyOn(audit, "recordResult")).mockImplementation(async ({ result }) => result);
    const update = trackedSpy(spyOn(commentStore, "update")).mockResolvedValue({
      ok: false,
      error: { status: 403, code: "FORBIDDEN", message: "Window expired" },
    });
    const remove = trackedSpy(spyOn(commentStore, "remove")).mockResolvedValue({
      ok: false,
      error: { status: 403, code: "FORBIDDEN", message: "Window expired" },
    });
    const input = { commentId: "mno345", content: "Corrected" };
    for (const operation of [notebooksCapabilities.actions["comment.update"], notebooksCapabilities.actions["comment.delete"]]) {
      read.mockResolvedValue(commentFixture());
      expect((await operation.review(input, userContext)).ok).toBeTrue();
      read.mockResolvedValue({ ...commentFixture(), createdAt });
      expect((await operation.run(input, userContext)).ok).toBeFalse();
      read.mockResolvedValue(commentFixture());
      const result = await operation.run(input, { ...userContext, locale: "de" });
      expect(result.ok).toBeFalse();
      if (!result.ok) expect(result.error.message).toContain("zehn Minuten");
    }
    expect(update).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  test("declares the complete bounded wiki surface", () => {
    expect(Object.keys(notebooksCapabilities.types).sort()).toEqual(["annotation", "comment", "note", "notebook"]);
    expect(Object.keys(notebooksCapabilities.queries).sort()).toEqual([
      "annotation.list",
      "annotation.read",
      "annotation.replies",
      "comment.browse",
      "comment.list",
      "comment.read",
      "note.children",
      "note.links",
      "note.preview",
      "note.read",
      "note.rows",
      "note.search",
      "note.tree",
      "notebook.activity",
      "notebook.browse",
      "notebook.containers",
      "notebook.list",
      "notebook.read",
      "notebook.search",
      "recent",
      "tag.list",
      "tag.notes",
      "template.list",
    ]);
    expect(Object.keys(notebooksCapabilities.actions).sort()).toEqual([
      "annotation.accept",
      "annotation.create",
      "annotation.delete",
      "annotation.edit",
      "annotation.reject",
      "annotation.reply",
      "annotation.resolve",
      "annotation.restore",
      "annotation.undo-accept",
      "comment.create",
      "comment.delete",
      "comment.update",
      "note.create",
      "note.edit",
      "note.move",
    ]);
    expect(
      Object.entries(notebooksCapabilities.actions)
        .filter(([, action]) => "review" in action && action.review)
        .map(([id]) => id)
        .sort(),
    ).toEqual([
      "annotation.accept",
      "annotation.create",
      "annotation.delete",
      "annotation.edit",
      "annotation.reject",
      "annotation.reply",
      "annotation.resolve",
      "annotation.restore",
      "annotation.undo-accept",
      "comment.create",
      "comment.delete",
      "comment.update",
      "note.create",
      "note.edit",
      "note.move",
    ]);
    expect(notebooksCapabilities.actions["comment.create"]).toMatchObject({
      destructive: false,
      openWorld: false,
      idempotency: "required",
    });
    expect(notebooksCapabilities.actions["note.edit"]).toMatchObject({
      destructive: false,
      openWorld: false,
      idempotency: "none",
    });
    expect(notebooksCapabilities.actions["note.move"]).toMatchObject({
      destructive: false,
      openWorld: false,
      idempotency: "none",
    });
    expect(
      Object.entries(notebooksCapabilities.queries)
        .filter(([, query]) => "universalSearch" in query && query.universalSearch)
        .map(([id]) => id)
        .sort(),
    ).toEqual(["note.search", "notebook.search"]);
    expect(notebooksCapabilities.queries["notebook.list"].description).toContain("Normal entry for notebook-scoped work");
    expect(notebooksCapabilities.queries["note.search"].description).toContain("Direct cross-notebook entry");
    expect(notebooksCapabilities.queries["note.tree"].description).toContain("use returned notebooks.note refs with note.read");
  });

  test("keeps write schemas strict and bounded", () => {
    expect(CommentCreateInputSchema.safeParse({ noteId: note.shortId, content: "A useful observation." }).success).toBeTrue();
    expect(CommentCreateInputSchema.safeParse({ noteId: note.shortId, content: "   " }).success).toBeFalse();
    expect(CommentCreateInputSchema.safeParse({ noteId: note.shortId, content: "x".repeat(5_001) }).success).toBeFalse();
    expect(CommentCreateInputSchema.safeParse({ noteId: note.shortId, content: "Comment", unexpected: true }).success).toBeFalse();
    expect(NoteCreateInputSchema.safeParse({ notebookId: notebook.shortId, content: "# Note", unexpected: true }).success).toBeFalse();
    expect(NoteEditInputSchema.safeParse({ noteId: note.shortId, operations: [] }).success).toBeFalse();
    expect(
      NoteEditInputSchema.safeParse({
        noteId: note.shortId,
        operations: [{ kind: "append", content: "x" }],
        ifContentHash: "not-a-hash",
      }).success,
    ).toBeFalse();
    const fragment = "x".repeat(10_000);
    const structuralEdit = {
      noteId: note.shortId,
      operations: Array.from({ length: 20 }, () => ({ kind: "append" as const, content: fragment })),
    };
    expect(NoteEditInputSchema.safeParse(structuralEdit).success).toBeTrue();
    expect(Buffer.byteLength(JSON.stringify({ input: structuralEdit }))).toBeLessThan(220_000);
    const fullReplacement = {
      noteId: note.shortId,
      operations: [{ kind: "set-content" as const, content: "x".repeat(200_000) }],
    };
    expect(NoteEditInputSchema.safeParse(fullReplacement).success).toBeTrue();
    expect(Buffer.byteLength(JSON.stringify({ input: fullReplacement }))).toBeLessThan(220_000);
    expect(
      NoteEditInputSchema.safeParse({ noteId: note.shortId, operations: [{ kind: "append", content: `${fragment}x` }] }).success,
    ).toBeFalse();
    expect(
      NoteEditInputSchema.safeParse({
        noteId: note.shortId,
        operations: [
          { kind: "set-content", content: "First" },
          { kind: "set-content", content: "Second" },
        ],
      }).success,
    ).toBeFalse();
    expect(
      NoteTreeDataSchema.safeParse([
        { id: note.shortId, parentId: null, title: "Note", position: 0, hasChildren: false, content: "hidden" },
      ]).success,
    ).toBeFalse();
  });

  test("accepts only short IDs at every capability boundary", () => {
    expect(NotebookReadInputSchema.safeParse({ id: notebook.shortId }).success).toBeTrue();
    expect(NoteReadInputSchema.safeParse({ id: note.shortId }).success).toBeTrue();
    expect(NotebookReadInputSchema.safeParse({ id: notebookId }).success).toBeFalse();
    expect(NoteReadInputSchema.safeParse({ id: noteId }).success).toBeFalse();
    expect(NoteTreeInputSchema.safeParse({ notebookId: notebook.shortId }).success).toBeTrue();
    expect(NoteTreeInputSchema.safeParse({ notebookId }).success).toBeFalse();
    expect(NoteLinksInputSchema.safeParse({ noteId: note.shortId }).success).toBeTrue();
    expect(NoteLinksInputSchema.safeParse({ noteId }).success).toBeFalse();
    expect(TagListInputSchema.safeParse({ notebookId: notebook.shortId }).success).toBeTrue();
    expect(TagListInputSchema.safeParse({ notebookId }).success).toBeFalse();
    expect(TagNotesInputSchema.safeParse({ notebookId: notebook.shortId, tag: "docs" }).success).toBeTrue();
    expect(TagNotesInputSchema.safeParse({ notebookId, tag: "docs" }).success).toBeFalse();
    expect(NoteCreateInputSchema.safeParse({ parentId: note.shortId }).success).toBeTrue();
    expect(NoteCreateInputSchema.safeParse({ notebookId, parentId: noteId }).success).toBeFalse();
    expect(NoteEditInputSchema.safeParse({ noteId: note.shortId, operations: [{ kind: "append", content: "x" }] }).success).toBeTrue();
    expect(NoteEditInputSchema.safeParse({ noteId, operations: [{ kind: "append", content: "x" }] }).success).toBeFalse();
    expect(NoteMoveInputSchema.safeParse({ noteId: note.shortId, parentId: null, position: 0 }).success).toBeTrue();
    expect(NoteMoveInputSchema.safeParse({ noteId, parentId: null, position: 0 }).success).toBeFalse();
    expect(CommentListInputSchema.safeParse({ noteId: note.shortId }).success).toBeTrue();
    expect(CommentListInputSchema.safeParse({ noteId }).success).toBeFalse();
    expect(CommentReadInputSchema.safeParse({ id: "mno345" }).success).toBeTrue();
    expect(CommentReadInputSchema.safeParse({ id: noteId }).success).toBeFalse();
    expect(CommentCreateInputSchema.safeParse({ noteId: note.shortId, content: "Comment" }).success).toBeTrue();
    expect(CommentCreateInputSchema.safeParse({ noteId, content: "Comment" }).success).toBeFalse();
  });

  test("accepts only opaque page and stable tree cursors", () => {
    const pageCursor = Buffer.from(JSON.stringify({ v: 1, page: 4 }), "utf8").toString("base64url");
    const treeCursor = Buffer.from(JSON.stringify({ v: 1, afterId: noteId }), "utf8").toString("base64url");
    expect(decodeNotebookCapabilityCursor(pageCursor)).toEqual({ ok: true, data: 4 });
    expect(decodeNotebookTreeCursor(treeCursor)).toEqual({ ok: true, data: noteId });
    expect(decodeNotebookCapabilityCursor("broken").ok).toBeFalse();
    expect(decodeNotebookTreeCursor(pageCursor).ok).toBeFalse();
    const unsafe = Buffer.from(JSON.stringify({ v: 1, page: 1e308 }), "utf8").toString("base64url");
    expect(decodeNotebookCapabilityCursor(unsafe).ok).toBeFalse();
  });

  test("reads bounded Markdown without exposing Yjs state", async () => {
    const getByShortId = trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const getCurrentWithContent = trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({
      ...note,
      yjsSnapshot: "private-snapshot",
      yjsRestoreRevision: "0",
      historyIncomplete: true,
    });

    const result = await notebooksCapabilities.queries["note.read"].run(
      { id: note.shortId, contentOffset: 0, contentLimit: 12 },
      userContext,
    );
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(getByShortId).toHaveBeenCalledWith({ shortId: note.shortId });
    expect(getCurrentWithContent).toHaveBeenCalledWith({ id: note.id });
    expect(result.data.refs).toEqual([
      {
        type: "notebooks.note",
        id: note.shortId,
        title: note.title,
        preview: notebook.name,
        icon: "ti ti-file-text",
        context: `Note in ${notebook.name}`,
      },
      {
        type: "notebooks.notebook",
        id: notebook.shortId,
        title: notebook.name,
        preview: notebook.description,
        icon: "ti ti-notebook",
      },
    ]);
    expect(result.data.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }]);
    expect(result.data.data.content).toBe("# Knowledge ");
    expect(result.data.data.historyIncomplete).toBeTrue();
    expect(result.data.data.contentComplete).toBeFalse();
    expect(result.data.data.nextContentOffset).toBe(12);
    expect(result.data.data.contentHash).toBe(noteContentHash(note.contentMd));
    expect(result.data.data.tags).toEqual(["docs"]);
    expect(result.data.summary).toBe("Read note “Knowledge index”.");
    expect(result.data.data).not.toHaveProperty("yjsSnapshot");
    expect(NoteDetailDataSchema.safeParse(result.data.data).success).toBeTrue();
    // The person's preview reads the whole note, not the model's window, and keeps the data block out.
    const view = bindView(result.data.view, result.data.data);
    validateBlocks(view.blocks, "preview", { appId: "notebooks", appPrefixes: ["/app/notebooks"], envelope: result.data });
    expect(view.blocks).toEqual([
      {
        kind: "Detail",
        title: "Note",
        items: [
          { label: "Notebook", value: notebook.name },
          { label: "Modified", value: expect.any(String) },
          { label: "Tags", value: "#docs" },
        ],
      },
      { kind: "Text", format: "markdown", text: "#docs\n\n@facts" },
    ]);
  });

  test("confines resource accounts and caps writes by scope", async () => {
    const getPermission = trackedSpy(spyOn(notebookStore, "getPermission"));
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue({
      ...notebook,
      id: otherNotebookId,
      shortId: otherNotebookShortId,
    });
    const outside = await notebooksCapabilities.queries["notebook.read"].run({ id: otherNotebookShortId }, resourceContext(["read"]));
    expect(outside.ok).toBeFalse();
    expect(getPermission).not.toHaveBeenCalled();

    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    getPermission.mockResolvedValue("admin");
    const editContent = trackedSpy(spyOn(noteStore, "editContent"));
    trackedSpy(spyOn(audit, "recordResult")).mockImplementation(async ({ result }) => result);
    const edit = await notebooksCapabilities.actions["note.edit"].run(
      { noteId: note.shortId, operations: [{ kind: "append", content: "Update" }] },
      resourceContext(["read"]),
    );
    expect(edit.ok).toBeFalse();
    expect(editContent).not.toHaveBeenCalled();
  });

  test("keeps universal-search refs readable without changing their short IDs", async () => {
    trackedSpy(spyOn(notebookStore, "listWithPermission")).mockResolvedValue({
      items: [{ ...notebook, permission: "read" }],
      total: 1,
    });
    const getByShortId = trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");

    const search = await notebooksCapabilities.queries["notebook.search"].run({ query: "Knowledge", limit: 10, tags: [] }, userContext);
    expect(search.ok).toBeTrue();
    if (!search.ok) return;
    const ref = search.data.data[0]?.ref;
    expect(ref).toEqual({ type: "notebooks.notebook", id: notebook.shortId });
    if (!ref) return;

    const read = await notebooksCapabilities.queries["notebook.read"].run({ id: ref.id }, userContext);
    expect(read.ok).toBeTrue();
    expect(getByShortId).toHaveBeenCalledWith({ shortId: ref.id });
    if (!read.ok) return;
    expect(read.data.summary).toBe("Read notebook “Knowledge”.");
    expect(read.data.refs).toEqual([
      {
        type: "notebooks.notebook",
        id: ref.id,
        title: notebook.name,
        preview: notebook.description,
        icon: "ti ti-notebook",
      },
    ]);
    expect(read.data.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}` }]);
  });

  test("publishes note short IDs from search and link results", async () => {
    trackedSpy(spyOn(noteSearch, "searchAcross")).mockResolvedValue({
      hits: [
        {
          note,
          notebook: { id: notebook.id, shortId: notebook.shortId, name: notebook.name, icon: notebook.icon },
          snippet: "Knowledge",
        },
      ],
      total: 1,
    });
    const search = await notebooksCapabilities.queries["note.search"].run({ query: "Knowledge", limit: 10, tags: [] }, userContext);
    expect(search.ok).toBeTrue();
    if (!search.ok) return;
    expect(search.data.data[0]?.ref).toEqual({ type: "notebooks.note", id: note.shortId });
    expect(search.data.data[0]?.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }]);

    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    trackedSpy(spyOn(noteLinks, "listNoteRelations")).mockResolvedValue([
      {
        direction: "outgoing",
        noteId: note.shortId,
        title: note.title,
        notebookId: notebook.shortId,
        notebookName: notebook.name,
        updatedAt: createdAt,
        icon: null,
      },
    ]);
    const links = await notebooksCapabilities.queries["note.links"].run({ noteId: note.shortId, direction: "all", limit: 25 }, userContext);
    expect(links.ok).toBeTrue();
    if (!links.ok) return;
    expect(links.data.refs).toEqual([
      { type: "notebooks.note", id: note.shortId, title: note.title, preview: notebook.name, icon: "ti ti-file-text" },
    ]);
    expect(links.data.data[0]?.ref).toEqual({ type: "notebooks.note", id: note.shortId });
    expect(links.data.data[0]?.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }]);
  });

  test("routes edits through the conflict-aware service and audits success", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    const afterHash = noteContentHash(`${note.contentMd}\nUpdate`);
    const editContent = trackedSpy(spyOn(noteStore, "editContent")).mockResolvedValue({
      ok: true,
      data: {
        note: { ...note, updatedAt: "2026-08-02T09:00:00.000Z" },
        content: `${note.contentMd}\nUpdate`,
        changed: true,
        beforeHash: noteContentHash(note.contentMd),
        afterHash,
        blocks: [],
      },
    });
    const record = trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);

    const result = await notebooksCapabilities.actions["note.edit"].run(
      { noteId: note.shortId, operations: [{ kind: "append", content: "Update" }], ifContentHash: noteContentHash(note.contentMd) },
      userContext,
    );
    expect(result.ok).toBeTrue();
    if (result.ok) {
      expect(result.data.summary).toBe(`Added 1 line to “${note.title}”.`);
      expect(capabilityResultSchema(notebooksCapabilities.actions["note.edit"].data).safeParse(result.data).success).toBeTrue();
      expect(result.data.refs).toEqual([
        { type: "notebooks.note", id: note.shortId, title: note.title, preview: notebook.name, icon: "ti ti-file-text" },
        {
          type: "notebooks.notebook",
          id: notebook.shortId,
          title: notebook.name,
          preview: notebook.description,
          icon: "ti ti-notebook",
        },
      ]);
    }
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "notebooks.capability.note.edit",
        requestId: userContext.requestId,
        metadata: { capability: "notebooks.note.edit", origin: userContext.origin },
      }),
    );
    expect(editContent).toHaveBeenCalledWith({
      noteId,
      data: {
        operations: [{ kind: "append", content: "Update" }],
        ifContentHash: noteContentHash(note.contentMd),
      },
      createdBy: userId,
      actor: { kind: "user", id: userId },
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: "notebooks.capability.note.edit" }));
  });

  test("adds comments as the user through the permission-aware service", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    const createdComment = {
      id: "66666666-6666-4666-8666-666666666666",
      shortId: "mno345",
      noteId,
      authorUserId: userId,
      authorDisplayName: user.displayName,
      authorAvatarHash: null,
      content: "A useful observation.",
      createdAt,
      updatedAt: createdAt,
      canEdit: true,
      canDelete: true,
    };
    const create = trackedSpy(spyOn(commentStore, "create")).mockResolvedValue({ ok: true, data: createdComment });
    const record = trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);

    const result = await notebooksCapabilities.actions["comment.create"].run(
      { noteId: note.shortId, content: createdComment.content },
      userContext,
    );

    expect(result.ok).toBeTrue();
    if (result.ok) {
      expect(result.data.summary).toBe(`Added a post to the page discussion of “${note.title}”.`);
      expect(capabilityResultSchema(notebooksCapabilities.actions["comment.create"].data).safeParse(result.data).success).toBeTrue();
      expect(result.data.data).toMatchObject({ id: createdComment.shortId, notebookId: notebook.shortId, noteId: note.shortId });
    }
    expect(create).toHaveBeenCalledWith({
      notebookId,
      noteId,
      authorUserId: userId,
      authorDisplayName: user.displayName,
      content: createdComment.content,
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ action: "notebooks.capability.comment.create" }));
  });

  test("summarizes note edits by their visible effect", () => {
    expect(noteEditCapabilitySummary([{ kind: "insert-after-line", line: 2, content: "First\nSecond" }], note.title, true)).toBe(
      `Inserted 2 lines in “${note.title}”.`,
    );
    expect(noteEditCapabilitySummary([{ kind: "append-block", name: "facts", content: "Updated" }], note.title, true)).toBe(
      `Updated @facts in “${note.title}”.`,
    );
    expect(noteEditCapabilitySummary([{ kind: "set-content", content: note.contentMd }], note.title, false)).toBe(
      `“${note.title}” was already up to date.`,
    );
  });

  test("normalizes tagged-note timestamps before validating the capability result", async () => {
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    trackedSpy(spyOn(noteTags, "listNotesForTag")).mockResolvedValue({
      items: [
        {
          id: noteId,
          shortId: note.shortId,
          title: note.title,
          preview: "Knowledge",
          updatedAt: new Date(createdAt) as unknown as string,
        },
      ],
      total: 1,
    });

    const result = await notebooksCapabilities.queries["tag.notes"].run(
      { notebookId: notebook.shortId, tag: "docs", limit: 25 },
      userContext,
    );
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data[0]?.updatedAt).toBe(createdAt);
    expect(result.data.data[0]?.ref).toEqual({ type: "notebooks.note", id: note.shortId });
    expect(result.data.refs).toEqual([
      { type: "notebooks.note", id: note.shortId, title: note.title, preview: "Knowledge", icon: "ti ti-file-text" },
    ]);
    expect(result.data.data[0]?.links).toEqual([{ rel: "open", href: `/app/notebooks/${notebook.shortId}/notes/${note.shortId}` }]);
    expect(TagNotesDataSchema.safeParse(result.data.data).success).toBeTrue();
  });

  test("reviews note edits with bounded targets and content previews", async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
    const review = notebooksCapabilities.actions["note.edit"].review;
    if (!review) throw new Error("Note edit review missing");

    const result = await review(
      {
        noteId: note.shortId,
        operations: [{ kind: "replace-block", name: "facts", type: "data", content: '{"ready":false}' }],
      },
      userContext,
    );
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.details).toEqual([
      {
        label: "Operation 1",
        value: 'Replace block @facts (data) with 15 characters.\n\n{"ready":false}',
        display: "block",
      },
    ]);
    expect(CapabilityActionReviewSchema.parse(result.data).approvalScope).toBe(`notebook:${notebook.shortId}`);
  });

  test("returns a valid notebook scope from every rememberable action review", async () => {
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");

    trackedSpy(spyOn(annotationStore, "authorize")).mockResolvedValue(ok({ note, canWrite: true, permissions: testPermissions(user.id) }));
    const results: CapabilityActionReviewResult[] = [
      await notebooksCapabilities.actions["annotation.create"].review!(
        { noteId: note.shortId, quote: "passage", body: "Review" },
        userContext,
      ),
      await notebooksCapabilities.actions["comment.create"].review!(
        { noteId: note.shortId, content: "A useful observation." },
        userContext,
      ),
      await notebooksCapabilities.actions["note.create"].review!({ parentId: note.shortId, content: "# New note" }, userContext),
      await notebooksCapabilities.actions["note.edit"].review!(
        { noteId: note.shortId, operations: [{ kind: "append", content: "Update" }] },
        userContext,
      ),
      await notebooksCapabilities.actions["note.move"].review!({ noteId: note.shortId, parentId: null, position: 1 }, userContext),
    ];

    expect(results).toHaveLength(
      compileCapabilityManifest("notebooks", notebooksCapabilities).actions.filter((action) => action.approval === "rememberable").length,
    );
    for (const [index, result] of results.entries()) {
      expect(result.ok).toBeTrue();
      if (!result.ok) continue;
      const value = CapabilityActionReviewDataSchema.parse(result.data);
      expect("sentence" in value ? value.scope : value.approvalScope).toBe(`notebook:${notebook.shortId}`);
      const parsed = CapabilityActionReviewDataSchema.safeParse(result.data);
      if (!parsed.success) throw new Error(`Review ${index} is invalid: ${JSON.stringify(parsed.error.issues)}`);
    }
  });
});

test("note search enforces the requested notebook and rejects inaccessible contexts before searching", async () => {
  const getNotebook = trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  const permission = trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
  const search = trackedSpy(spyOn(noteSearch, "searchAcross")).mockResolvedValue({ hits: [], total: 0 });
  const input = { query: "Knowledge", tags: [], limit: 10, scope: { type: "notebooks.notebook", id: notebook.shortId } };
  expect((await notebooksCapabilities.queries["note.search"].run(input, userContext)).ok).toBe(true);
  expect(search.mock.calls[0]?.[0].boundNotebookId).toBe(notebook.id);
  permission.mockResolvedValue("none");
  expect((await notebooksCapabilities.queries["note.search"].run(input, userContext)).ok).toBe(false);
  permission.mockResolvedValue("admin");
  getNotebook.mockResolvedValue({ ...notebook, id: otherNotebookId, shortId: otherNotebookShortId });
  expect(
    (
      await notebooksCapabilities.queries["note.search"].run(
        { ...input, scope: { ...input.scope, id: otherNotebookShortId } },
        resourceContext(["read"]),
      )
    ).ok,
  ).toBe(false);
  expect(search).toHaveBeenCalledTimes(1);
});

test("move capability resolves anchors and reviews placement with its effective parent", async () => {
  const parent = { ...note, id: "66666666-6666-4666-8666-666666666666", shortId: "par123", title: "Operations" };
  const anchor = { ...note, id: "77777777-7777-4777-8777-777777777777", shortId: "anc123", title: "Setup", parentId: parent.id };
  trackedSpy(spyOn(noteStore, "getByShortId")).mockImplementation(async ({ shortId }) =>
    shortId === anchor.shortId ? anchor : shortId === parent.shortId ? parent : note,
  );
  trackedSpy(spyOn(noteStore, "get")).mockResolvedValue(parent);
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
  trackedSpy(spyOn(noteStore, "resolveIdsToShortIds")).mockResolvedValue(new Map([[parent.id, parent.shortId]]));
  const move = trackedSpy(spyOn(noteStore, "move")).mockResolvedValue({ ok: true, data: { ...note, parentId: parent.id, position: 3 } });
  trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
  const operation = notebooksCapabilities.actions["note.move"];
  for (const locale of ["en", "de"]) {
    const context = { ...userContext, locale };
    const input = operation.input.parse({ noteId: note.shortId, after: anchor.shortId });
    const review = await operation.review!(input, context);
    expect(review.ok).toBe(true);
    if (review.ok)
      expect(review.data.details).toEqual(
        expect.arrayContaining([
          { label: locale === "de" ? "Neue übergeordnete Notiz" : "New parent", value: "Operations" },
          { label: locale === "de" ? "Neue Position" : "New position", value: locale === "de" ? "Nach „Setup“" : "After “Setup”" },
        ]),
      );
    const result = await operation.run(input, context);
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.data.summary).toBe(
        locale === "de"
          ? "„Knowledge index“ als 3. Notiz unter „Operations“ eingeordnet."
          : "Placed “Knowledge index” as the 3rd note under “Operations”.",
      );
    expect(move).toHaveBeenLastCalledWith({ id: note.id, parentId: undefined, placement: { after: anchor.id }, locale });
  }
  // The stored position counts from 1, so it reads as an ordinal, never as the 0-based input `position`.
  const { t } = notebookCapabilityMessages.resolve(["en"]);
  expect([1, 2, 11, 22, 103].map((n) => t.placedRoot({ title: "A", n }))).toEqual(
    ["1st", "2nd", "11th", "22nd", "103rd"].map((place) => `Placed “A” as the ${place} note in the notebook root.`),
  );
  const invalid = await operation.review!(
    operation.input.parse({ noteId: note.shortId, parentId: null, before: anchor.shortId }),
    userContext,
  );
  expect(invalid.ok).toBe(false);
});

test("move capability preserves parent-only messages and localizes placement reviews and results", async () => {
  trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
  const move = trackedSpy(spyOn(noteStore, "move")).mockResolvedValue({ ok: true, data: { ...note, position: 1 } });
  trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
  const operation = notebooksCapabilities.actions["note.move"];
  const onlyParent = operation.input.parse({ noteId: note.shortId, parentId: null });
  const result = await operation.run(onlyParent, userContext);
  expect(result.ok && result.data.summary).toBe("Moved “Knowledge index” to the notebook root.");
  expect(move).toHaveBeenLastCalledWith({ id: note.id, parentId: null, placement: undefined, locale: "en" });
  const parentReview = await operation.review!(onlyParent, userContext);
  if (parentReview.ok) expect(parentReview.data.details).toHaveLength(2);
  for (const position of [0, 99]) {
    const input = operation.input.parse({ noteId: note.shortId, position });
    const review = await operation.review!(input, { ...userContext, locale: "de" });
    expect(review.ok).toBe(true);
    if (review.ok) expect(review.data.details?.at(-1)?.value).toBe(String(position));
    const result = await operation.run(input, { ...userContext, locale: "de" });
    expect(result.ok && result.data.summary).toBe("„Knowledge index“ als 1. Notiz auf der obersten Ebene des Notizbuchs eingeordnet.");
  }
});

test("panel place refs select the owning app's public resource reader", () => {
  const manifest = compileCapabilityManifest("notebooks", notebooksCapabilities);
  const ref = { type: "notebooks.notebook", id: notebook.shortId };
  const reader = resolveCapabilityResourceReader(manifest, ref);
  expect(reader?.localId).toBe("notebook.read");
  expect(notebooksCapabilities.queries["notebook.read"].input.parse({ id: ref.id })).toEqual({ id: ref.id });
});

for (const [locale, prefix] of [
  ["en", "Note in"],
  ["de", "Notiz in"],
] as const) {
  test(`note reader returns its notebook context in ${locale}`, async () => {
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({
      ...note,
      contentMd: "Plan",
      yjsSnapshot: null,
      yjsRestoreRevision: "0",
    });
    const getNotebook = trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
    const operation = notebooksCapabilities.queries["note.read"];
    const read = async () => {
      const result = await operation.run(operation.input.parse({ id: note.shortId }), { ...userContext, locale });
      if (!result.ok) throw new Error("Expected note");
      expect(capabilityResultSchema(NoteDetailDataSchema).safeParse(result.data).success).toBeTrue();
      expect(result.data.data.container).toMatchObject({ ref: { type: "notebooks.notebook", id: notebook.shortId }, permission: "read" });
      const view = assertResourceView(result.data, { type: "notebooks.notebook", id: notebook.shortId });
      expect(view).toMatchObject({ title: note.title, permission: "read" });
      const ref = result.data.refs![0]!;
      if (ref.type !== "notebooks.note") throw new Error("Expected note reference");
      expect(view.context).toBe(ref.context);
      return ref;
    };
    expect(await read()).toMatchObject({ context: `${prefix} ${notebook.name}` });
    expect(await read()).not.toHaveProperty("status");
    getNotebook.mockResolvedValue({ ...notebook, name: "x".repeat(200) });
    expect((await read()).context).toHaveLength(200);
    getNotebook.mockResolvedValue({ ...notebook, name: "Team\nNotes" });
    expect((await read()).context).toBe(`${prefix} Team Notes`);
  });
}

test("the assistant reads the properties of a note by name and sets one by its name", async () => {
  const text = "@_properties\n:::data\nstatus: open\ndue: soon\n:::\n# Harbour\n";
  trackedSpy(spyOn(propertyStore, "listUnchecked")).mockResolvedValue([
    { key: "status", name: "State", kind: "text" },
    { key: "due", name: "Opens on", kind: "date" },
    { key: "price", name: "Budget", kind: "euro" },
  ]);
  trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
  trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({
    ...note,
    contentMd: text,
    yjsSnapshot: null,
    yjsRestoreRevision: "0",
  });
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
  const query = notebooksCapabilities.queries["note.read"];
  const read = await query.run(query.input.parse({ id: note.shortId }), userContext);
  if (!read.ok) throw new Error(read.error.message);
  expect(capabilityResultSchema(NoteDetailDataSchema).safeParse(read.data).success).toBeTrue();
  expect(read.data.data.content).toBe(text);
  expect(read.data.data.properties).toEqual([
    { key: "status", name: "State", kind: "text", value: "open", fits: true },
    { key: "due", name: "Opens on", kind: "date", value: "soon", fits: false },
    { key: "price", name: "Budget", kind: "euro", value: null, fits: true },
  ]);

  const edit = trackedSpy(spyOn(noteStore, "editContent")).mockResolvedValue({
    ok: true,
    data: { note, content: text, changed: true, beforeHash: noteContentHash(text), afterHash: noteContentHash(text), blocks: [] },
  });
  trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
  const action = notebooksCapabilities.actions["note.edit"];
  const set = (property: string, value: string | number | null) =>
    action.run(action.input.parse({ noteId: note.shortId, operations: [{ kind: "set-property", property, value }] }), userContext);
  expect((await set("budget", 12.5)).ok).toBeTrue();
  expect((await set("status", null)).ok).toBeTrue();
  expect(edit.mock.calls.map(([{ data }]) => data.operations)).toEqual([
    [{ kind: "set-property", property: "price", value: 12.5 }],
    [{ kind: "set-property", property: "status", value: null }],
  ]);
  // What the notebook does not have, or what does not fit, writes nothing.
  for (const refused of [await set("Mood", "good"), await set("Opens on", "2027-02-30")]) expect(refused.ok).toBeFalse();
  expect(edit).toHaveBeenCalledTimes(2);
});

test("the assistant reads the rows of a database in parts, and only where it may read", async () => {
  const properties = [
    { key: "status", name: "State", kind: "text" as const },
    { key: "price", name: "Budget", kind: "euro" as const },
  ];
  const rows = [
    { id: "boat01", title: "Boat", icon: null, locked: false, values: [{ key: "price", value: 12.5 }] },
    { id: "sail01", title: "Sail", icon: null, locked: true, values: [] },
  ];
  const read = trackedSpy(spyOn(databaseStore, "readUnchecked")).mockImplementation(async (_, { offset = 0, limit = 100 }) => ({
    title: note.title,
    properties,
    rows: rows.slice(offset, offset + limit),
    total: rows.length,
    offset,
  }));
  trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
  const permission = trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
  const query = notebooksCapabilities.queries["note.rows"];
  const ask = (cursor?: string) => query.run(query.input.parse({ noteId: note.shortId, limit: 1, cursor }), userContext);
  const first = await ask();
  if (!first.ok) throw new Error(first.error.message);
  expect(capabilityResultSchema(query.data).safeParse(first.data).success).toBeTrue();
  expect(first.data.data).toMatchObject([
    { noteId: "boat01", title: "Boat", locked: false, properties: [{ key: "price", name: "Budget", value: 12.5 }] },
  ]);
  const { page } = first.data;
  if (!page?.hasMore) throw new Error("Expected a second page");
  const second = await ask(page.nextCursor);
  if (!second.ok) throw new Error(second.error.message);
  expect(second.data.data).toMatchObject([{ noteId: "sail01", title: "Sail", locked: true, properties: [] }]);
  expect(second.data.page?.hasMore ?? false).toBeFalse();
  expect(read.mock.calls.map(([id, { notes }]) => [id, notes])).toEqual([
    [notebook.id, { below: note.id }],
    [notebook.id, { below: note.id }],
  ]);

  permission.mockResolvedValue("none");
  expect((await ask()).ok).toBeFalse();
  expect(read).toHaveBeenCalledTimes(2);
});

test("notebook.activity bounds escaped actor labels and resumes without dropping bucket positions", async () => {
  trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 1),
    cursor: `position-${index + 1}`,
    notebook: { id: notebookId, shortId: notebook.shortId, name: notebook.name, icon: null },
    note: { id: noteId, shortId: note.shortId, title: note.title },
    noteVersionId: null,
    actor: { kind: "user" as const, id: serviceAccountId, displayName: "\u0001".repeat(5000), avatarHash: null },
    action: "note.edited",
    metadata: {},
    occurrenceCount: 1,
    createdAt,
    lastOccurredAt: createdAt,
  }));
  trackedSpy(spyOn(activity, "list")).mockImplementation(async (input) => {
    const offset = input.cursor ? Number(input.cursor.replace("position-", "")) : 0;
    return { items: rows.slice(offset), nextCursor: null };
  });
  const operation = notebooksCapabilities.queries["notebook.activity"];
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await operation.run(operation.input.parse({ notebook: notebook.shortId, limit: 100, cursor }), userContext);
    if (!result.ok) throw new Error("Expected an activity page");
    expect(notebookEnvelopeBytes(result.data)).toBeLessThanOrEqual(256 * 1024 - 1024);
    expect(capabilityResultSchema(operation.data).safeParse(result.data).success).toBeTrue();
    ids.push(...result.data.data.map((row) => row.id));
    cursor = result.data.page?.hasMore ? result.data.page.nextCursor : undefined;
    if (ids.length > rows.length) throw new Error("Activity cursor repeated a page");
  } while (cursor);
  expect(ids).toEqual(rows.map((row) => row.id));
});

test("notebook.activity stops before listing when the owning reader denies the container", async () => {
  trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("none");
  const list = trackedSpy(spyOn(activity, "list")).mockResolvedValue({ items: [], nextCursor: null });
  const operation = notebooksCapabilities.queries["notebook.activity"];
  const result = await operation.run(operation.input.parse({ notebook: notebook.shortId }), userContext);
  expect(result.ok).toBeFalse();
  if (!result.ok) expect(result.error.status).toBe(404);
  expect(list).not.toHaveBeenCalled();
});

test("declares compatible discussions and standard reader views", () => {
  const manifest = compileCapabilityManifest("notebooks", notebooksCapabilities);
  expect(discussionsIssues(manifest)).toEqual([]);
  for (const type of ["notebook", "note"]) expect(typeViewIssues(manifest, type)).toEqual([]);
  expect(manifest.discussions).toEqual({ item: "note", containers: "notebook.containers", activity: "notebook.activity" });
  expect(manifest.resourceTypes).toContainEqual({ type: "notebook", view: true, readable: true });
  expect(manifest.resourceTypes).toContainEqual({ type: "note", container: "notebook", view: true, readable: true });
});

for (const permission of ["read", "write", "admin", "none"] as const) {
  test(`standard notebook and note views authorize ${permission} access`, async () => {
    trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
    trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue(permission);
    trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
    trackedSpy(spyOn(noteStore, "getCurrentWithContent")).mockResolvedValue({ ...note, yjsSnapshot: null, yjsRestoreRevision: "0" });
    const container = await notebooksCapabilities.queries["notebook.read"].run({ id: notebook.shortId }, { ...userContext, locale: "de" });
    const operation = notebooksCapabilities.queries["note.read"];
    const item = await operation.run(operation.input.parse({ id: note.shortId }), userContext);
    expect(container.ok).toBe(permission !== "none");
    expect(item.ok).toBe(permission !== "none");
    if (permission === "none") return;
    if (container.ok) expect(assertResourceView(container.data)).toEqual({ title: notebook.name, context: "Notizbuch", permission });
    if (item.ok) expect(assertResourceView(item.data, { type: "notebooks.notebook", id: notebook.shortId }).permission).toBe(permission);
  });
}

test("activity accepts the shared container and published notebook alias and rejects ambiguity", async () => {
  trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("read");
  const list = trackedSpy(spyOn(activity, "list")).mockResolvedValue({ items: [], nextCursor: null });
  const operation = notebooksCapabilities.queries["notebook.activity"];
  for (const input of [
    { notebook: notebook.shortId },
    { container: notebook.shortId },
    { container: notebook.shortId, notebook: notebook.shortId },
  ]) {
    const result = await operation.run(operation.input.parse({ ...input, timeZone: "Europe/Berlin" }), userContext);
    expect(result.ok && result.data.data).toEqual([]);
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ notebookId }));
  }
  expect(operation.input.safeParse({}).success).toBeFalse();
  expect(operation.input.safeParse({ container: "other1", notebook: notebook.shortId }).success).toBeFalse();
});

test("discussion containers preserve authorized list pagination", async () => {
  trackedSpy(spyOn(notebookStore, "listWithPermission")).mockResolvedValue({ items: [{ ...notebook, permission: "read" }], total: 2 });
  const operation = notebooksCapabilities.queries["notebook.containers"];
  const first = await operation.run(operation.input.parse({ query: "Knowledge", limit: 1 }), userContext);
  if (!first.ok) throw new Error("Expected containers");
  expect(operation.data.safeParse(first.data.data).success).toBeTrue();
  expect(first.data.data).toEqual({
    items: [{ ref: { type: "notebooks.notebook", id: notebook.shortId }, title: notebook.name }],
    next: expect.any(String),
  });
  if (!first.data.data.next) throw new Error("Expected a continuation cursor");
  expect(first.data.page).toEqual({ hasMore: true, nextCursor: first.data.data.next });
  assertDiscussionContainersPage(first.data);
  const last = await operation.run(operation.input.parse({ limit: 1, cursor: first.data.data.next }), userContext);
  if (!last.ok) throw new Error("Expected containers");
  expect(last.data.data.next).toBeNull();
  expect(last.data.page).toEqual({ hasMore: false });
  assertDiscussionContainersPage(last.data);
});

test("notebook targets reject a note, parent or annotation from another notebook in review and execution", async () => {
  const foreignNotebook = { ...notebook, id: otherNotebookId, shortId: otherNotebookShortId };
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(foreignNotebook);
  trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
  trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue({ ...note, notebookId: otherNotebookId });
  const edit = trackedSpy(spyOn(noteStore, "editContent"));
  const create = trackedSpy(spyOn(noteStore, "create"));
  const context: CapabilityExecutionContext = {
    ...userContext,
    target: { type: "notebooks.notebook", id: notebook.shortId },
    idempotencyKey: "target-check",
  };
  const calls: { action: CapabilityActionDefinition; input: unknown }[] = [
    {
      action: notebooksCapabilities.actions["note.edit"],
      input: { noteId: note.shortId, operations: [{ kind: "append" as const, content: "Changed" }] },
    },
    { action: notebooksCapabilities.actions["note.create"], input: { parentId: note.shortId, content: "Child" } },
    { action: notebooksCapabilities.actions["annotation.create"], input: { noteId: note.shortId, quote: "passage", body: "Review" } },
  ];
  for (const { action, input } of calls) {
    expect(await action.review!(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await action.run(input, context)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  }
  expect(edit).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

test("note.create starts from a page template only for writers, with the caller filled in", async () => {
  setSystemTime(new Date("2026-11-05T10:00:00.000Z"));
  const byShortId = trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  const permission = trackedSpy(spyOn(cloudServer, "getEffectivePermissions")).mockResolvedValue(["read", "read"]);
  trackedSpy(spyOn(noteStore, "defaultDateConfig")).mockResolvedValue({ timeZone: "UTC", locale: "en", firstDayOfWeek: 1 });
  const create = trackedSpy(spyOn(noteStore, "create")).mockResolvedValue({ ok: true, data: note });
  trackedSpy(spyOn(audit, "recordResultAfterSideEffect")).mockImplementation(async ({ result }) => result);
  trackedSpy(spyOn(audit, "recordResult")).mockImplementation(async ({ result }) => result);
  const operation = notebooksCapabilities.actions["note.create"];
  const input = operation.input.parse({ templateId: "meeting-notes" });

  expect((await operation.run(input, userContext)).ok).toBe(false);
  expect(create).not.toHaveBeenCalled();

  permission.mockResolvedValue(["write", "write"]);
  const review = await operation.review!(input, userContext);
  expect(review.ok).toBe(true);
  if (review.ok) {
    const parsed = CapabilityActionCallReviewSchema.parse(review.data);
    // The template's text is not the person's, so this call asks in every chat, also with a remembered approval.
    expect(parsed.ask).toBe("app_asks");
    // The facts name the template; the whole filled-in text follows as Markdown, with no technical lines.
    const [facts, body] = parsed.view?.blocks ?? [];
    expect(facts?.kind).toBe("Detail");
    if (facts?.kind === "Detail") expect(facts.items).toContainEqual({ label: "Template", value: "Meeting notes" });
    expect(body).toMatchObject({ kind: "Text", format: "markdown" });
    if (body?.kind === "Text") {
      expect(body.text).toStartWith("# Meeting ");
      expect(body.text).not.toMatch(/checksum|characters/i);
    }
  }
  expect((await operation.run(input, userContext)).ok).toBe(true);
  const content = create.mock.calls[0]![0].data.contentMd ?? "";
  expect(content).toStartWith("# Meeting ");
  expect(content).toContain("**Notes by:** Notebook User");
  expect(content).not.toContain("{{");
  expect(operation.input.safeParse({ templateId: "meeting-notes", content: "# X" }).success).toBe(false);
  // The notebook comes from the Action's target, never from the input.
  expect(byShortId).toHaveBeenCalledWith(expect.objectContaining({ shortId: "abc123" }));
});

test("shared creation reviews keep complete text, notebook scope and current write checks", async () => {
  trackedSpy(spyOn(notebookStore, "get")).mockResolvedValue(notebook);
  trackedSpy(spyOn(notebookStore, "getByShortId")).mockResolvedValue(notebook);
  trackedSpy(spyOn(noteStore, "getByShortId")).mockResolvedValue(note);
  const permission = trackedSpy(spyOn(notebookStore, "getPermission")).mockResolvedValue("write");
  const content = "full proposal ".repeat(1000);
  for (const locale of ["en", "de"]) {
    for (const [operation, input, text] of [
      [notebooksCapabilities.actions["note.create"], { content }, content],
      [notebooksCapabilities.actions["comment.create"], { noteId: note.shortId, content: "Complete comment" }, "Complete comment"],
    ] as const) {
      const result = await operation.review(operation.input.parse(input), {
        ...userContext,
        locale,
        target: { type: "notebooks.notebook", id: notebook.shortId },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      assertCapabilityReview(result.data, {
        policy: { silent: "shared" },
        approval: "rememberable",
        locales: ["en", "de"],
        queries: [],
        validateQueryInput: () => false,
      });
      const review = CapabilityActionCallReviewSchema.parse(result.data);
      expect(review.locale).toBe(locale);
      expect(review.scope).toBe(`notebook:${notebook.shortId}`);
      expect(review.ask).toBeUndefined();
      expect(review.view?.blocks[0]?.kind).toBe("Detail");
      const body = review.view?.blocks.at(-1);
      expect(body).toMatchObject({ kind: "Text", format: "markdown" });
      if (body?.kind === "Text") expect(body.text).toContain(text);
    }
  }
  permission.mockResolvedValue("read");
  expect(
    (
      await notebooksCapabilities.actions["note.create"].review(
        { content },
        { ...userContext, target: { type: "notebooks.notebook", id: notebook.shortId } },
      )
    ).ok,
  ).toBe(false);
  expect(
    (
      await notebooksCapabilities.actions["comment.create"].review(
        { noteId: note.shortId, content: "Comment" },
        { ...userContext, target: { type: "notebooks.notebook", id: notebook.shortId } },
      )
    ).ok,
  ).toBe(false);
});

test("every Query people see says in English and German what it did once it finished", async () => {
  const { notebooksCapabilityPresentation } = await import("./capability-presentation");
  const visible = Object.entries(notebooksCapabilities.queries).filter(([, query]) => !("appOnly" in query && query.appOnly));
  const queries = notebooksCapabilityPresentation.translations.de?.queries ?? {};
  const missing = visible.flatMap(([id]) => {
    const english = notebooksCapabilityPresentation.doneTitles?.[id];
    const german = (queries as Record<string, { doneTitle?: string }>)[id]?.doneTitle;
    return english && german ? [] : [id];
  });
  expect(missing).toEqual([]);
});
