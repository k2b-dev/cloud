import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import * as server from "@k2b/cloud/server";
import * as cloudServices from "@k2b/cloud/services";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { selectHtml } from "../../../../../../../../tests/fixtures/select-html";
import { notebooksService } from "../../../service";
import { mockNoteTree } from "../page-tree.test-fixture";
import "../_components/detail/ssr-test-plugin";

const { default: trashPage } = await import("./page");
const { default: notePage } = await import("../page");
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

let railSnapshot: ReturnType<typeof stubRailSnapshot>;
beforeEach(() => {
  railSnapshot = stubRailSnapshot();
});
afterEach(() => railSnapshot.mockRestore());

const entry = {
  id: "gone01",
  title: "Stocktaking",
  icon: null,
  subnotes: 1,
  deletedAt: timestamp,
  deletedBy: "Ada Renz",
  expiresAt: "2026-10-03T08:00:00.000Z",
};
const TEXT = "Count hall 2 on Friday";

/** The pages as a person with this permission gets them: one note lies in the trash, and no other exists. */
const pagesFor = (permission: "none" | "read" | "write") => {
  spies.push(...mockNoteTree([]));
  spies.push(spyOn(cloudServices, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(notebooksService.notebook, "getByShortId").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook, "get").mockResolvedValue(notebook));
  spies.push(spyOn(notebooksService.notebook.permission, "get").mockResolvedValue(permission));
  spies.push(spyOn(server, "getEffectivePermissions").mockResolvedValue([permission, permission]));
  spies.push(spyOn(notebooksService.workspaceEvents, "latestCursor").mockResolvedValue("1-0"));
  spies.push(spyOn(notebooksService.tag, "listForNotebook").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.pageTemplate, "list").mockResolvedValue({ ok: true, data: [] }));
  spies.push(spyOn(notebooksService.note.favorites, "listIds").mockResolvedValue([]));
  spies.push(spyOn(notebooksService.attachment, "count").mockResolvedValue(0));
  spies.push(spyOn(notebooksService.note, "getByShortId").mockResolvedValue(null));
  spies.push(spyOn(notebooksService.note.trash, "count").mockResolvedValue(2));
  spies.push(spyOn(notebooksService.note.trash, "has").mockImplementation(async ({ shortId }) => shortId === entry.id));
  spies.push(spyOn(notebooksService.note.trash, "list").mockResolvedValue({ items: [entry], total: 1, notes: 2 }));
  const read = spyOn(notebooksService.note.trash, "get").mockImplementation(async ({ shortId }) =>
    shortId === entry.id
      ? { internalId: notebook.id, id: entry.id, title: entry.title, contentMd: `# Stocktaking\n\n${TEXT}\n`, entry, children: [] }
      : null,
  );
  spies.push(read);
  const app = new Hono<server.AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/notebooks/:id/trash", ...trashPage);
  app.get("/app/notebooks/:id/notes/:noteId", ...notePage);
  return { read, open: (path: string) => app.request(`https://cloud.example.test/app/notebooks/book01/${path}`) };
};

test("people who may edit read the list and a note in the trash", async () => {
  const { open } = pagesFor("write");
  const list = await open("trash");
  expect(list.status).toBe(200);
  const html = await list.text();
  expect(html).toContain("Deleted by Ada Renz");
  expect(html).toContain("1 subnote");
  const [current] = await selectHtml(html, '.notebook-sidebar-frame [aria-current="page"]');
  expect(current?.attributes.href).toBe("/app/notebooks/book01/trash");
  expect(current?.text).toContain("2");

  const note = await open(`notes/${entry.id}`);
  expect(note.status).toBe(200);
  const text = await note.text();
  expect(text).toContain("In the trash");
  expect(text).toContain(TEXT);
  expect(await selectHtml(text, "[contenteditable], .cm-editor")).toHaveLength(0);
});

test("readers of the notebook learn only that the note is in the trash", async () => {
  const { open, read } = pagesFor("read");
  const note = await open(`notes/${entry.id}?mode=book`);
  expect(note.status).toBe(404);
  const html = await note.text();
  expect(html).toContain("In the trash");
  expect(html).not.toContain(entry.title);
  expect(html).not.toContain(TEXT);
  expect(read).not.toHaveBeenCalled();
  const list = await open("trash");
  expect([list.status, list.headers.get("location")]).toEqual([302, "/app/notebooks/book01?mode=book"]);

  const unknown = await open("notes/none01?mode=book");
  expect(unknown.status).toBe(404);
  expect(await unknown.text()).not.toContain("In the trash");
});

test("for everybody else a deleted note looks like every other address of the notebook", async () => {
  const { open, read } = pagesFor("none");
  const answers = await Promise.all(
    ["trash", `notes/${entry.id}`, "notes/none01"].map(async (path) => {
      const response = await open(path);
      const html = await response.text();
      return { status: response.status, trash: html.includes("In the trash"), title: html.includes(entry.title) };
    }),
  );
  for (const answer of answers) expect(answer).toEqual({ status: 403, trash: false, title: false });
  expect(read).not.toHaveBeenCalled();
});
