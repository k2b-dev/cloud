import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { selectHtml } from "../../../../../../../../tests/fixtures/select-html";
import { notebooksService } from "../../../service";
import { mockNoteTree } from "../page-tree.test-fixture";
import "../_components/detail/ssr-test-plugin";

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

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test("readers cannot enter the attachments workspace through a direct URL", async () => {
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook.permission, "get").mockResolvedValue("read"));
  const tree = spyOn(notebooksService.note.sidebar, "tree");
  const attachments = spyOn(notebooksService.attachment, "listPaginated");
  spies.push(tree, attachments);
  const app = new Hono<AuthContext>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    await next();
  });
  app.get("/app/notebooks/:id/attachments", ...handler);
  for (const mode of ["book", "write", "readonly"]) {
    const response = await app.request("https://cloud.example.test/app/notebooks/book01/attachments?mode=" + mode);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/notebooks/book01?mode=book");
  }
  const pane = await app.request("https://cloud.example.test/app/notebooks/book01/attachments", { headers: { "X-Notebook-Listing": "1" } });
  expect(pane.status).toBe(302);
  expect(pane.headers.get("location")).toBe("/app/notebooks/book01?mode=book");
  expect(tree).not.toHaveBeenCalled();
  expect(attachments).not.toHaveBeenCalled();
});

test("attachments render their current sidebar destination and the v2 empty state, preserving search and presentation", async () => {
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook.permission, "get").mockResolvedValue("write"));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(...mockNoteTree([]));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  const figures = spyOn(notebooksService.figures, "attachments").mockResolvedValue({
    days: Array.from({ length: 30 }, (_, index) => (index === 29 ? 3 : 0)),
    count: 401,
    bytes: 52_428_800,
    added: 3,
  });
  spies.push(figures);
  spies.push(
    spyOn(notebooksService.attachment, "listPaginated").mockResolvedValue({
      items: [],
      total: 401,
      page: 1,
      perPage: 200,
      hasNext: true,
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
  app.get("/app/notebooks/:id/attachments", ...handler);
  const path = "/app/notebooks/book01/attachments?mode=write&search=team&type=pdf";
  const pane = await app.request(`https://cloud.example.test${path}`, { headers: { "X-Notebook-Listing": "1" } });
  expect(pane.status).toBe(200);
  expect(pane.headers.get("cache-control")).toContain("no-store");
  expect(pane.headers.get("vary")?.toLowerCase()).toContain("x-notebook-listing");
  expect(await pane.json()).toMatchObject({
    userId: user.id,
    permission: "write",
    notebookId: notebook.shortId,
    listing: { kind: "attachments", fileType: "pdf", search: "team", page: 1, total: 401, graphBack: path },
  });
  expect(notebooksService.note.sidebar.tree).not.toHaveBeenCalled();
  expect(notebooksService.workspaceEvents.latestCursor).not.toHaveBeenCalled();
  expect(notebooksService.attachment.listPaginated).toHaveBeenCalledWith({
    notebookId: notebook.id,
    pagination: { page: 1, perPage: 200 },
    filter: { query: "team", type: "pdf" },
  });
  for (const mode of ["write", "readonly"]) {
    for (const search of ["", "&search=team"]) {
      const response = await app.request(`https://cloud.example.test/app/notebooks/book01/attachments?mode=${mode}${search}`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain(`/app/notebooks/book01/attachments?mode=${mode}${search ? "&amp;search=team" : ""}&amp;page=2`);
      expect(html).toContain(`/app/notebooks/book01/attachments?mode=${mode}`);
      const current = await selectHtml(html, '.notebook-sidebar-views [aria-current="page"]');
      expect(current).toHaveLength(1);
      expect(current[0]?.attributes.href).toBe(`/app/notebooks/book01/attachments?mode=${mode}`);
      expect(current[0]?.text).toContain("Attachments");
      const empty = await selectHtml(html, '[data-k2-part="Empty"]');
      expect(empty).toHaveLength(1);
      expect(await selectHtml(html, '[data-k2-part="Empty"] svg[data-name="' + (search ? "search" : "upload") + '"]')).toHaveLength(1);
      const [title] = await selectHtml(html, '[data-k2-part="Empty"] h2');
      const [sentence] = await selectHtml(html, '[data-k2-part="Empty"] .k2-state-text');
      expect([title?.text, sentence?.text]).toEqual(
        search
          ? ["No results for “team”", "You can clear the search or enter another term."]
          : ["No attachments yet", "Drop files into a note or type /file there."],
      );
      // one quiet status line and no chart: all attachments and their size, or what a search found
      expect(await selectHtml(html, '[data-k2-part="Cells"]')).toEqual([]);
      const [status] = await selectHtml(html, '[data-k2-part="StatusRow"]');
      expect(status?.text).toContain("401 attachments");
    }
  }
  expect(figures).toHaveBeenCalledWith({ notebookId: notebook.id, timeZone: "UTC", now: expect.any(Date) });
});

let railSnapshot: ReturnType<typeof stubRailSnapshot>;
beforeEach(() => {
  railSnapshot = stubRailSnapshot();
});
afterEach(() => railSnapshot.mockRestore());
