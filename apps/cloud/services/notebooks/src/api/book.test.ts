import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { User } from "@k2b/cloud/contracts";
import type { ServiceAccount } from "@k2b/cloud/services";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { decodeNotePdfOmissions, NOTE_PDF_OMISSIONS_HEADER, type NotePdfOmission } from "../lib/pdf-omissions";
import type { Notebook } from "../service/notebooks";

// Isolate import-time middleware spies while exercising the actual auth,
// validators, permission checks, status mapping and response headers.
if (process.env.NOTEBOOKS_BOOK_API_TEST !== "1") {
  test("Book refresh and block preview API contract", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, NOTEBOOKS_BOOK_API_TEST: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  }, 30_000);
} else {
  await import("../frontend/[id]/_components/detail/ssr-test-plugin");
  useUnitClients();
  const server = await import("@k2b/cloud/server");
  const { oauthTokens, settings } = await import("@k2b/cloud/services");
  const pdfService = await import("@k2b/cloud/services/pdf");
  const { GotenbergRenderError } = pdfService;
  const rateLimit = spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
  const { notebooksService } = await import("../service");
  const book = await import("../service/book");
  const notePdf = await import("../service/note-pdf");
  const routes = await import("../service/book-route");
  const { default: app } = await import("./index");

  const user: User = {
    id: "11111111-1111-4111-8111-111111111111",
    uid: "book-api-test",
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Book",
    sn: "Reader",
    displayName: "Book Reader",
    mail: "book@example.test",
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  const notebook: Notebook = {
    id: "22222222-2222-4222-8222-222222222222",
    shortId: "book01",
    name: "Handbook",
    description: null,
    icon: null,
    homepageNoteId: null,
    homepageNoteShortId: null,
    defaultPresentationMode: "write",
    noteDeletePermission: "write",
    defaultNoteTitleTemplate: "Untitled",
    createdBy: user.id,
    createdAt: "2026-09-03T10:00:00Z",
    updatedAt: "2026-09-03T10:00:00Z",
  };
  const printBot: ServiceAccount = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Print bot",
    kind: "resource_bound",
    status: "active",
    delegatedUserId: null,
    appId: "notebooks",
    resourceType: "notebook",
    resourceId: notebook.id,
    createdBy: user.id,
    createdAt: "2026-09-03T10:00:00Z",
  };
  const snapshot = {
    href: "/app/notebooks/book01/notes/note01?mode=book",
    html: "<h1>Welcome</h1>",
    title: "Welcome",
    notebookName: "Handbook",
    selectedNoteId: "note01",
    hasNotes: false,
    tags: [],
    canWrite: false,
    locked: false,
    historyIncomplete: false,
    cursor: "1-0",
    head: null,
  };
  const token = spyOn(oauthTokens, "verifyAccessToken");
  const getNotebook = spyOn(notebooksService.notebook, "getByShortId");
  const permission = spyOn(server, "getEffectivePermissions");
  const loadRoute = spyOn(routes, "loadBookRoute");
  const loadPreview = spyOn(book, "loadBookBlockPreview");
  const getNote = spyOn(notebooksService.note, "getByShortId");
  const renderPdf = spyOn(notePdf, "renderNotePdf");
  const listProperties = spyOn(notebooksService.property, "list");
  const gotenbergConfig = { url: "http://gotenberg.invalid", timeoutMs: 10_000, maxHtmlBytes: 1_048_576, maxPdfBytes: 10_485_760 };
  const getGotenbergConfig = spyOn(pdfService, "getGotenbergConfig");
  const getSetting = spyOn(settings, "get");
  const headers = { authorization: "Bearer book-api-test", "content-type": "application/json", "x-cloud-locale": "de" };
  const refresh = (href = snapshot.href) => app.request(`/book01/book?${new URLSearchParams({ href })}`, { headers });
  const preview = (body: unknown = {}) =>
    app.request("/book01/notes/note01/block-preview", { method: "POST", headers, body: JSON.stringify(body) });
  const pdf = (body: unknown) => app.request("/book01/notes/note01/pdf", { method: "POST", headers, body: JSON.stringify(body) });

  beforeEach(() => {
    token.mockReset().mockResolvedValue({ kind: "user", payload: {}, user, scopes: ["read"] });
    getNotebook.mockReset().mockResolvedValue(notebook);
    permission.mockReset().mockResolvedValue(["read", "read"]);
    loadRoute.mockReset().mockResolvedValue({ kind: "ok", snapshot });
    loadPreview.mockReset().mockResolvedValue({
      kind: "ok",
      preview: { markdown: "# Welcome", blocks: [], headings: [{ id: "heading-welcome", line: 1 }], diagnostics: [] },
    });
    getNote.mockReset().mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      shortId: "note01",
      notebookId: notebook.id,
      parentId: null,
      title: "Trip plan",
      position: 0,
      hasChildren: false,
      yjsSnapshotAt: null,
      historyIncomplete: false,
      contentMd: null,
      createdBy: user.id,
      createdAt: "2026-09-03T10:00:00Z",
      updatedAt: "2026-09-03T10:00:00Z",
      lockedAt: null,
    });
    renderPdf.mockReset().mockResolvedValue({ pdf: new TextEncoder().encode("%PDF-test"), contentType: "application/pdf", omissions: [] });
    listProperties.mockReset().mockResolvedValue({ ok: true, data: [{ key: "due", name: "Due", kind: "date" }] });
    getGotenbergConfig.mockReset().mockResolvedValue(gotenbergConfig);
    getSetting
      .mockReset()
      .mockImplementation((async (key: string) =>
        key === "notebooks.max_attachment_size_mb" ? 10 : key === "app.url" ? "public.example.test:8443/app/" : undefined) as never);
  });
  afterAll(() => {
    for (const spy of [
      token,
      getNotebook,
      permission,
      loadRoute,
      loadPreview,
      getNote,
      renderPdf,
      listProperties,
      getGotenbergConfig,
      getSetting,
      rateLimit,
    ])
      spy.mockRestore();
  });

  test("the notes table checks access again for every page and takes the favorite scope from the actor", async () => {
    const page = spyOn(notebooksService.pages, "next").mockResolvedValue({ items: [], hasMore: false });
    const favorites = spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]);
    try {
      const load = (number: number) =>
        app.request("/book01/note-list?sort=editor&direction=asc&q=plan&favorite=no&tag=team&page=" + number, { headers });
      expect((await load(0)).status).toBe(400);
      expect((await load(2001)).status).toBe(400);
      const response = await load(2);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ items: [], page: 2, hasMore: false });
      expect(page).toHaveBeenCalledWith({
        notebookId: notebook.id,
        userId: user.id,
        sort: "editor",
        direction: "asc",
        search: "plan",
        favorite: false,
        tag: "team",
        offset: 50,
        limit: 50,
      });
      expect(favorites).not.toHaveBeenCalled();
      permission.mockResolvedValue(["none", "none"]);
      expect((await load(3)).status).toBe(403);
      expect(page).toHaveBeenCalledTimes(1);
    } finally {
      favorites.mockRestore();
      page.mockRestore();
    }
  });

  describe("Book HTTP boundary", () => {
    test("a request body cannot grant the trusted admin override", async () => {
      permission.mockResolvedValue(["none", "none"]);
      const response = await preview({ markdown: "# Private", bypassAccess: true });
      expect([400, 403]).toContain(response.status);
      expect(loadPreview).not.toHaveBeenCalled();
    });

    test("derives the platform-admin override from the authenticated actor", async () => {
      token.mockResolvedValue({ kind: "user", payload: {}, user: { ...user, roles: ["admin"] }, scopes: ["read"] });
      permission.mockResolvedValue(["none", "none"]);
      expect((await refresh()).status).toBe(200);
      expect(loadRoute.mock.calls[0]?.[0].bypassAccess).toBe(true);
      expect((await preview({ markdown: "# Draft" })).status).toBe(403);
      expect(loadPreview).not.toHaveBeenCalled();
      token.mockResolvedValue({ kind: "user", payload: {}, user: { ...user, roles: ["admin"] }, scopes: ["read", "write"] });
      expect((await preview({ markdown: "# Draft" })).status).toBe(200);
      expect(loadPreview.mock.calls[0]?.[0].bypassAccess).toBe(true);
    });

    test("serves read snapshots privately with request locale and public notebook resolution", async () => {
      const response = await refresh();
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toEqual(snapshot);
      expect(loadRoute).toHaveBeenCalledWith(
        expect.objectContaining({
          notebookId: notebook.id,
          notebookShortId: notebook.shortId,
          userId: user.id,
          locale: "de",
          href: snapshot.href,
        }),
      );
    });

    test("denies both endpoints before service rendering when notebook access is absent", async () => {
      permission.mockResolvedValue(["none", "none"]);
      expect((await refresh()).status).toBe(403);
      expect((await preview()).status).toBe(403);
      expect(loadRoute).not.toHaveBeenCalled();
      expect(loadPreview).not.toHaveBeenCalled();
    });

    test("read grants can preview saved content but cannot submit any draft", async () => {
      const saved = await preview();
      expect(saved.status).toBe(200);
      expect(saved.headers.get("Cache-Control")).toBe("private, no-store");
      expect(loadPreview).toHaveBeenCalledWith({
        permissions: expect.objectContaining({ context: expect.anything() }),
        bypassAccess: false,
        notebookId: notebook.id,
        notebookShortId: "book01",
        noteShortId: "note01",
        userId: user.id,
        locale: "de",
        geoCaller: {
          authorization: headers.authorization,
          cookie: undefined,
          locale: "de",
          signal: expect.any(AbortSignal),
        },
        pages: new Map(),
      });
      loadPreview.mockClear();
      expect((await preview({ markdown: "# Draft" })).status).toBe(403);
      expect((await preview({ markdown: "" })).status).toBe(403);
      expect(loadPreview).not.toHaveBeenCalled();
    });

    test("a writer with a read-only credential can preview saved content but cannot submit a draft", async () => {
      permission.mockResolvedValue(["write", "write"]);
      expect((await preview()).status).toBe(200);
      loadPreview.mockClear();
      expect((await preview({ markdown: "# Draft" })).status).toBe(403);
      expect((await preview({ markdown: "" })).status).toBe(403);
      expect(loadPreview).not.toHaveBeenCalled();
    });

    test("notebook scopes apply to both request and transaction reads", async () => {
      const { sql } = await import("@k2b/cloud");
      const { notebookPermissions } = await import("../permissions");
      permission.mockResolvedValue(["admin", "admin"]);
      for (const [scope, expected] of [
        ["notebooks:read", "read"],
        ["mail:read", "none"],
      ] as const) {
        const permissions = notebookPermissions({
          actor: { kind: "service_account", serviceAccount: printBot, delegatedUser: null, scopes: [scope], credentialId: "print-key" },
          accessSubject: { type: "service_account", serviceAccountId: printBot.id },
          credentialKind: "api_key",
          scopes: [scope],
        });
        for (const context of [permissions.context, permissions.forExecutor(sql)]) {
          expect(await context.level(permissions.rule, notebook.id)).toBe(expected);
          expect((await context.require(permissions.rule, notebook.id, "read")).ok).toBe(expected === "read");
          expect((await context.require(permissions.rule, notebook.id, "write")).ok).toBe(false);
        }
      }
    });

    test("write grants submit drafts; locked or vanished notes map to 403 and 404", async () => {
      token.mockResolvedValue({ kind: "user", payload: {}, user, scopes: ["read", "write"] });
      permission.mockResolvedValue(["write", "write"]);
      expect((await preview({ markdown: "# Draft" })).status).toBe(200);
      expect(loadPreview).toHaveBeenCalledWith(expect.objectContaining({ markdown: "# Draft", locale: "de" }));
      loadPreview.mockResolvedValue({ kind: "denied" });
      expect((await preview({ markdown: "# Draft" })).status).toBe(403);
      loadPreview.mockResolvedValue({ kind: "not_found" });
      expect((await preview({ markdown: "# Draft" })).status).toBe(404);
    });

    test("malformed and oversized input is rejected before rendering", async () => {
      permission.mockResolvedValue(["write", "write"]);
      for (const body of [{ markdown: null }, { markdown: 3 }, { content: "unknown field" }])
        expect((await preview(body)).status).toBe(400);
      expect((await preview({ markdown: "x".repeat(8_000_001) })).status).toBe(413);
      expect(loadPreview).not.toHaveBeenCalled();
      expect((await app.request("/book01/book", { headers })).status).toBe(400);
      expect(loadRoute).not.toHaveBeenCalled();
    });

    test("PDF export renders the note like the reader for the requesting user", async () => {
      const markdown = "# Trip plan\n\n:::info\nPack the tent.\n:::";
      const response = await pdf({ markdown, templateId: "report" });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/pdf");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(renderPdf).toHaveBeenCalledWith(
        {
          properties: [{ key: "due", name: "Due", kind: "date" }],
          markdown,
          publicOrigin: "https://public.example.test:8443",
          title: "Trip plan",
          templateId: "report",
          customCss: undefined,
          notebookId: notebook.id,
          notebookShortId: "book01",
          noteId: "33333333-3333-4333-8333-333333333333",
          noteShortId: "note01",
          userId: user.id,
          serviceAccountId: null,
          boundNotebookId: null,
          bypassAccess: false,
          locale: "de",
          nameOf: expect.any(Function),
          facts: new Map(),
        },
        // The route passes the live budget, the attachment limit, and the caller's abort signal.
        { config: gotenbergConfig, maxAttachmentBytes: 10 * 1024 * 1024, signal: expect.any(AbortSignal) },
      );

      permission.mockResolvedValue(["none", "none"]);
      expect((await pdf({ markdown })).status).toBe(403);
      expect(renderPdf).toHaveBeenCalledTimes(1);
    });

    test("PDF export carries typed omissions only when content is omitted", async () => {
      const omissions: NotePdfOmission[] = [
        { code: "not_rendered", kind: "image", label: "Karte 😀" },
        { code: "invalid_block", kind: "query", label: "Zeile 3" },
      ];
      renderPdf.mockResolvedValueOnce({ pdf: new TextEncoder().encode("%PDF-test"), contentType: "application/pdf", omissions });
      const response = await pdf({ markdown: "# Trip plan" });
      expect(response.status).toBe(200);
      expect(decodeNotePdfOmissions(response.headers.get(NOTE_PDF_OMISSIONS_HEADER))).toEqual({ items: omissions, more: 0 });
      expect(await response.text()).toBe("%PDF-test");
      const clean = await pdf({ markdown: "# Clean" });
      expect(clean.status).toBe(200);
      expect(clean.headers.has(NOTE_PDF_OMISSIONS_HEADER)).toBe(false);
    });

    test("PDF export resolves queries for a notebook-bound API token as that service account", async () => {
      token.mockResolvedValue({
        kind: "service_account",
        payload: {},
        oauthClientId: "notebook-print-client",
        serviceAccount: printBot,
        delegatedUser: null,
        scopes: ["read"],
      });
      const markdown = ":::query\nsource: notes\n:::";
      expect((await pdf({ markdown })).status).toBe(200);
      expect(renderPdf).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, serviceAccountId: printBot.id, boundNotebookId: notebook.id, bypassAccess: false }),
        expect.anything(),
      );
    });

    test("PDF export reports shared renderer saturation as busy", async () => {
      renderPdf.mockRejectedValueOnce(new GotenbergRenderError("busy", "busy"));
      const response = await pdf({ markdown: "hello" });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { message: string }).message).toBeTruthy();
    });

    test("PDF export names a note that renders beyond the PDF budget", async () => {
      for (const code of ["html_too_large", "pdf_too_large"] as const) {
        renderPdf.mockRejectedValueOnce(new GotenbergRenderError(code, "Budget exceeded."));
        const response = await pdf({ markdown: "$$x^2$$" });
        expect(response.status).toBe(413);
        expect(((await response.json()) as { message: string }).message).toBe(
          "Die Notiz ist zu groß für ein PDF. Teile sie in kleinere Notizen auf und versuche es erneut.",
        );
      }
    });

    test("refresh invalid and unavailable results map to stable HTTP statuses", async () => {
      for (const [kind, status] of [
        ["invalid", 400],
        ["not_found", 404],
        ["denied", 403],
      ] as const) {
        loadRoute.mockResolvedValue({ kind });
        expect((await refresh()).status).toBe(status);
      }
    });
  });
}
