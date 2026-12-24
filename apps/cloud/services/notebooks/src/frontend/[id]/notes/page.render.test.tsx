import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { CloudRuntime, PermissionLevel, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { selectHtml } from "../../../../../../../../tests/fixtures/select-html";
import { notebookGrant } from "../../../permissions";
import { notebooksService } from "../../../service";
import { mockNoteTree } from "../page-tree.test-fixture";
import "../_components/detail/ssr-test-plugin";

// The notes list replaces the tag page: the address is the list state, the service filters, and an old tag link leads
// to the list with the tag set.
const { default: handler } = await import("./page");
const { default: tagHandler } = await import("../tags/[tag]/page");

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
const admin = { ...user, id: "11111111-1111-4111-8111-999999999999", uid: "admin", roles: ["user", "admin"] } satisfies User;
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

const spies: Array<{ mockRestore(): void }> = [];
const track = <T extends { mockRestore(): void }>(spy: T): T => {
  spies.push(spy);
  return spy;
};
let railSnapshot: ReturnType<typeof stubRailSnapshot>;
beforeEach(() => {
  railSnapshot = stubRailSnapshot();
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  railSnapshot.mockRestore();
});

function fixtures(permission: PermissionLevel = "read", total = 1) {
  track(spyOn(cloudServices, "get")).mockResolvedValue("https://cloud.example.test");
  track(spyOn(notebooksService.notebook, "getByShortId")).mockResolvedValue(notebook);
  track(spyOn(notebooksService.notebook, "get")).mockResolvedValue(notebook);
  const check = notebooksService.notebook.permission.get;
  track(spyOn(notebooksService.notebook.permission, "get")).mockImplementation(async (params) =>
    params.permissions.rule === notebookGrant ? permission : check(params),
  );
  track(spyOn(notebooksService.workspaceEvents, "latestCursor")).mockResolvedValue("1-0");
  for (const spy of mockNoteTree([
    {
      id: "tree",
      shortId: "tree01",
      title: "Sidebar",
      position: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      lockedAt: null,
      children: [],
    },
  ]))
    track(spy);
  track(spyOn(notebooksService.attachment, "count")).mockResolvedValue(0);
  const favorites = track(spyOn(notebooksService.note.favorites, "listIds")).mockResolvedValue([]);
  track(spyOn(notebooksService.tag, "listForNotebook")).mockResolvedValue([
    { tag: "team", count: 101 },
    { tag: "garden", count: 3 },
  ]);
  track(spyOn(notebooksService.pageTemplate, "list")).mockResolvedValue({ ok: true, data: [] });
  const list = track(spyOn(notebooksService.pages, "list")).mockResolvedValue({
    items: [
      {
        shortId: "note01",
        title: "Onboarding",
        preview: "Start here",
        tags: ["team"],
        createdAt: timestamp,
        updatedAt: timestamp,
        lockedAt: null,
        parentId: null,
        hasChildren: false,
        attachmentCount: 2,
        editors: [{ kind: "user", id: user.id, name: "Jana Berger", avatarHash: null }],
      },
    ],
    total,
  });
  return { list, favorites };
}

const request = async (path: string, actor: User = user, headers: Record<string, string> = {}) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user: actor });
    c.set("accessSubject", { type: "user", userId: actor.id });
    c.set("credentialKind", "session");
    c.set("user", actor);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/notebooks/:id/notes", ...handler);
  app.get("/app/notebooks/:id/tags/:tag", ...tagHandler);
  return app.request(`https://cloud.example.test${path}`, { headers: { "Accept-Language": "en", ...headers } });
};

describe("the notes list", () => {
  test("an old tag link leads to the list with the tag, the search, the page and the mode", async () => {
    const response = await request("/app/notebooks/book01/tags/TEAM?search=plan&page=2&mode=book");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/notebooks/book01/notes?tag=team&q=plan&page=2&mode=book");
    const bare = await request("/app/notebooks/book01/tags/garden");
    expect(bare.headers.get("location")).toBe("/app/notebooks/book01/notes?tag=garden");
  });

  test("the server reads the address and filters with the person's access, and the first picture shows the notes", async () => {
    const { list } = fixtures("read", 101);
    const response = await request("/app/notebooks/book01/notes?tag=team&q=plan&page=2&mode=book");
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith({
      notebookId: notebook.id,
      userId: user.id,
      favorite: undefined,
      tag: "team",
      search: "plan",
      sort: "updated",
      direction: "desc",
      offset: 50,
      limit: 50,
    });
    const html = await response.text();
    expect(html.match(/data-k2-part="Workspace"/g)).toHaveLength(1);
    expect(html).toContain('data-k2-part="FilterBar"');
    const counts = await selectHtml(html, '[data-k2-part="Tabs"] a .k2-tab-count');
    expect(counts.map((count) => count.text)).toEqual(["101"]);
    expect(await selectHtml(html, '[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count')).toHaveLength(1);
    expect(html).toContain("Onboarding");
    // no figures above the list (notebooks-v2-mockup): the list leads
    expect(html).not.toContain('data-k2-part="Cells"');
    // the row: the note's title, its first sentence, and who changed it last
    expect(html).toContain("Jana Berger");
    // a reader keeps Book: the note opens in Book
    expect(html).toContain('href="/app/notebooks/book01/notes/note01?mode=book"');
    // readers cannot create notes
    expect(html).not.toMatch(/New note(?!book)/);
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("a tag no note carries any more says so; beside a search it stays a missing match", async () => {
    const { list } = fixtures();
    list.mockResolvedValue({ items: [], total: 0 });
    const empty = async (query: string) => {
      const html = await (await request(`/app/notebooks/book01/notes?${query}`)).text();
      const [title] = await selectHtml(html, '[data-k2-part="Empty"] h2');
      const [sentence] = await selectHtml(html, '[data-k2-part="Empty"] .k2-state-text');
      return [title?.text, sentence?.text];
    };
    const reset = "You can reset the filters to see all notes.";
    expect(await empty("tag=garden")).toEqual(["No note with this tag", reset]);
    expect(await empty("tag=garden&q=plan")).toEqual(["No matching notes", reset]);
    // a search alone names its words and clears only itself
    expect(await empty("q=plan")).toEqual(["No results for “plan”", "You can clear the search or enter another term."]);
    // a reader has no first note to write
    expect(await empty("")).toEqual(["No notes yet", "The notes of this notebook appear here."]);
  });

  test("the table requests only stars for rendered rows and shows them on arrival", async () => {
    const { favorites } = fixtures("write");
    favorites.mockResolvedValue([{ noteId: "note01", createdAt: timestamp }]);
    const response = await request("/app/notebooks/book01/notes");
    expect(response.status).toBe(200);
    expect(favorites).toHaveBeenCalledTimes(1);
    expect(favorites).toHaveBeenCalledWith({ notebookId: notebook.id, userId: user.id, shortIds: ["note01", "tree01"] });
    expect(await selectHtml(await response.text(), '.nb-acts button[aria-pressed="true"]')).toHaveLength(1);
  });

  test("favorites are a view; a page past the end opens the last page", async () => {
    const { list } = fixtures("write", 3);
    const favorites = await request("/app/notebooks/book01/notes?view=favorites");
    expect(favorites.status).toBe(200);
    const active = await selectHtml(await favorites.text(), '[data-k2-part="Tabs"] [aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0]?.text).toContain("Favorites");
    expect(active[0]?.text).toContain("3");
    expect(list.mock.calls.at(-1)?.[0]).toMatchObject({ favorite: true, tag: null, search: null, offset: 0 });
    const read = await request("/app/notebooks/book01/notes?mode=readonly");
    expect(await read.text()).toContain('href="/app/notebooks/book01/notes/note01?mode=readonly"');
    const past = await request("/app/notebooks/book01/notes?page=9");
    expect(past.status).toBe(302);
    expect(past.headers.get("location")).toBe("/app/notebooks/book01/notes");
  });

  test("a global administrator reads the list without a notebook grant", async () => {
    const { list } = fixtures("none");
    const response = await request("/app/notebooks/book01/notes", admin);
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalled();
  });

  test("an open notebook gets the requested table page and only its stars, without reading the tree", async () => {
    const { list, favorites } = fixtures("write", 101);
    favorites.mockResolvedValue([{ noteId: "note01", createdAt: timestamp }]);
    const path = "/app/notebooks/book01/notes?tag=team&page=2&mode=write";
    const response = await request(path, user, { "X-Notebook-Listing": "1" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")?.toLowerCase()).toContain("x-notebook-listing");
    expect(await response.json()).toMatchObject({
      userId: user.id,
      notebookId: notebook.shortId,
      permission: "write",
      presentationMode: "write",
      listing: { kind: "notes", page: 2, total: 101, graphBack: path, items: [{ shortId: "note01", favorite: true }] },
    });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ tag: "team", offset: 50, limit: 50 }));
    expect(favorites).toHaveBeenCalledWith({ notebookId: notebook.id, userId: user.id, shortIds: ["note01"] });
    expect(notebooksService.note.sidebar.tree).not.toHaveBeenCalled();
    expect(notebooksService.workspaceEvents.latestCursor).not.toHaveBeenCalled();
  });

  test("without access the list is not read", async () => {
    const { list, favorites } = fixtures("none");
    const response = await request("/app/notebooks/book01/notes?tag=team");
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("Onboarding");
    const pane = await request("/app/notebooks/book01/notes?tag=team", user, { "X-Notebook-Listing": "1" });
    expect(pane.status).toBe(403);
    expect(await pane.text()).not.toContain("Onboarding");
    expect(list).not.toHaveBeenCalled();
    expect(favorites).not.toHaveBeenCalled();
  });
});
