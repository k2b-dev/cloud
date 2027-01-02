import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as cloudAi from "@k2b/cloud/ai";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as server from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { serializeAppWorkspaceLayoutState } from "@k2b/ui";
import { Hono } from "hono";
import { fromJSON } from "seroval";
import { useUnitClients } from "../../../../../../../scripts/fixtures/unit-clients";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { app as notebooksApp } from "../../config";
import { katexStylesHref } from "../../lib/katex-assets";
import { extractHeadingLines } from "../../lib/note-insights";
import type { PresentationMode } from "../../lib/presentation-mode";
import { notebooksService } from "../../service";
import * as noteHead from "../../service/note-head";
import * as noteStore from "../../service/notes";
import * as routeState from "../../service/route-state";
import { noteHeadOf } from "./_components/head/note-head.fixture";
import { mockNoteTree } from "./page-tree.test-fixture";
import "./_components/detail/ssr-test-plugin";

/** The props the server sends the first wrapper `selector` matches, from its props comment. */
const islandProps = async (html: string, selector: string) =>
  fromJSON<Record<string, unknown>>(JSON.parse((await propsComments(html, selector))[0] ?? ""));

const { default: handler } = await import("./page");
const { default: attachmentsHandler } = await import("./attachments/page");
const { default: notesHandler } = await import("./notes/page");
useUnitClients();

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "writer",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Note",
  sn: "Writer",
  displayName: "Note Writer",
  mail: "writer@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const noteAuthors = {
  createdBy: { kind: "user" as const, id: user.id, displayName: "Jana Berger", avatarHash: "avatar" },
  lastEditedBy: { kind: "user" as const, id: user.id, displayName: "Jana Berger", avatarHash: "avatar" },
};
const timestamp = "2026-09-27T08:00:00.000Z";
const notebook = {
  id: "22222222-2222-4222-8222-222222222222",
  shortId: "book01",
  name: "Empty notebook",
  description: null,
  icon: null,
  homepageNoteId: null,
  homepageNoteShortId: null,
  defaultPresentationMode: "write" as const,
  noteDeletePermission: "write" as const,
  defaultNoteTitleTemplate: "Untitled",
  createdBy: user.id,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
let railSnapshot: ReturnType<typeof stubRailSnapshot>;
beforeEach(() => {
  spies.push(spyOn(cloudAi, "getLiveDictationStatus").mockResolvedValue({ available: false }));
  railSnapshot = stubRailSnapshot();
});
afterEach(() => railSnapshot.mockRestore());

const renderEmptyNotebook = async (mode: "write" | "book" | "graph" | "graph&from=readonly", preferences: Record<string, unknown> = {}) => {
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue(["write", "write"]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(...mockNoteTree([]));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  spies.push(spyOn(notebooksService.notebook, "graphView").mockResolvedValue({ nodes: [], edges: [] }));
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", {
      apps: [
        {
          id: "notebooks",
          name: "Notebooks",
          icon: "ti ti-notebook",
          description: "Fixture",
          routes: ["/app/notebooks"],
          panel: { href: "/app/notebooks/panel", label: "Notes", icon: "ti ti-notebook" },
        },
      ],
    });
    await next();
  });
  app.get("/app/notebooks/:id", ...handler);
  const response = await app.request(`https://cloud.example.test/app/notebooks/book01?mode=${mode}`, {
    headers: { "accept-language": "de", cookie: `settings-app-notebooks=${encodeURIComponent(JSON.stringify(preferences))}` },
  });
  expect(response.status).toBe(200);
  return response.text();
};

/** The props comments inside the wrappers `selector` matches; a wrapper's own one comes first. */
const propsComments = async (html: string, selector: string) => {
  const found: string[] = [];
  await new HTMLRewriter()
    .on(selector, {
      comments(comment) {
        if (comment.text.startsWith("ssr-props:")) found.push(comment.text.slice("ssr-props:".length));
      },
    })
    .transform(new Response(html))
    .text();
  return found;
};

/** Attributes and text of every element that matches a selector in the server-rendered page. */
const select = async (html: string, selector: string) => {
  const found: { attributes: Record<string, string>; text: string }[] = [];
  await new HTMLRewriter()
    .on(selector, {
      element(element) {
        found.push({ attributes: Object.fromEntries(element.attributes), text: "" });
      },
      text(chunk) {
        const match = found.at(-1);
        if (match) match.text += chunk.text;
      },
    })
    .transform(new Response(html))
    .text();
  return found;
};

test("an empty notebook shows its sidebar placeholder as one line directly below the notes heading", async () => {
  const html = await renderEmptyNotebook("write");
  // The placeholder is the section's first child, where the first note row would be.
  const [placeholder, ...others] = await select(html, ".k2b-app-workspace__sidebar-section-content > .k2b-placeholder:first-child");

  expect(others).toEqual([]);
  expect(placeholder?.attributes["data-variant"]).toBe("inline");
  expect(placeholder?.attributes["data-align"]).toBe("center");
  expect(placeholder?.text).toBe("Noch keine Notizen.");
  expect(await select(html, '[role="tree"]')).toEqual([]);
});

test("an empty notebook says so where the note would stand, in a v2 workspace", async () => {
  const html = await renderEmptyNotebook("write");
  expect((await islandProps(html, 'solid-island[data-file="NoteWorkspace.island.tsx"]')).note).toBeNull();
  const [empty, ...others] = await select(html, '[data-k2-part="Empty"]');
  expect(others).toEqual([]);
  // one sentence holds the one way on
  expect(empty?.text).toBe("Hier kannst du die erste Notiz schreiben.");
  expect((await select(html, '[data-k2-part="Empty"] button')).map((button) => button.text)).toEqual(["die erste Notiz schreiben"]);
  // hiding the navigation moved to the v2 frame (lane Z2); the page keeps no control of its own for it
  expect(await select(html, ".k2b-app-workspace__main")).toEqual([]);
});

test("an empty book shows its sidebar placeholder as one line below the pages heading", async () => {
  const html = await renderEmptyNotebook("book");
  const [placeholder, ...others] = await select(html, ".k2b-app-workspace__sidebar-section-content > .k2b-placeholder");

  expect(others).toEqual([]);
  expect(placeholder?.attributes["data-variant"]).toBe("inline");
  expect(placeholder?.attributes["data-align"]).toBe("center");
  expect(placeholder?.text).toBe("Noch keine Seiten");
  // Screen readers get the empty line, not an empty tree next to it.
  expect(await select(html, '[role="tree"]')).toEqual([]);
});

/** `sidebarCollapsed`: the app's workspace cookie as Cloud's layout writes it, with the notebooks app registered. */
/** What stands under the title, read from the note's text as the server does. */
const mockNoteHead = () =>
  spyOn(noteHead, "loadNoteHead").mockImplementation(async ({ note, book }) => {
    const text = note.contentMd ?? "";
    const lines = extractHeadingLines(text);
    const places = new Map(book?.headings.map(({ id, line }) => [line, id]));
    const head = noteHeadOf(text, { noteAuthors, updatedAt: note.updatedAt });
    return { ...head, tocItems: head.tocItems.map((item, index) => ({ ...item, anchor: places.get(lines[index]!.line) })) };
  });

const renderBookPage = async (
  preferences: Record<string, unknown> = {},
  { markdown, ...layout }: { sidebarCollapsed?: boolean; markdown?: string } = {},
) => {
  const page = (shortId: string, title: string, parentId: string | null = null) => ({
    id: `uuid-${shortId}`,
    shortId,
    notebookId: notebook.id,
    parentId,
    title,
    position: 0,
    hasChildren: false,
    historyIncomplete: false,
    yjsSnapshotAt: null,
    contentMd: `# ${title}`,
    yjsSnapshot: null,
    yjsRestoreRevision: "0",
    createdBy: user.id,
    createdAt: timestamp,
    updatedAt: timestamp,
    lockedAt: null,
  });
  const home = { ...page("note04", "Überblick", "uuid-note03"), ...(markdown ? { contentMd: markdown } : {}) };
  const withHome = { ...notebook, homepageNoteId: home.id, homepageNoteShortId: home.shortId };
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(withHome));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(withHome));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue(["read", "read"]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(
    ...mockNoteTree([
      { ...page("note02", "Kapitel 10"), children: [] },
      { ...page("note03", "Kapitel 2"), hasChildren: true, children: [{ ...home, children: [] }] },
      { ...page("note01", "Anhang"), children: [] },
    ]),
  );
  spies.push(mockNoteHead());
  spies.push(spyOn(notebooksService.note, "getByShortId").mockResolvedValue(home));
  spies.push(spyOn(noteStore, "getWithContentByShortId").mockResolvedValue(home));
  spies.push(spyOn(noteStore, "getAbove").mockResolvedValue({ id: "note03", title: "Kapitel 2", icon: null }));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([{ tag: "garden", count: 2 }]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", {
      apps: layout.sidebarCollapsed !== undefined ? [{ ...notebooksApp.meta, nav: { href: "/app/notebooks", section: "primary" } }] : [],
    });
    await next();
  });
  app.get("/app/notebooks/:id/notes/:noteId", ...handler);
  const cookies = [`settings-app-notebooks=${encodeURIComponent(JSON.stringify(preferences))}`];
  if (layout.sidebarCollapsed !== undefined)
    cookies.push(
      `cloud_workspace_notebooks=${serializeAppWorkspaceLayoutState({ version: 2, sidebarCollapsed: layout.sidebarCollapsed })}`,
    );
  const response = await app.request("https://cloud.example.test/app/notebooks/book01/notes/note04?mode=book", {
    headers: { "accept-language": "de", cookie: cookies.join("; ") },
  });
  expect(response.status).toBe(200);
  return response.text();
};

test("only the book navigation receives the notebook's tag catalog on arrival", async () => {
  const html = await renderBookPage();
  const props = (name: string) => islandProps(html, `solid-island[data-file="${name}.island.tsx"]`);
  expect((await props("BookSidebar")).tags).toEqual([{ tag: "garden", count: 2 }]);
  for (const name of ["BookBar", "BookController"]) {
    const { initial } = await props(name);
    expect(initial).toMatchObject({ selectedNoteId: "note04" });
    expect(initial).not.toHaveProperty("tags");
  }
});

test("a book page is server-rendered with the start page first and the other pages by title", async () => {
  const rows = await select(await renderBookPage(), '[role="tree"] [data-k2b-nav-tree-id]');

  // The start page lives below "Kapitel 2" and is still the first row, listed once.
  expect(rows.map((row) => row.attributes["data-k2b-nav-tree-id"])).toEqual(["note04", "note01", "note03", "note02"]);
});

test("a book page renders its sidebar standing, also when the app's workspace cookie keeps it hidden from before", async () => {
  for (const sidebarCollapsed of [true, false]) {
    const html = await renderBookPage({}, { sidebarCollapsed });
    const [workspace] = await select(html, "[data-k2-workspace]");
    expect(workspace?.attributes["data-collapsible"]).toBeUndefined();
    expect(workspace?.attributes["data-collapsed"]).toBeUndefined();
  }
});

test("a book page is one v2 workspace with the reading order beside the note and math styles", async () => {
  // The notebook's own navigation preference is the v1 frame's; the v2 workspace's sidebar always stands.
  for (const navigationHidden of [false, true]) {
    const html = await renderBookPage({ navigationHidden });
    expect(await select(html, "[data-k2-workspace]")).toHaveLength(1);
    expect(await select(html, '[role="tree"] [data-k2b-nav-tree-id]')).toHaveLength(4);
    const [article] = await select(html, '[data-k2-part="Canvas"] #notebook-book-content h1');
    expect(article?.text).toBe("Überblick");
    const [above] = await select(html, "#notebook-book-content a.nb-above");
    expect(above?.text).toBe("Kapitel 2");
    expect(above?.attributes.href).toStartWith("/app/notebooks/book01/notes/note03");
    // the v1 frame is gone; phones keep the contents in the header menu
    expect(await select(html, "aside.k2b-app-workspace__sidebar")).toEqual([]);
    expect(html).toContain("data-cloud-workspace-navigation");
    expect(html).toContain(`rel="stylesheet" href="${katexStylesHref}"`);
  }
  // also an empty notebook, which may show math as soon as a note arrives
  expect(await renderEmptyNotebook("book")).toContain(`rel="stylesheet" href="${katexStylesHref}"`);
});

test("on the phone the bar names the notebook, and that name is the button of the menu with its chapters", async () => {
  const html = await renderBookPage();
  // Layout shows the title as the menu's button where the page brings a navigation
  expect(await select(html, ".layout-shell-content[data-workspace-navigation]")).toHaveLength(1);
  const [title] = await select(html, ".layout-header .layout-header-title-menu");
  expect(title?.attributes["aria-haspopup"]).toBe("dialog");
  expect(title?.text).toBe("Empty notebook, Menü");
});

test.each(["write", "book"] as const)(
  "a notebook shown in %s mode records itself as the notebook the Notebooks entry opens next",
  async (mode) => {
    const html = await renderEmptyNotebook(mode);
    const [, ...others] = await select(html, 'solid-island[data-file="RememberNotebook.island.tsx"]');

    expect(others).toEqual([]);
    expect(await islandProps(html, 'solid-island[data-file="RememberNotebook.island.tsx"]')).toEqual({ notebookId: "book01" });
  },
);

test.each(["write", "book"] as const)("a notebook shown in %s mode owns the new-note command once", async (mode) => {
  // Notebooks opens the notebook used last, so "New note" from another app arrives on whatever this notebook shows
  const html = await renderEmptyNotebook(mode);
  const owners = [
    ...(await select(html, 'solid-island[data-file="NotebookCommands.island.tsx"]')),
    ...(await select(html, 'solid-island[data-file="NoteComposeCommand.island.tsx"]')),
  ];
  expect(owners).toHaveLength(1);
  // reading asks which notebook too, with this one first when it may be written
  const owner = `solid-island[data-file="${owners[0]?.attributes["data-file"]}"]`;
  expect(await islandProps(html, owner)).toMatchObject({ notebookId: "book01", canWrite: true });
});

test.each([
  ["attachments", "/app/notebooks/:id/attachments", "/app/notebooks/book01/attachments?search=x", attachmentsHandler, false],
  ["notes", "/app/notebooks/:id/notes", "/app/notebooks/book01/notes?tag=ideas&q=x", notesHandler, false],
] as const)("the %s page of a notebook also records the notebook", async (name, route, path, pageHandler, bookMode) => {
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue(["write", "write"]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(...mockNoteTree([]));
  spies.push(
    spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([
      { tag: "ideas", count: 7 },
      { tag: "constructor", count: 3 },
      { tag: "a/b", count: 2 },
    ]),
  );
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.pages, "list").mockResolvedValue({ items: [], total: 0 }));
  const quietDays = Array.from({ length: 30 }, () => 0);
  spies.push(spyOn(notebooksService.figures, "attachments").mockResolvedValue({ days: quietDays, count: 0, bytes: 0, added: 0 }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  spies.push(
    spyOn(notebooksService.attachment, "listPaginated").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 200, hasNext: false }),
  );
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get(route, ...pageHandler);
  const response = await app.request(`https://cloud.example.test${path}`);
  expect(response.status).toBe(200);
  // a page past the end, after a deletion or from an old link, opens the last page and keeps the search
  if (name === "attachments") {
    const past = await app.request(`https://cloud.example.test${path}&page=2`);
    expect(past.status).toBe(302);
    expect(past.headers.get("location")).toBe(path);
  }
  const html = await response.text();
  expect(await select(html, 'solid-island[data-file="BookController.island.tsx"]')).toHaveLength(bookMode ? 1 : 0);
  const [, ...others] = await select(html, 'solid-island[data-file="RememberNotebook.island.tsx"]');

  expect(others).toEqual([]);
  expect(await islandProps(html, 'solid-island[data-file="RememberNotebook.island.tsx"]')).toEqual({ notebookId: "book01" });
  const { ctx, listing } = await islandProps(html, 'solid-island[data-file="ListingWorkspace.island.tsx"]');
  expect(listing).toMatchObject({ kind: name, graphBack: path });
  if (!ctx || typeof ctx !== "object" || !("tagCounts" in ctx) || !(ctx.tagCounts instanceof Map))
    throw new Error("Missing ordered tag counts");
  expect([...ctx.tagCounts]).toEqual([
    ["ideas", 7],
    ["constructor", 3],
    ["a/b", 2],
  ]);
  expect(ctx).not.toHaveProperty("tags");
  const [links] = await select(html, '.notebook-sidebar-views a[href*="mode=graph"]');
  expect(links?.attributes.href).toBe(
    `/app/notebooks/book01?mode=graph${bookMode ? "&amp;from=book" : ""}&amp;back=${encodeURIComponent(path)}`,
  );
});

const renderNotebookWithNotes = async (
  preferences: Record<string, unknown>,
  mode: "graph" | "write" | "readonly" = "graph",
  query = "",
  permission: "read" | "write" = "write",
) => {
  const note = (shortId: string, title: string) => ({
    id: `uuid-${shortId}`,
    shortId,
    notebookId: notebook.id,
    parentId: null,
    title,
    position: 0,
    hasChildren: false,
    historyIncomplete: false,
    yjsSnapshotAt: null,
    contentMd: `# ${title}`,
    yjsSnapshot: null,
    yjsRestoreRevision: "0",
    createdBy: user.id,
    createdAt: timestamp,
    updatedAt: timestamp,
    lockedAt: null,
    children: [],
  });
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue([permission, permission]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue(permission));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(...mockNoteTree([note("note01", "Private folder"), note("note02", "Team notes")]));
  spies.push(
    spyOn(notebooksService.notebook, "graphView").mockResolvedValue(
      query
        ? {
            nodes: ["note01", "note02"].map((id, position) => ({
              id,
              title: id === "note01" ? "Private folder" : "Team notes",
              parentId: null,
              position,
              inDegree: position,
              updatedAt: timestamp,
            })),
            edges: [{ source: "note01", target: "note02" }],
          }
        : { nodes: [], edges: [] },
    ),
  );
  spies.push(spyOn(routeState, "loadSelectedNoteRouteState").mockResolvedValue(null));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  spies.push(
    spyOn(notebooksService.note, "getByShortId").mockImplementation(async ({ shortId }) =>
      shortId === "other1"
        ? { ...note(shortId, "Foreign note"), notebookId: "other-notebook" }
        : shortId === "note01"
          ? note(shortId, "Private folder")
          : shortId === "note02"
            ? note(shortId, "Team notes")
            : null,
    ),
  );
  if (mode !== "graph") {
    spies.push(
      spyOn(routeState, "loadSelectedNoteRouteState").mockResolvedValue({
        note: { ...note("note01", "Private folder"), id: "note01", above: null },
        head: noteHeadOf("# Private folder", { noteAuthors }),
        readonlyMode: mode === "readonly",
      }),
    );
    spies.push(
      spyOn(notebooksService.note.comments, "listPage").mockResolvedValue({ items: [], page: 1, perPage: 30, total: 0, hasNext: false }),
    );
  }
  app.get("/app/notebooks/:id/notes/:noteId", ...handler);
  app.get("/app/notebooks/:id", ...handler);
  // The graph view keeps the notebook route without redirecting to a note.
  const response = await app.request(
    `https://cloud.example.test/app/notebooks/book01${mode === "graph" ? "" : "/notes/note01"}?mode=${mode}${query}`,
    {
      headers: {
        "accept-language": "de",
        cookie: `settings-app-notebooks=${encodeURIComponent(JSON.stringify(preferences))}`,
      },
    },
  );
  expect(response.status).toBe(200);
  return response.text();
};

test("the graph is one v2 workspace whose sidebar holds the note tree, also for a former Navigator layout", async () => {
  // Hiding the navigation belongs to the v2 frame (lane Z2); until then a hidden navigation shows as well.
  for (const preferences of [{}, { sidebarMode: "navigator" }, { sidebarMode: "navigator", navigationHidden: true }]) {
    const html = await renderNotebookWithNotes(preferences);
    const workspaces = await select(html, "[data-k2-workspace]");
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]?.text).toContain("Private folder");
    // search and New note are icon buttons at the top of the nav (head rule, 29.11.)
    expect(await select(html, `[data-k2-workspace] .notebook-sidebar-head button[aria-label="Notizen durchsuchen"]`)).toHaveLength(1);
    expect(workspaces[0]?.text).toContain("Favoriten");
    expect(workspaces[0]?.text).toContain("Zuletzt");
    // the v1 frame is gone: no second sidebar, no v1 head, and no column that lists the notes again
    expect(await select(html, "aside.k2b-app-workspace__sidebar")).toEqual([]);
    expect(await select(html, ".k2b-app-workspace__head")).toEqual([]);
    expect(await select(html, "[data-workspace-main-region=notebook-notes]")).toEqual([]);
  }
});

const previewMarkdown = "# Wochenplan\n\nWir sammeln **wichtige** Gedanken für das Team.\n";
const renderEditorPage = async (
  options: {
    mode?: "write" | "readonly" | "versions" | "graph";
    richMode?: "rich" | "source";
    markdown?: string | null;
    snapshot?: string | null;
    locked?: boolean;
    historyIncomplete?: boolean;
    /** Saved versions the server lists for version history; none (a failed list) by default. */
    versions?: { id: string; createdAt: string }[];
    /** More of the address, such as `&version=…`. */
    query?: string;
    /** The note's symbol and cover. */
    icon?: string;
    cover?: { kind: "color" | "gradient" | "image"; value: string };
    /** The note one level up. */
    above?: { id: string; title: string; icon: string | null };
  } = {},
) => {
  const note = {
    id: "uuid-note01",
    shortId: "note01",
    notebookId: notebook.id,
    parentId: null,
    title: "Wochenplan",
    position: 0,
    hasChildren: false,
    historyIncomplete: options.historyIncomplete ?? false,
    yjsSnapshotAt: timestamp,
    contentMd: options.markdown === undefined ? previewMarkdown : options.markdown,
    yjsSnapshot: options.snapshot === undefined ? "c25hcHNob3Q=" : options.snapshot,
    yjsRestoreRevision: "0",
    createdBy: user.id,
    createdAt: timestamp,
    updatedAt: timestamp,
    lockedAt: options.locked ? timestamp : null,
    icon: options.icon ?? null,
    cover: options.cover ?? null,
  };
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue(["write", "write"]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  const { above } = options;
  const leaf = { ...note, children: [] };
  spies.push(
    ...mockNoteTree([
      above ? { ...leaf, id: `uuid-${above.id}`, shortId: above.id, title: above.title, icon: above.icon, children: [leaf] } : leaf,
    ]),
  );
  spies.push(spyOn(notebooksService.note, "getByShortId").mockResolvedValue(note));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  spies.push(spyOn(notebooksService.notebook, "graphView").mockResolvedValue({ nodes: [], edges: [] }));
  // edits of the note over 30 days: quiet, then three on the last day
  const versionsList = spyOn(notebooksService.note.versions, "list");
  spies.push(
    options.versions
      ? versionsList.mockResolvedValue({
          versions: options.versions.map((version) => ({ ...version, noteId: note.id, createdBy: null, contributors: [] })),
          total: options.versions.length,
        })
      : versionsList.mockRejectedValue(new Error("No saved versions in this fixture")),
  );
  spies.push(
    spyOn(notebooksService.note.comments, "listPage").mockResolvedValue({ items: [], page: 1, perPage: 30, total: 0, hasNext: false }),
  );
  spies.push(
    spyOn(routeState, "loadSelectedNoteRouteState").mockResolvedValue({
      note: { ...note, id: note.shortId, above: above ?? null },
      head: noteHeadOf(note.contentMd ?? "", { noteAuthors, updatedAt: note.updatedAt }),
      readonlyMode: !!options.locked,
    }),
  );
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/notebooks/:id/notes/:noteId", ...handler);
  const preferences = { notebooks: { book01: { richMode: options.richMode ?? "rich" } } };
  const response = await app.request(
    `https://cloud.example.test/app/notebooks/book01/notes/note01?mode=${options.mode ?? "write"}${options.query ?? ""}`,
    {
      headers: { "accept-language": "de", cookie: `settings-app-notebooks=${encodeURIComponent(JSON.stringify(preferences))}` },
    },
  );
  expect(response.status).toBe(200);
  return response.text();
};

test("a note's symbol and cover stand in the first HTML above its text, outside it, with writers' controls", async () => {
  const html = await renderEditorPage({ icon: "emoji:📦", cover: { kind: "image", value: "Att001" } });
  const [look, ...others] = await select(html, "#notebook-note-preview .nb-look");
  expect(others).toEqual([]);
  expect(look?.attributes["data-cover"]).toBe("");
  expect(look?.attributes["data-symbol"]).toBe("");
  // the cover image is decoration; the symbol is the writer's button to change it
  const [image] = await select(html, "#notebook-note-preview .nb-cover-img");
  expect(image?.attributes.alt).toBe("");
  expect(image?.attributes.src).toBe("/api/notebooks/book01/attachments/Att001/content?v=1");
  const [symbol] = await select(html, "#notebook-note-preview button.nb-pageicon");
  expect(symbol?.text).toBe("📦");
  expect(symbol?.attributes["aria-label"]).toBe("Symbol ändern");
  // one button: its picker takes the cover away as well
  expect((await select(html, "#notebook-note-preview button.nb-cover-act")).map((button) => button.text)).toEqual(["Titelbild ändern"]);
  // with both set only the first property is offered, and the title stays the first line of the text
  expect((await select(html, ".nb-offer")).map((offer) => offer.attributes["aria-label"])).toEqual(["Eigenschaft hinzufügen"]);
  expect((await select(html, "#notebook-note-preview .notebook-note-preview__line"))[0]?.text).toBe("Wochenplan");
});

test("a note without a look offers a symbol, a cover and a property behind its title to writers, and nothing to readers", async () => {
  const html = await renderEditorPage();
  expect((await select(html, "#notebook-note-preview .nb-title-line .nb-offer")).map((offer) => offer.attributes["aria-label"])).toEqual([
    "Symbol hinzufügen",
    "Titelbild hinzufügen",
    "Eigenschaft hinzufügen",
  ]);
  // no row stands above the title, for nobody
  for (const part of ["a", "button", ".nb-cover", ".nb-pageicon"])
    expect(await select(html, `#notebook-note-preview .nb-look ${part}`)).toEqual([]);
  const reader = await renderEditorPage({ mode: "readonly" });
  for (const part of [".nb-offers", ".nb-look button"]) expect(await select(reader, part)).toEqual([]);
});

test.each([{ mode: "readonly" as const }, { locked: true }])(
  "readers see the symbol and the cover without any control (%j)",
  async (options) => {
    const html = await renderEditorPage({ ...options, icon: "ti:truck-loading", cover: { kind: "gradient", value: "sky" } });
    const [symbol] = await select(html, "#notebook-note-preview .nb-pageicon");
    expect(symbol?.attributes["aria-hidden"]).toBe("true");
    expect(await select(html, "#notebook-note-preview .nb-pageicon i.ti-truck-loading")).toHaveLength(1);
    expect(await select(html, '#notebook-note-preview .nb-cover[data-value="sky"]')).toHaveLength(1);
    expect(await select(html, ".nb-look button")).toEqual([]);
  },
);

test("the way to the note above is a link with its symbol and name, for writers and readers", async () => {
  for (const mode of ["write", "readonly"] as const) {
    const html = await renderEditorPage({ mode, above: { id: "note02", title: "Lager <Nord>", icon: "emoji:🏠" } });
    const [above, ...others] = await select(html, "#notebook-note-preview .nb-look a");
    expect(others).toEqual([]);
    expect(above?.attributes.href).toStartWith("/app/notebooks/book01/notes/note02");
    expect(above?.attributes["aria-label"]).toContain("Übergeordnete Notiz: ");
    expect(above?.text).toContain("🏠");
    expect(above?.text).toContain("Lager &lt;Nord>");
  }
});

test("a saved writable note has readable server text before its editor mounts", async () => {
  const html = await renderEditorPage();
  const [preview] = await select(html, "#notebook-note-preview");
  expect(preview?.attributes["data-mode"]).toBe("rich");
  expect(preview?.text).toContain("Wochenplan");
  expect(preview?.text).toContain("Wir sammeln wichtige Gedanken für das Team.");
  expect(preview?.text).not.toContain("**");
  const rows = await select(html, "#notebook-note-preview .notebook-note-preview__line");
  // No mark before the title: the editor mounts focused but reveals Markdown only once the person acts in it.
  expect(rows[0]?.text).toBe("Wochenplan");
  expect(rows[2]?.text).toBe("Wir sammeln wichtige Gedanken für das Team.");
});

test.each([{ mode: "readonly" as const }, { locked: true }])(
  "read-only and locked notes keep their server preview (%j)",
  async (options) => {
    const [preview] = await select(await renderEditorPage(options), "#notebook-note-preview");
    expect(preview?.text).toContain("Wochenplan");
  },
);

test.each(["versions", "graph"] as const)("%s mode has no note preview", async (mode) => {
  const html = await renderEditorPage({ mode });
  expect(await select(html, "#notebook-note-preview")).toEqual([]);
  expect(await select(html, 'solid-client[data-file="NoteEditor.client.tsx"]')).toEqual([]);
});

test.each(["versions", "graph"] as const)("%s mode leaves the way back to its own control, while a note keeps its way up", async (mode) => {
  // The test has no app route, so the shell keeps the app root here; the notebook is the level that matters.
  const up = (html: string) =>
    (
      JSON.parse(/<script[^>]*data-k2b-page-trail[^>]*>([^<]*)<\/script>/.exec(html)![1]!) as { ancestors: { href: string }[] }
    ).ancestors.map((level) => level.href);
  expect(up(await renderEditorPage({ mode }))).not.toContain("/app/notebooks/book01");
  expect(up(await renderEditorPage({}))).toContain("/app/notebooks/book01");
});

test("version history is a v2 workspace whose address names the open version", async () => {
  const versions = [
    { id: "Version01", createdAt: "2026-10-11T10:00:00.000Z" },
    { id: "Version02", createdAt: "2026-10-10T10:00:00.000Z" },
  ];
  const list = await renderEditorPage({ mode: "versions", versions });
  expect(await select(list, "[data-k2-workspace]")).toHaveLength(1);
  const urls = versions.map((version) => `/app/notebooks/book01/notes/note01?mode=versions&amp;version=${version.id}`);
  const links = '.nb-versions a[href*="version="]';
  const rows = await select(list, links);
  expect(rows.map((row) => row.attributes.href)).toEqual(urls);
  expect(rows.some((row) => row.attributes["aria-current"])).toBe(false);
  expect((await select(list, ".nb-versions time")).map((time) => time.attributes.datetime)).toEqual(versions.map((v) => v.createdAt));
  // nothing is open: no detail, and its place says how to open one
  expect(await select(list, '[data-k2-part="Pane"][data-detail]')).toEqual([]);
  // no chart above the versions (notebooks-v2-mockup): the versions stand in groups of their day from the first picture
  expect(await select(list, '[data-k2-part="Cells"]')).toEqual([]);
  expect((await select(list, ".nb-versions [data-group]")).length).toBe(2);
  // no location-only head above the versions (head rule, 29.11.)
  expect(await select(list, ".k2-ws-main > [data-slot=head] [data-k2-part=Bar]")).toEqual([]);
  const opened = await renderEditorPage({ mode: "versions", versions, query: "&version=Version02" });
  expect(await select(opened, '[data-k2-part="Pane"][data-detail]')).toHaveLength(1);
  const selected = await select(opened, `${links}[aria-current="true"]`);
  expect(selected.map((row) => row.attributes.href)).toEqual([urls[1]]);
});

test("version history opens the only version in the server's picture, and shows the shared motif where none is chosen", async () => {
  const versions = [
    { id: "Version01", createdAt: "2026-10-11T10:00:00.000Z" },
    { id: "Version02", createdAt: "2026-10-10T10:00:00.000Z" },
  ];
  const several = await renderEditorPage({ mode: "versions", versions });
  expect(await select(several, '[data-detail-empty] svg[data-name="preview"]')).toHaveLength(1);
  // the same picture the browser draws first: the version beside the list, its row current, the address without it
  const one = await renderEditorPage({ mode: "versions", versions: versions.slice(0, 1) });
  expect(await select(one, "[data-detail-empty]")).toEqual([]);
  const [detail, ...others] = await select(one, '[data-k2-part="Pane"][data-detail]');
  expect(others).toEqual([]);
  // on the phone the list stays: the version is only the computer's preview of the place beside it
  expect(detail?.attributes["data-detail-default"]).toBe("");
  expect(await select(one, '.nb-versions a[href*="version="][aria-current="true"]')).toHaveLength(1);
});

test("Links from version history returns to version history", async () => {
  const html = await renderEditorPage({ mode: "versions" });
  const [links] = await select(html, '.notebook-sidebar-views a[href*="mode=graph"]');
  const back = encodeURIComponent("/app/notebooks/book01/notes/note01?mode=versions");
  expect(links?.attributes.href).toBe(`/app/notebooks/book01?mode=graph&amp;note=note01&amp;back=${back}`);
});

test("source mode includes line numbers and the literal Markdown markers", async () => {
  const html = await renderEditorPage({ richMode: "source" });
  const [preview] = await select(html, "#notebook-note-preview");
  expect(preview?.attributes["data-mode"]).toBe("source");
  const rows = await select(html, "#notebook-note-preview .notebook-note-preview__line");
  expect(rows.map((row) => row.text)).toEqual(previewMarkdown.split("\n"));
  const numbers = await select(html, "#notebook-note-preview .notebook-note-preview__number");
  // The hidden spacer first, sized for the last line number like CodeMirror's gutter; what stands under the title has none.
  expect(numbers.map((row) => row.text)).toEqual(["9", "1", "", "2", "3", "4"]);
  expect(numbers.every((row) => row.attributes["aria-hidden"] === "true")).toBe(true);
});

test("source preview escapes HTML as readable text instead of creating elements", async () => {
  const markdown = "<script>alert(1)</script>\n<img src=x onerror=alert(1)>";
  const html = await renderEditorPage({ richMode: "source", markdown });
  const rows = await select(html, "#notebook-note-preview .notebook-note-preview__line");
  expect(rows.map((row) => row.text)).toEqual(["&lt;script&gt;alert(1)&lt;/script&gt;", "&lt;img src=x onerror=alert(1)&gt;"]);
  expect(await select(html, ".notebook-note-preview__line script, .notebook-note-preview__line img")).toEqual([]);
});

test("write mode opens with the saved Markdown in the preview, as the editor opens with it", async () => {
  for (const snapshot of [null, undefined]) {
    const html = await renderEditorPage(snapshot === null ? { snapshot: null } : {});
    expect((await select(html, "#notebook-note-preview"))[0]?.text).toContain("Wir sammeln wichtige Gedanken für das Team.");
  }
});

const noteOf = async (html: string) =>
  (await islandProps(html, 'solid-island[data-file="NoteWorkspace.island.tsx"]')) as {
    note: {
      text: string;
      editor: Record<string, unknown> & { initialDetail: Record<string, unknown> };
      head: Record<string, unknown>;
    };
  };

test("read-only without a snapshot starts from the saved Markdown", async () => {
  const html = await renderEditorPage({ mode: "readonly", snapshot: null });
  expect((await select(html, "#notebook-note-preview"))[0]?.text).toContain("Wir sammeln wichtige Gedanken für das Team.");
  expect((await noteOf(html)).note.text).toStartWith("# Wochenplan");
});

test("write mode sends the saved Markdown and no collaboration state, which loads only on the first edit", async () => {
  const html = await renderEditorPage();
  const { text, editor: props } = (await noteOf(html)).note;
  // Once in the page: a very long note must not travel for each part that reads it.
  expect(text).toBe(previewMarkdown);
  expect(props).not.toHaveProperty("initialContent");
  expect(props.initialDetail).not.toHaveProperty("contentMd");
  expect(props).not.toHaveProperty("initialSnapshot");
  expect(html).not.toMatch(/yjsSnapshot(?!At)/);
});

test("the preview shares the incomplete-history notice with the editor", async () => {
  const html = await renderEditorPage({ historyIncomplete: true });
  const [notice] = await select(html, '#notebook-note-preview [data-k2-part="Notice"][data-tone="warn"]');
  expect(notice?.text).toContain("Einige Änderungen der Notiz konnten nicht wiederhergestellt werden");
});

test("a long note ends at the preview budget, and source mode keeps the gutter of its last line", async () => {
  const markdown = Array.from({ length: 2000 }, (_, index) => `Paragraph ${index} with ordinary prose.`).join("\n\n");
  for (const richMode of ["rich", "source"] as const) {
    const html = await renderEditorPage({ markdown, richMode });
    const [preview] = await select(html, "#notebook-note-preview");
    expect(preview?.text).toContain("Paragraph 80 with ordinary prose.");
    expect(preview?.text).not.toContain("Paragraph 81 with ordinary prose.");
    expect(await select(html, "#notebook-note-preview .notebook-note-preview__line")).toHaveLength(richMode === "source" ? 162 : 161);
    const [spacer] = await select(html, "#notebook-note-preview .notebook-note-preview__spacer");
    expect(spacer?.text).toBe(richMode === "source" ? "9999" : undefined);
  }
});

test("null saved text keeps the editor's single empty line", async () => {
  const html = await renderEditorPage({ mode: "readonly", markdown: null, snapshot: null });
  expect((await select(html, "#notebook-note-preview .notebook-note-preview__line")).map((row) => row.text)).toEqual([""]);
  expect(await select(html, "#notebook-note-preview .notebook-note-preview__line br")).toHaveLength(1);
});

const renderLinkedNotebook = async (
  permission: "read" | "write",
  query: string,
  locale = "en",
  defaultPresentationMode: PresentationMode = "write",
  scope?: { around: string; total: number },
) => {
  const linkedNotebook = { ...notebook, defaultPresentationMode };
  const note = {
    id: "33333333-3333-4333-8333-333333333333",
    shortId: "note01",
    notebookId: notebook.id,
    parentId: null,
    title: "Welcome",
    position: 0,
    hasChildren: false,
    historyIncomplete: false,
    yjsSnapshotAt: timestamp,
    contentMd: "# Welcome\n\nPrivate note body.",
    createdBy: user.id,
    createdAt: timestamp,
    updatedAt: timestamp,
    lockedAt: null,
  };
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(linkedNotebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(linkedNotebook));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue([permission, permission]));
  spies.push(spyOn(notebooksService.notebook.access, "memberPermission").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.note.outgoingLinks, "list").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(mockNoteHead());
  spies.push(...mockNoteTree([{ ...note, children: [] }]));
  spies.push(spyOn(notebooksService.note, "getByShortId").mockResolvedValue(note));
  spies.push(spyOn(noteStore, "getWithContentByShortId").mockResolvedValue({ ...note, yjsSnapshot: null, yjsRestoreRevision: "0" }));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.calloutLook, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.property, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  spies.push(
    spyOn(notebooksService.notebook, "graphView").mockResolvedValue({
      nodes: [{ id: "note01", title: "Welcome", inDegree: 0, parentId: null, position: 0, updatedAt: timestamp }],
      edges: [],
      ...(scope ? { scope } : {}),
    }),
  );
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/notebooks/:id", ...handler);
  app.get("/app/notebooks/:id/notes/:noteId", ...handler);
  const path = query === "book" ? "/app/notebooks/book01/notes/note01?mode=book" : `/app/notebooks/book01?mode=${query}&note=note01`;
  const response = await app.request(`https://cloud.example.test${path}`, { headers: { "accept-language": locale } });
  expect(response.status).toBe(200);
  return response.text();
};

for (const [locale, line] of [
  ["en", "1 of 20,000 notes"],
  ["de", "1 von 20.000 Notizen"],
]) {
  test(`a large notebook's graph list says in the server's markup that it holds the pages around one page (${locale})`, async () => {
    const html = await renderLinkedNotebook("write", "graph&list=1", locale, "write", { around: "note01", total: 20_000 });
    // the server renders the count in the head, so it is there before the island and nothing moves when the island renders
    const [head] = await select(html, '[data-k2-workspace] [data-k2-part="Bar"]');
    expect(head?.text).toContain(line);
    const whole = await renderLinkedNotebook("write", "graph", locale);
    expect((await select(whole, '[data-k2-workspace] [data-k2-part="Bar"]'))[0]?.text).not.toContain(line!.slice(0, 20));
  });
}

for (const [locale, label] of [
  ["en", "Links"],
  ["de", "Verknüpfungen"],
]) {
  test(`reader graph renders the Book navigation and origin (${locale})`, async () => {
    const html = await renderLinkedNotebook("read", "graph", locale);
    expect(html).toContain('data-file="BookGraphWorkspace.island.tsx"');
    expect(html).not.toContain("Private note body.");
    expect(html).not.toContain("notebook-book-content");
    const rows = await select(html, ".notebook-sidebar-foot .k2b-app-workspace__sidebar-item");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text.trim()).toBe(label!);
    expect(rows[0]?.attributes["aria-current"]).toBe("page");
    expect(rows[0]?.attributes.href).toBe("/app/notebooks/book01?mode=graph&amp;note=note01&amp;from=book");
    expect(html).toContain('href="/app/notebooks/book01?mode=graph&amp;note=note01&amp;from=book"');
    const snapshot = JSON.parse((await select(html, "script[data-cloud-workspace-navigation]"))[0]!.text);
    expect(snapshot.items.find((item: { id: string }) => item.id === "graph")).toMatchObject({ active: true });
    expect(snapshot.items.some((item: { id: string }) => ["attachments", "settings"].includes(item.id))).toBe(false);
    const close = await select(html, 'a[href="/app/notebooks/book01/notes/note01?mode=book"]');
    expect(close.some((item) => item.attributes["aria-label"] === (locale === "de" ? "Graph schließen" : "Close graph"))).toBe(true);
    expect(await select(html, '[role="tree"] [aria-current="page"]')).toEqual([]);
    // Like Book, the reading graph follows revoked access and ended sessions.
    expect(await select(html, 'solid-island[data-file="WorkspaceEventBridge.island.tsx"]')).toHaveLength(1);
    // its live notice stands over the drawing inside the graph's island
    expect(await select(html, 'solid-island[data-file="BookGraphWorkspace.island.tsx"]')).toHaveLength(1);
  });

  test(`reader Book note has a Links footer that is not current (${locale})`, async () => {
    const html = await renderLinkedNotebook("read", "book", locale);
    const rows = await select(html, ".notebook-sidebar-foot .k2b-app-workspace__sidebar-item");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text.trim()).toBe(label!);
    expect(rows[0]?.attributes["aria-current"]).toBeUndefined();
    // Links carries the page it opened from, so Close returns to it.
    expect(rows[0]?.attributes.href).toBe(
      `/app/notebooks/book01?mode=graph&amp;note=note01&amp;from=book&amp;back=${encodeURIComponent("/app/notebooks/book01/notes/note01?mode=book")}`,
    );
  });
}

test("writer graph marks Links current among the sidebar's views and in the phone navigation", async () => {
  const html = await renderLinkedNotebook("write", "graph");
  expect(html).not.toContain('data-file="BookGraphWorkspace.island.tsx"');
  const current = await select(html, '.notebook-sidebar-views [aria-current="page"]');
  expect(current.map((item) => item.text.trim())).toEqual(["Links"]);
  const rows = await select(html, '.notebook-sidebar-views a[href*="mode=graph"]');
  expect(rows[0]?.attributes.href).toBe(
    `/app/notebooks/book01?mode=graph&amp;note=note01&amp;back=${encodeURIComponent("/app/notebooks/book01/notes/note01")}`,
  );
  const snapshot = JSON.parse((await select(html, "script[data-cloud-workspace-navigation]"))[0]!.text);
  expect(snapshot.items.find((item: { id: string }) => item.id === "graph")).toMatchObject({ active: true });
  const close = await select(html, 'a[aria-label="Close graph"]');
  expect(close[0]?.attributes.href).toBe("/app/notebooks/book01/notes/note01");
  expect(await select(html, '[role="tree"] [aria-current="page"]')).toEqual([]);
});

test("writer graph from Book keeps Write pointed at the selected note", async () => {
  const html = await renderLinkedNotebook("write", "graph&from=book");
  expect(html).toContain('data-file="BookGraphWorkspace.island.tsx"');
  expect((await select(html, '.k2b-app-workspace__sidebar-item[href="/app/notebooks/book01/notes/note01?mode=write"]'))[0]?.text).toBe(
    "Write",
  );
  expect((await select(html, 'a[aria-label="Close graph"]'))[0]?.attributes.href).toBe("/app/notebooks/book01/notes/note01?mode=book");
});

test.each(["write", "readonly"] as const)("writer graph preserves %s origin over the Book default", async (mode) => {
  const html = await renderLinkedNotebook("write", `graph&from=${mode}`, "en", "book");
  expect(html).not.toContain('data-file="BookGraphWorkspace.island.tsx"');
  const rows = await select(html, ".notebook-sidebar-views a");
  expect(rows.map((row) => row.attributes.href)).toEqual([
    `/app/notebooks/book01/notes?mode=${mode}`,
    `/app/notebooks/book01?mode=graph&amp;note=note01&amp;from=${mode}&amp;back=${encodeURIComponent(`/app/notebooks/book01/notes/note01?mode=${mode}`)}`,
    `/app/notebooks/book01/attachments?mode=${mode}`,
  ]);
  expect((await select(html, 'a[aria-label="Close graph"]'))[0]?.attributes.href).toBe(`/app/notebooks/book01/notes/note01?mode=${mode}`);
  expect(await select(html, `[role="tree"] a[href="/app/notebooks/book01/notes/note01?mode=${mode}"]`)).toHaveLength(1);
});

test("an empty notebook's graph still offers Close back to the notebook", async () => {
  const html = await renderEmptyNotebook("graph");
  expect((await select(html, '[data-k2-part="Empty"] .k2-state-text')).map((sentence) => sentence.text)).toEqual([
    "Hier erscheinen Notizen und ihre Verknüpfungen. Du kannst den Graph schließen.",
  ]);
  // no head row with a lone ×: the empty state's own way closes the graph, on the desktop and on the phone
  expect(await select(html, 'a[aria-label="Graph schließen"]')).toEqual([]);
  const close = await select(html, '[data-k2-part="Empty"] a');
  expect(close.map((item) => [item.attributes.href, item.text.trim()])).toEqual([["/app/notebooks/book01", "den Graph schließen"]]);
});

test("an empty graph preserves the Read-only origin when closing to the notebook", async () => {
  const html = await renderEmptyNotebook("graph&from=readonly");
  const close = await select(html, '[data-k2-part="Empty"] a');
  expect(close.map((item) => item.attributes.href)).toEqual(["/app/notebooks/book01?mode=readonly"]);
});

for (const permission of ["write", "read"] as const) {
  test(`${permission} graph Close and Links preserve a return page with its query`, async () => {
    const back = `/app/notebooks/book01/${permission === "read" ? "tags/garden?mode=book&search=x&page=2" : "attachments?search=x&page=2"}`;
    const html = await renderLinkedNotebook(permission, `graph&back=${encodeURIComponent(back)}`);
    expect((await select(html, 'a[aria-label="Close graph"]'))[0]?.attributes.href).toBe(back.replaceAll("&", "&amp;"));
    // Links stands among the views in Write and at the foot of the Book navigation.
    const rows = await select(html, '.k2b-app-workspace__sidebar-item[href*="mode=graph"]');
    const href = `/app/notebooks/book01?mode=graph&note=note01${permission === "read" ? "&from=book" : ""}&back=${encodeURIComponent(back)}`;
    expect(rows[0]?.attributes.href).toBe(href.replaceAll("&", "&amp;"));
    const navigation: { items: { id: string; href?: string }[] } = JSON.parse(
      (await select(html, "script[data-cloud-workspace-navigation]"))[0]!.text,
    );
    expect(navigation.items.find((item) => item.id === "graph")?.href).toBe(href);
  });
}

test.each(["write", "readonly"] as const)("%s: what stands under the title travels once, for its line, panels and editor", async (mode) => {
  const html = await renderEditorPage({ mode });
  const { note } = await noteOf(html);
  expect(note.head.noteAuthors).toEqual(noteAuthors);
  expect(note.editor.initialDetail).not.toHaveProperty("head");
  expect(note.editor.initialDetail).not.toHaveProperty("noteAuthors");
});

test.each(["note02", "other1"])(
  "Neighborhood serializes the query centre before the cookie, with foreign-note fallback (%s)",
  async (queryNote) => {
    const html = await renderNotebookWithNotes(
      { notebooks: { book01: { lastNoteId: "note01" } } },
      "graph",
      `&display=neighborhood&note=${queryNote}`,
    );
    const [island] = await select(html, 'solid-island[data-file="NotebookGraphWorkspace.island.tsx"]');
    expect(island).toBeDefined();
    const props = await islandProps(html, 'solid-island[data-file="NotebookGraphWorkspace.island.tsx"]');
    expect(props.selectedNoteId).toBe(queryNote === "note02" ? "note02" : "note01");
    expect(props.view).toMatchObject({ display: "neighborhood", depth: 2, sort: null });
    expect(props.timeZone).toBe("UTC");
    // Close leads back to the note the graph was opened from
    const [close] = await select(html, 'a[aria-label="Graph schließen"]');
    expect(close?.attributes.href).toContain(`/notes/${queryNote === "note02" ? "note02" : "note01"}`);
    expect(html).not.toContain("Foreign note");
  },
);

for (const mode of ["write", "book", "graph", "graph&from=readonly"] as const)
  test(`${mode} notebook page reports the public notebook scope in shell data`, async () => {
    const html = await renderEmptyNotebook(mode);
    const shell = JSON.parse(html.match(/id="cloud-shell-data" type="application\/json">([^<]*)/)![1]!);
    expect(shell.panel.context.scope).toEqual({ type: "notebooks.notebook", id: notebook.shortId });
    expect(shell.panel.context.scope.id).not.toBe(notebook.id);
  });

// Write and Read-only have no head row: the note's bar holds Bearbeiten as a toggle, the way into Book and "⋯" from the server's first frame, on the phone as well; there is no round button (cloud-dev/notebooks-lesen
// v3, variant C).
test.each(["write", "readonly"] as const)("%s: the note's bar holds Bearbeiten, Book and the menu", async (mode) => {
  const html = await renderNotebookWithNotes({}, mode);
  const [edit] = await select(html, ".nb-pill button.nb-edit");
  expect(edit?.text.trim()).toBe("Bearbeiten");
  expect(edit?.attributes["aria-pressed"]).toBe(mode === "write" ? "true" : "false");
  expect(edit?.attributes.title).toBe(mode === "write" ? "Bearbeiten beenden" : "Bearbeiten");
  const [book] = await select(html, ".nb-pill a.nb-book-link");
  expect(book?.attributes["aria-label"]).toBe("Als Buch lesen");
  expect(book?.attributes.href).toEndWith("?mode=book");
  expect(book?.text.trim()).toBe("");
  // one bar for everything: no segment, no tab, no word "Lesen"
  expect(await select(html, ".nb-pill .nb-seg")).toEqual([]);
  // no column beside the note, and nothing that opens one
  expect(await select(html, '[data-k2-part="Pane"]')).toHaveLength(1);
  expect(await select(html, '.nb-pill button[aria-label="Weitere Aktionen"]')).toHaveLength(1);
  expect(await select(html, ".nb-fab")).toEqual([]);
  expect(await select(html, '[data-k2-part="Tabs"]')).toEqual([]);
  expect(await select(html, ".k2b-app-workspace__head")).toEqual([]);
  // the writing half is drawn by the server too, never an empty stretch before the editor loads; Read has none
  const room = await select(html, ".nb-pill .nb-pill-tools-room .nb-room-tool");
  expect(room).toHaveLength(mode === "write" ? 10 : 0);
  // the style button already has the word of the note's first line, as the live one will
  if (mode === "write") expect((await select(html, ".nb-pill .nb-room-words > span:first-child"))[0]?.text.trim()).toBe("Überschrift 1");
});

test("a reader's bar has no Bearbeiten and no writing tools; the way into Book says Buch", async () => {
  const html = await renderNotebookWithNotes({}, "readonly", "", "read");
  expect(await select(html, ".nb-pill .nb-edit")).toEqual([]);
  expect(await select(html, ".nb-pill .nb-pill-tools-room")).toEqual([]);
  expect((await select(html, ".nb-pill .nb-state"))[0]?.text.trim()).toBe("Nur lesen");
  const [book] = await select(html, ".nb-pill a.nb-book-link");
  expect(book?.text.trim()).toBe("Buch");
  expect(book?.attributes.href).toEndWith("?mode=book");
  expect(await select(html, '.nb-pill button[aria-label="Weitere Aktionen"]')).toHaveLength(1);
});

test("the title is the first line and a quiet line with the last change follows it in the first HTML", async () => {
  const html = await renderEditorPage({ mode: "readonly" });
  const [first] = await select(html, "#notebook-note-preview .notebook-note-preview__line");
  expect(first?.attributes.class).toContain("nb-title-line");
  expect(first?.text).toContain("Wochenplan");
  const [meta] = await select(html, "#notebook-note-preview .nb-title-meta-block .nb-title-meta");
  expect(meta?.text).toContain("Jana Berger · zuletzt");
  expect(await select(html, "#notebook-note-preview .nb-title-meta .nb-title-face")).toHaveLength(1);
});

for (const mode of ["write", "readonly", "book"] as const)
  test(`${mode}: the line's parts and the contents are in the first HTML, without a script`, async () => {
    const markdown = "# Plan\n\n## Aims\n\n- [x] Agree\n- [ ] Print\n\n## Dates\n\nSoon.\n\n## People\n\nAll of us.";
    const html = mode === "book" ? await renderBookPage({}, { markdown }) : await renderEditorPage({ mode, markdown });
    const root = mode === "book" ? "#notebook-book-content" : "#notebook-note-preview";
    // The parts without a value are missing: this note has no links and no files.
    const parts = await select(html, `${root} .nb-title-meta [data-nb-part]`);
    expect(parts.map((part) => part.attributes["data-nb-part"])).toEqual(["change", "tasks"]);
    expect(parts[1]?.text).toContain("1 von 2");
    expect((await select(html, `${root} .nb-contents li .nb-nm`)).map((item) => item.text)).toEqual(["Aims", "Dates", "People"]);
    // Book is read without a script too: its entries are links to the headings.
    expect(await select(html, `${root} .nb-contents li a[href^="#"]`)).toHaveLength(mode === "book" ? 3 : 0);
  });
