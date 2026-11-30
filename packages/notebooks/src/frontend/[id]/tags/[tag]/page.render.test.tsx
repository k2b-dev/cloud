import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { CloudRuntime, PermissionLevel, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { selectHtml } from "../../../../../../../tests/fixtures/select-html";
import { notebooksService } from "../../../../service";
import { mockNoteTree } from "../../page-tree.test-fixture";
import "../../_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Book",
  sn: "Reader",
  displayName: "Book Reader",
  mail: "reader@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const timestamp = "2026-09-03T08:00:00.000Z";
const notebook = {
  id: "22222222-2222-4222-8222-222222222222",
  shortId: "book01",
  name: "Handbook",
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
const activeSpies: Array<{ mockRestore(): void }> = [];
/** The notes the next render's sidebar and Book read. */
let treeNodes: Exclude<Parameters<typeof mockNoteTree>[0], () => unknown> = [];
const track = <T extends { mockRestore(): void }>(spy: T): T => {
  activeSpies.push(spy);
  return spy;
};
afterEach(() => {
  for (const spy of activeSpies.splice(0)) spy.mockRestore();
});

function fixtures(permission: PermissionLevel = "read") {
  track(spyOn(cloudServices, "get")).mockResolvedValue("https://cloud.example.test");
  track(spyOn(notebooksService.notebook, "getByShortId")).mockResolvedValue(notebook);
  track(spyOn(notebooksService.notebook, "get")).mockResolvedValue(notebook);
  track(spyOn(notebooksService.notebook.permission, "get")).mockResolvedValue(permission);
  const cursor = track(spyOn(notebooksService.workspaceEvents, "latestCursor")).mockResolvedValue("1-0");
  treeNodes = [];
  const [tree, ...treeSpies] = mockNoteTree(() => treeNodes);
  track(tree);
  for (const spy of treeSpies) track(spy);
  track(spyOn(notebooksService.attachment, "count")).mockResolvedValue(0);
  track(spyOn(notebooksService.note.favorites, "listIds")).mockResolvedValue([]);
  const tags = track(spyOn(notebooksService.tag, "listForNotebook")).mockResolvedValue([{ tag: "team", count: 101 }]);
  track(spyOn(notebooksService.pageTemplate, "list")).mockResolvedValue({ ok: true, data: [] });
  const count = track(spyOn(notebooksService.tag, "countNotesForTag")).mockResolvedValue(101);
  const notes = track(spyOn(notebooksService.tag, "listNotesForTag")).mockResolvedValue({
    items: [
      { id: "33333333-3333-4333-8333-333333333333", shortId: "note01", title: "Onboarding", preview: "Start here", updatedAt: timestamp },
    ],
    total: 101,
  });
  return { cursor, tree, tags, count, notes };
}

async function render(query = "mode=write", locale = "en", status = 200, actorUser: User = user) {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user: actorUser });
    c.set("user", actorUser);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/notebooks/:id/tags/:tag", ...handler);
  const response = await app.request(`https://cloud.example.test/app/notebooks/book01/tags/TEAM?${query}`, {
    headers: { "Accept-Language": locale },
  });
  const html = await response.text();
  expect(response.status).toBe(status);
  return html;
}

describe("Book tag page SSR", () => {
  test("global administrators can read tags without a separate notebook grant", async () => {
    fixtures("none");
    const html = await render("mode=book", "en", 200, { ...user, roles: ["admin"] });
    expect(html).toContain("notebook-book-shell");
    expect(html).toContain("Onboarding");
  });

  test("read grants override Write and render Book navigation without editor islands", async () => {
    const calls = fixtures();
    const html = await render();
    expect(html).toContain("notebook-book-shell");
    expect(html).toContain("Onboarding");
    expect(html).toContain("Start here");
    expect(html).toContain("/app/notebooks/book01/notes/note01?mode=book");
    expect(html).not.toMatch(/NotebookSidebar|NoteEditor|NotebookDetailPanel|yjsSnapshot/);
    expect(html).toContain("WorkspaceEventBridge");
    expect(html).toContain('class="notebook-book-tag-grid"');
    expect(html).toContain("k2b-paper notebook-book-tag-card");
    expect(html).toContain('data-interactive="true"');
    expect(html).toContain("k2b-field flex-1 min-w-0");
    expect(html).not.toContain('<ul class="flex flex-col gap-1"');
    expect(html).toContain('data-layout-authenticated="true"');
    expect(html).toContain("ShellRuntime");
    expect(html).toContain("layout-content-main");
    expect(calls.notes).toHaveBeenCalledWith({
      notebookId: notebook.id,
      tag: "team",
      search: undefined,
      pagination: { limit: 50, offset: 0 },
    });
  });

  test("search GET submissions and pagination preserve Book and the current search", async () => {
    const calls = fixtures();
    const html = await render("mode=book&search=%20join%20us%20&page=2", "de");
    expect(html).toMatch(/<form[^>]*role="search"[^>]*method="get"[^>]*action="\/app\/notebooks\/book01\/tags\/team"/);
    expect(html).toContain('type="hidden" name="mode" value="book"');
    expect(html).toContain('name="search"');
    expect(html).toContain('value="join us"');
    expect(html).toContain("Suchen");
    expect(html).toContain("/app/notebooks/book01/tags/team?mode=book&amp;search=join+us&amp;page=3");
    expect(calls.notes).toHaveBeenCalledWith({
      notebookId: notebook.id,
      tag: "team",
      search: "join us",
      pagination: { limit: 50, offset: 50 },
    });
  });

  test("explicit Book works for authors even with a Write default", async () => {
    fixtures("write");
    const html = await render("mode=book");
    expect(html).toContain("notebook-book-shell");
    expect(html).toContain("/app/notebooks/book01/notes/note01?mode=book");
    expect(html).not.toMatch(/NotebookSidebar|NoteEditor|NotebookDetailPanel/);
    expect(html).toContain("WorkspaceEventBridge");
  });

  test("the Book sidebar lists the start page first and the other pages by title", async () => {
    fixtures();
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
      createdBy: user.id,
      createdAt: timestamp,
      updatedAt: timestamp,
      lockedAt: null,
    });
    const home = page("note04", "Überblick", "uuid-note03");
    track(spyOn(notebooksService.notebook, "get")).mockResolvedValue({
      ...notebook,
      homepageNoteId: home.id,
      homepageNoteShortId: home.shortId,
    });
    treeNodes = [
      { ...page("note02", "Kapitel 10"), children: [] },
      { ...page("note03", "Kapitel 2"), hasChildren: true, children: [{ ...home, children: [] }] },
      { ...page("note05", "Anhang"), children: [] },
    ];
    const rows = await selectHtml(await render("mode=book", "de"), '[role="tree"] [data-k2b-nav-tree-id]');

    // The start page lives below "Kapitel 2" and is still the first row, listed once.
    expect(rows.map((row) => row.attributes["data-k2b-nav-tree-id"])).toEqual(["note04", "note05", "note03", "note02"]);
  });

  test("no-access requests do not read the tag index or notebook workspace", async () => {
    const calls = fixtures("none");
    const html = await render("mode=book", "en", 403);
    expect(html).not.toContain("Onboarding");
    expect(html).not.toContain("notebook-book-shell");
    expect(html).toMatch(/You don't have access to this/i);
    for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
  });
});

let railSnapshot: ReturnType<typeof stubRailSnapshot>;
beforeEach(() => {
  railSnapshot = stubRailSnapshot();
});
afterEach(() => railSnapshot.mockRestore());
