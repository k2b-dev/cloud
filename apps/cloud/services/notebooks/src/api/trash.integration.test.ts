import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityExecutionContext, UserSchema } from "@k2b/cloud/contracts";
import * as server from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { generateSpecs } from "hono-openapi";
import { databaseSuite, testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import { notebooksCapabilities } from "../capabilities";
import { NOTE_DELETE_ADMIN_ONLY } from "../lib/note-delete-permission";
import { NOTE_TRASHED_WITH_PARENT } from "../lib/trash";
import { migrate } from "../migrate";
import { testPermissions, withAuthority } from "../permissions.test-fixture";
import { notebooksService } from "../service";
import { exportNotebookZip } from "../service/export";

// The sweep asks every route several times, more often than a person may within a minute.
spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
const { default: notebooksApi } = await import(".");

const suite = databaseSuite();
setDefaultTimeout(60_000);

type Role = "admin" | "writer" | "reader" | "outsider";
type Call = (path: string, init?: { method?: string; body?: unknown; locale?: string }) => Promise<Response>;

const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
const users = {} as Record<Role, string>;
const as = {} as Record<Role, Call>;
const accountIds: string[] = [];

const grant = async (permission: "read" | "write" | "admin", userId: string | null) => {
  const [access] = userId
    ? await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id`
    : await sql<{ id: string }[]>`INSERT INTO auth.access (authenticated_only, permission) VALUES (false, ${permission}) RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${access!.id}::uuid)`;
  return access!.id;
};

const createNote = async (contentMd: string, parentId?: string) => {
  const created = await notebooksService.note.create({ data: { notebookId: notebook.id, contentMd, parentId }, creatorId: users.writer });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};

const context = (userId: string): CapabilityExecutionContext => {
  const user = UserSchema.parse({
    id: userId,
    uid: `trash-${userId}`,
    provider: "local",
    profile: "user",
    roles: ["user"],
    displayName: "Trash reader",
    givenname: "Trash",
    sn: "Reader",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  });
  return withAuthority({
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId },
    user,
    locale: "en",
    requestId: "trash-test",
    origin: "app",
    signal: new AbortController().signal,
  });
};

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Trash test')`;
  for (const role of ["admin", "writer", "reader", "outsider"] as const) {
    const uid = `trash-${role}-${crypto.randomUUID().slice(0, 8)}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${uid}, 'local', 'user', ${`The ${role}`}) RETURNING id`;
    users[role] = user!.id;
    // A key of this person, so the calls carry exactly the person's permission.
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${uid}, 'user_delegated', ${user!.id}::uuid) RETURNING id`;
    accountIds.push(account!.id);
    const key = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: uid,
      scopes: ["openid", "read", "write", "admin"],
    });
    if (!key.ok) throw new Error(key.error.message);
    const authorization = `Bearer ${key.data.token}`;
    as[role] = async (path, init) =>
      notebooksApi.request(path, {
        method: init?.method ?? "GET",
        headers: {
          authorization,
          ...(init?.locale ? { "accept-language": init.locale } : {}),
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
  }
  await grant("admin", users.admin);
  await grant("write", users.writer);
  await grant("read", users.reader);
});

afterAll(async () => {
  if (!testInfra.database) return;
  await sql`DELETE FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid`;
  for (const id of accountIds) {
    await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  }
  for (const id of Object.values(users)) {
    await sql`DELETE FROM auth.access WHERE user_id = ${id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  }
});

suite("the trash of a notebook", () => {
  test("no reader shows a note in the trash, and every one shows it again after restoring", async () => {
    const parent = await createNote("# Station\n\nAll birds.\n");
    const bird = await createNote("# Zebrafink\n\nA zebrafink sings. #zebratag\n", parent.id);
    const child = await createNote("# Zebrafink eggs\n\nFive zebra eggs.\n", bird.id);
    const file = await notebooksService.attachment.upload({
      notebookId: notebook.id,
      filename: "zebra.txt",
      mimeType: "text/plain",
      content: new TextEncoder().encode("zebra file"),
      userId: users.writer,
    });
    const own = `# Zebrafink\n\nA zebrafink sings. #zebratag\n\n[zebra.txt](attach://${file.shortId})\n\n[Station](note://${parent.shortId})\n`;
    const listing = `# List\n\n[bird](note://${bird.shortId}#nest)\n\n\`\`\`query\nfrom: all\n\`\`\`\n`;
    const list = await createNote(listing);
    await sql`UPDATE notebooks.notes SET content_md = ${own} WHERE id = ${bird.id}::uuid`;
    await notebooksService.noteRefs.reindexNotebook({ notebookId: notebook.id });
    await notebooksService.note.favorites.set({ notebookId: notebook.id, noteId: bird.id, userId: users.writer, favorite: true });
    const comment = await as.writer(`/${notebook.shortId}/notes/${bird.shortId}/comments`, {
      method: "POST",
      body: { content: "zebra comment" },
    });
    expect(comment.status).toBeLessThan(300);
    const commentId = ((await comment.json()) as { id: string }).id;
    await sql`UPDATE notebooks.notebooks SET homepage_note_id = ${bird.id}::uuid WHERE id = ${notebook.id}::uuid`;

    // The words of the two notes; their IDs too, except where the text of a live note names one in a link.
    const place = (text: string) => {
      const rest = text.replaceAll(/note:\/\/[0-9A-Za-z]{6}|\/notes\/[0-9A-Za-z]{6}/g, "");
      const at = Math.max(
        ...[bird.id, bird.shortId, child.id, child.shortId].map((id) => rest.indexOf(id)),
        rest.toLowerCase().indexOf("zebra"),
      );
      return at < 0 ? null : rest.slice(Math.max(0, at - 80), at + 40);
    };
    const names = (text: string) => place(text) !== null;

    const href = encodeURIComponent(`/app/notebooks/${notebook.shortId}/notes/${bird.shortId}`);
    /** What a route needs in its query to answer. A new route that answers 400 in this test needs a line here. */
    const queries: Record<string, string[]> = {
      "/search": ["q=zebrafink"],
      "/{id}/search": ["q=zebrafink", "tags=zebratag"],
      "/{id}/titles": ["q=zebra", ""],
      "/{id}/resolve": ["path=station/zebrafink"],
      "/{id}/note-list": ["page=1&sort=updated&direction=desc", "page=1&sort=title&direction=asc&favorite=yes"],
      "/{id}/route-state": [`href=${href}`],
      "/{id}/book": [`href=${encodeURIComponent(`/app/notebooks/${notebook.shortId}/notes/${list.shortId}?mode=book`)}`],
      "/{id}/tree/levels": ["", `levels=:0:20,${parent.shortId}:0:20,${bird.shortId}:0:20`, "levels=:0:20&book=1"],
      "/{id}/tree/list": ["view=recents", "view=favorites", "view=tag&tag=zebratag"],
      "/{id}/graph": ["", `around=${parent.shortId}`],
      // answers only a signed-in page, never a key like this one; the page tests cover it
      "/{id}/notes/{noteId}/document": [`expectedUserId=${users.reader}`],
      "/{id}/notes/{noteId}/links": [`ids=${parent.shortId}`],
      "/{id}/notes/{noteId}/version-before": ["before=2100-01-01T00:00:00Z"],
    };
    const spec = (await generateSpecs(notebooksApi)) as unknown as { paths: Record<string, Record<string, unknown>> };
    const gets = Object.entries(spec.paths)
      .filter(([path, methods]) => methods.get && !path.startsWith("/admin") && !path.startsWith("/{id}/trash"))
      .flatMap(([path]) => (queries[path] ?? [""]).map((query) => ({ path, query })));
    expect(gets.length).toBeGreaterThan(35);

    const places = new Map<string, string>();
    const readRoutes = async () => {
      places.clear();
      const shown: string[] = [];
      const unanswered: string[] = [];
      // Once about the deleted note, and once about the notes that stay and name it.
      for (const { path, query } of gets)
        for (const [about, noteId] of path.includes("{noteId}")
          ? [["it", bird.shortId] as const, ["its parent", parent.shortId] as const, ["the note that links to it", list.shortId] as const]
          : [["", ""] as const]) {
          const url = path
            .replace("{id}", notebook.shortId)
            .replace("{noteId}", noteId)
            .replace("{attId}", file.shortId)
            .replace("{commentId}", commentId)
            .replace(/\{\w+\}/g, crypto.randomUUID());
          const response = await as.reader(`${url}${query ? `?${query}` : ""}`);
          const label =
            `${path}${query && !query.includes(notebook.shortId) ? `?${query.replaceAll(/[0-9A-Za-z]{6}:0/g, "x:0")}` : ""} ${about}`.trim();
          if (response.status === 400 && !/Id\}$|Id\}\//.test(path.replace("{noteId}", "")))
            unanswered.push(`${label} needs its query in this test: ${await response.clone().text()}`);
          if (response.status >= 500 && response.status !== 503) unanswered.push(`${label} failed: ${await response.clone().text()}`);
          // An answer that there is nothing here repeats what was asked for, and so does an empty level of the tree.
          if (response.status === 404) continue;
          const body = Buffer.from(await response.arrayBuffer()).toString("latin1");
          // `linkedIds` names the links in the shown note's own text, as the text itself does.
          const found = place(body.replace(`"parentId":"${bird.shortId}","total":0`, "").replace(/"linkedIds":\[[^\]]*\]/, ""));
          if (found === null) continue;
          shown.push(label);
          places.set(label, found);
        }
      expect(unanswered).toEqual([]);
      return shown.sort();
    };

    /** One input for every capability query, which the assistant and other apps read. */
    const inputs: Record<keyof typeof notebooksCapabilities.queries, Record<string, unknown>> = {
      "notebook.containers": {},
      "annotation.list": { noteId: bird.shortId },
      "annotation.read": { id: crypto.randomUUID() },
      "annotation.replies": { noteId: bird.shortId, annotationId: crypto.randomUUID() },
      "notebook.activity": { container: notebook.shortId },
      "note.preview": { noteId: list.shortId },
      "notebook.search": {
        query: "",
        tags: [],
        limit: 2,
        refs: [
          { type: "notebooks.note", id: bird.shortId },
          { type: "notebooks.note", id: child.shortId },
        ],
      },
      "note.search": { query: "zebrafink", tags: [], limit: 20 },
      recent: {},
      "notebook.list": {},
      "notebook.browse": {},
      "notebook.read": { id: notebook.shortId },
      "note.tree": { notebookId: notebook.shortId },
      "note.children": { notebookId: notebook.shortId, parentId: parent.shortId },
      "note.read": { id: bird.shortId },
      "note.links": { noteId: parent.shortId, direction: "incoming" },
      "comment.list": { noteId: bird.shortId },
      "comment.browse": { noteId: bird.shortId },
      "comment.read": { id: commentId },
      "template.list": { notebookId: notebook.shortId },
      "tag.list": { notebookId: notebook.shortId },
      "tag.notes": { notebookId: notebook.shortId, tag: "zebratag" },
    };
    const readCapabilities = async () => {
      const shown: string[] = [];
      for (const [name, query] of Object.entries(notebooksCapabilities.queries)) {
        const input = query.input.safeParse(inputs[name as keyof typeof inputs]);
        if (!input.success) throw new Error(`${name} needs its input in this test: ${input.error.message}`);
        const result = await (query.run as (input: unknown, context: CapabilityExecutionContext) => Promise<unknown>)(
          input.data,
          context(users.writer),
        );
        if (names(JSON.stringify(result))) shown.push(name);
      }
      return shown.sort();
    };

    const readServices = async () => {
      const readable = await notebooksCapabilities.types.note.access.readable({
        id: bird.shortId,
        container: { type: "notebooks.notebook", id: notebook.shortId },
        principals: [{ type: "user", userId: users.reader }],
      });
      const zip = await exportNotebookZip({ notebookId: notebook.id });
      const figures = await notebooksService.figures.attachments({ notebookId: notebook.id, timeZone: "UTC", now: new Date() });
      const files = await notebooksService.attachment.listPaginated({ notebookId: notebook.id, pagination: { page: 1, perPage: 20 } });
      const scope = { notebookId: notebook.id, sort: "title" as const, locale: "en", homepageId: bird.id };
      const state = (await (await as.reader(`/${notebook.shortId}/workspace-state`)).json()) as Record<string, unknown>;
      return {
        readable: readable.length,
        export: names(Buffer.from(zip!.zip).toString("latin1")),
        figures: figures.count,
        attachments: await notebooksService.attachment.count({ notebookId: notebook.id }),
        files: names(JSON.stringify(files)),
        sidebar: names(JSON.stringify(await notebooksService.note.sidebar.tree({ ...scope, selectedNoteId: bird.id, showsTrash: false }))),
        bookSidebar: names(JSON.stringify(await notebooksService.note.sidebar.book({ ...scope, selectedNoteId: null }))),
        first: (await notebooksService.note.sidebar.firstNote({ ...scope, book: true })) === bird.shortId,
        recents: names(JSON.stringify(await notebooksService.note.recentForUser({ userId: users.writer, limit: 20 }))),
        // For a reader, whose sidebar has no trash: no count either.
        trashCount: state.trashCount,
      };
    };

    const noteCount = async () =>
      ((await (await as.reader(`/${notebook.shortId}/workspace-state`)).json()) as { noteCount: number }).noteCount;
    const notes = await noteCount();
    const before = { routes: await readRoutes(), capabilities: await readCapabilities(), services: await readServices() };
    // The sweep only proves something where the note shows before it is deleted.
    expect(before.routes.length).toBeGreaterThan(25);
    expect(before.capabilities).toContain("note.search");
    expect(before.capabilities.length).toBeGreaterThan(12);
    expect(before.services).toEqual({
      readable: 1,
      export: true,
      figures: 1,
      attachments: 1,
      files: true,
      sidebar: true,
      bookSidebar: true,
      first: true,
      recents: true,
      trashCount: null,
    });

    expect((await as.writer(`/${notebook.shortId}/notes/${bird.shortId}`, { method: "DELETE" })).status).toBe(200);
    expect(await noteCount()).toBe(notes - 2);
    await readRoutes();
    expect(Object.fromEntries(places)).toEqual({});
    expect(await readCapabilities()).toEqual([]);
    expect(await readServices()).toEqual({
      readable: 0,
      export: false,
      figures: 0,
      attachments: 0,
      files: false,
      sidebar: false,
      bookSidebar: false,
      first: false,
      recents: false,
      trashCount: null,
    });

    expect((await as.writer(`/${notebook.shortId}/trash/${bird.shortId}/restore`, { method: "POST" })).status).toBe(200);
    expect({ routes: await readRoutes(), capabilities: await readCapabilities(), services: await readServices() }).toEqual(before);
  });

  test("a notebook whose home page is in the trash can be changed, and has its home page again after restoring", async () => {
    const path = `/${notebook.shortId}`;
    const home = await createNote("# Welcome\n");
    const change = async (body: Record<string, unknown>) => {
      const response = await as.admin(path, { method: "PATCH", body });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    expect(await change({ homepageNoteId: home.shortId })).toMatchObject({ status: 200, body: { homepageNoteId: home.shortId } });
    expect((await as.writer(`${path}/notes/${home.shortId}`, { method: "DELETE" })).status).toBe(200);

    // No change that leaves the home page alone asks for it.
    for (const body of [{ name: "Renamed" }, { noteDeletePermission: "admin" }, { description: "New words", icon: "ti ti-book" }])
      expect(await change(body)).toMatchObject({ status: 200, body: { ...body, homepageNoteId: null } });
    // A note in the trash cannot be chosen.
    expect((await change({ homepageNoteId: home.shortId })).status).toBe(404);
    expect(await (await as.admin(path)).json()).toMatchObject({ name: "Renamed", noteDeletePermission: "admin", homepageNoteId: null });

    expect((await as.admin(`${path}/trash/${home.shortId}/restore`, { method: "POST" })).status).toBe(200);
    expect(await (await as.admin(path)).json()).toMatchObject({ name: "Renamed", homepageNoteId: home.shortId });

    // Somebody who picks another home page, or none, meanwhile keeps that choice.
    expect((await as.admin(`${path}/notes/${home.shortId}`, { method: "DELETE" })).status).toBe(200);
    expect((await change({ homepageNoteId: null, noteDeletePermission: "write" })).status).toBe(200);
    expect((await as.admin(`${path}/trash/${home.shortId}/restore`, { method: "POST" })).status).toBe(200);
    expect(await (await as.admin(path)).json()).toMatchObject({ homepageNoteId: null });
  });

  test("the notes table counts without the deleted note and the notes below it, and with them after restoring", async () => {
    const path = `/${notebook.shortId}`;
    const station = await createNote("# Aviary\n\naviary\n");
    const finch = await createNote("# Finch\n\naviary\n", station.id);
    const eggs = await createNote("# Eggs\n\naviary\n", finch.id);
    const read = async (query = "") => {
      const response = await as.reader(`${path}/note-list?page=1&sort=title&direction=asc&q=aviary${query}`);
      const { items, ...rest } = (await response.json()) as { items: Array<{ id: string }>; total?: number };
      return { ids: items.map((item) => item.id), ...rest };
    };
    const all = { ids: [station.shortId, eggs.shortId, finch.shortId], page: 1, hasMore: false };
    expect(await read()).toEqual(all);
    expect(await read("&total=yes")).toEqual({ ...all, total: 3 });
    expect((await as.writer(`${path}/notes/${finch.shortId}`, { method: "DELETE" })).status).toBe(200);
    expect(await read("&total=yes")).toEqual({ ...all, ids: [station.shortId], total: 1 });
    expect((await as.writer(`${path}/trash/${finch.shortId}/restore`, { method: "POST" })).status).toBe(200);
    expect(await read("&total=yes")).toEqual({ ...all, total: 3 });
  });

  test("the page of a deleted note names only the notes that were deleted with it", async () => {
    const path = `/${notebook.shortId}`;
    const [above, moved] = [await createNote("# Above\n"), await createNote("# Moved\n")];
    const below = await createNote("# Below\n", above.id);
    for (const target of [above, moved])
      expect((await as.writer(`${path}/notes/${target.shortId}`, { method: "DELETE" })).status).toBe(200);
    // An older server of a running update does not know the trash and moves one deleted note below another.
    await sql`UPDATE notebooks.notes SET parent_id = ${above.id}::uuid WHERE id = ${moved.id}::uuid`;
    expect(await (await as.writer(`${path}/trash/${above.shortId}`)).json()).toMatchObject({
      children: [{ id: below.shortId, title: "Below" }],
    });
    for (const target of [above, moved])
      expect((await as.writer(`${path}/trash/${target.shortId}`, { method: "DELETE" })).status).toBe(200);
  });

  test("who may delete a note may restore it and delete it for good, and nobody else gains anything", async () => {
    const path = `/${notebook.shortId}`;
    const plan = await createNote("# Plan\n\nSecret plan.\n");
    const below = await createNote("# Detail\n", plan.id);
    const trashPath = `${path}/trash/${plan.shortId}`;
    const everyRoute = (call: Call) =>
      Promise.all([
        call(`${path}/trash`),
        call(trashPath),
        call(`${trashPath}/restore`, { method: "POST" }),
        call(trashPath, { method: "DELETE" }),
      ]).then((responses) => responses.map((response) => response.status));

    // A note outside the trash is not reachable through it.
    expect((await as.admin(trashPath)).status).toBe(404);
    expect((await as.admin(trashPath, { method: "DELETE" })).status).toBe(404);

    const deleted = await as.writer(`${path}/notes/${plan.shortId}`, { method: "DELETE" });
    expect(await deleted.json()).toEqual({ message: "2 notes moved to the trash", notes: 2 });

    expect(await everyRoute(as.reader)).toEqual([403, 403, 403, 403]);
    expect(await everyRoute(as.outsider)).toEqual([404, 404, 404, 404]);
    expect((await notebooksApi.request(`${path}/trash`)).status).toBe(401);

    const list = (await (await as.writer(`${path}/trash`)).json()) as { data: Array<Record<string, unknown>>; notes: number };
    expect(list.notes).toBe(2);
    expect(list.data).toEqual([
      expect.objectContaining({
        id: plan.shortId,
        title: "Plan",
        subnotes: 1,
        deletedBy: expect.stringMatching(/^trash-writer-/),
      }) as Record<string, unknown>,
    ]);
    expect(new Date(String(list.data[0]!.expiresAt)).getTime() - new Date(String(list.data[0]!.deletedAt)).getTime()).toBe(30 * 86_400_000);
    expect(await (await as.writer(trashPath)).json()).toMatchObject({
      contentMd: "# Plan\n\nSecret plan.\n",
      children: [{ id: below.shortId, title: "Detail" }],
    });

    // Nothing writes to a note in the trash.
    for (const [method, route, body] of [
      ["PATCH", "/content", { operations: [{ kind: "append", content: "more\n" }] }],
      ["POST", "/lock", undefined],
      ["POST", "/move", { parentId: null }],
      ["POST", "/comments", { content: "hello" }],
      ["PATCH", "/appearance", { icon: "ti:star" }],
      ["DELETE", "", undefined],
    ] as const)
      expect({ route, status: (await as.admin(`${path}/notes/${plan.shortId}${route}`, { method, body })).status }).toEqual({
        route,
        status: 404,
      });
    // Nor is there a way to put a new note below it.
    expect((await as.admin(`${path}/notes`, { method: "POST", body: { parentId: plan.shortId } })).status).toBeGreaterThanOrEqual(400);

    // A note deleted with the note above it comes back, or goes, only with that note.
    for (const method of ["POST", "DELETE"] as const) {
      const refused = await as.writer(`${path}/trash/${below.shortId}${method === "POST" ? "/restore" : ""}`, { method, locale: "de" });
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: NOTE_TRASHED_WITH_PARENT, message: expect.stringContaining("Notiz darüber") });
    }

    // Deleting is reserved for admins now, so restoring and deleting for good are as well; writers still read.
    expect((await as.admin(path, { method: "PATCH", body: { noteDeletePermission: "admin" } })).status).toBe(200);
    expect((await as.writer(trashPath)).status).toBe(200);
    for (const response of [
      await as.writer(`${trashPath}/restore`, { method: "POST" }),
      await as.writer(trashPath, { method: "DELETE" }),
    ]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: NOTE_DELETE_ADMIN_ONLY });
    }
    // The service holds the same rule for every caller, also across notebooks.
    const direct = { shortId: plan.shortId, notebookId: notebook.id };
    expect(
      await notebooksService.note.trash.restore({ ...direct, permissions: testPermissions(users.reader), locale: "en" }),
    ).toMatchObject({ ok: false, error: { status: 403 } });
    const other = crypto.randomUUID();
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${other}::uuid, ${testShortId()}, 'Other')`;
    try {
      const permissions = testPermissions(users.outsider, true);
      expect(await notebooksService.note.trash.deleteForGood({ ...direct, notebookId: other, permissions })).toMatchObject({
        ok: false,
        error: { status: 404 },
      });
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${other}::uuid`;
    }

    const restored = await as.admin(`${trashPath}/restore`, { method: "POST" });
    expect(await restored.json()).toEqual({ id: plan.shortId, title: "Plan", notes: 2, movedToTop: false });
    expect((await as.reader(`${path}/notes/${below.shortId}`)).status).toBe(200);

    expect((await as.admin(path, { method: "PATCH", body: { noteDeletePermission: "write" } })).status).toBe(200);
    expect((await as.writer(`${path}/notes/${plan.shortId}`, { method: "DELETE" })).status).toBe(200);
    const gone = await as.writer(trashPath, { method: "DELETE" });
    expect(await gone.json()).toEqual({ message: "2 notes deleted for good" });
    expect((await as.writer(trashPath)).status).toBe(404);
    expect(await sql`SELECT 1 FROM notebooks.notes WHERE id IN (${plan.id}::uuid, ${below.id}::uuid)`).toHaveLength(0);
  });

  test("before a file is deleted, the notes in the trash that use it are counted, for people who may see them", async () => {
    const upload = (filename: string, mimeType: string) =>
      notebooksService.attachment.upload({
        notebookId: notebook.id,
        filename,
        mimeType,
        content: new TextEncoder().encode(filename),
        userId: users.writer,
      });
    const file = await upload("rings.txt", "text/plain");
    const cover = await upload("nest.webp", "application/octet-stream");
    const note = await createNote(`# Rings\n\n[rings.txt](attach://${file.shortId})\n`);
    await sql`UPDATE notebooks.notes SET cover_kind = 'image', cover_value = ${cover.shortId} WHERE id = ${note.id}::uuid`;
    await notebooksService.noteRefs.reindexNotebook({ notebookId: notebook.id });
    const usage = async (call: Call) => {
      const answers: unknown[] = [];
      for (const { shortId } of [file, cover]) answers.push(await (await call(`/${notebook.shortId}/attachments/${shortId}/usage`)).json());
      return answers;
    };
    const both = (count: number, trashed: number) => [
      { count, trashed },
      { count, trashed },
    ];
    expect(await usage(as.writer)).toEqual(both(1, 0));
    expect(await usage(as.reader)).toEqual(both(1, 0));

    expect((await as.writer(`/${notebook.shortId}/notes/${note.shortId}`, { method: "DELETE" })).status).toBe(200);
    expect(await usage(as.writer)).toEqual(both(1, 1));
    expect(await usage(as.reader)).toEqual(both(0, 0));

    const second = await createNote(`# Rings again\n\n[rings.txt](attach://${file.shortId})\n`);
    await notebooksService.noteRefs.reindexNotebook({ notebookId: notebook.id });
    expect((await usage(as.writer))[0]).toEqual({ count: 2, trashed: 1 });
    expect((await usage(as.reader))[0]).toEqual({ count: 1, trashed: 0 });
    await sql`DELETE FROM notebooks.notes WHERE id = ${second.id}::uuid`;

    // Nobody can restore it any more, also before the next cleanup.
    await sql`UPDATE notebooks.notes SET trashed_at = now() - interval '31 days' WHERE id = ${note.id}::uuid`;
    expect(await usage(as.writer)).toEqual(both(0, 0));
  });

  test("an open link to a note and its files stops working in the trash and works again after restoring", async () => {
    const access = await grant("read", null);
    try {
      const file = await notebooksService.attachment.upload({
        notebookId: notebook.id,
        filename: "price.txt",
        mimeType: "text/plain",
        content: new TextEncoder().encode("price list"),
        userId: users.writer,
      });
      const contentMd = `# Prices\n\n[price.txt](attach://${file.shortId})\n`;
      const note = await createNote(contentMd);
      await notebooksService.noteRefs.reindexNotebook({ notebookId: notebook.id });
      const links = [`/notes/${note.shortId}/content`, `/attachments/${file.shortId}`, `/attachments/${file.shortId}/content`];
      const open = async (call: Call) => {
        const statuses: number[] = [];
        for (const link of links) statuses.push((await call(`/${notebook.shortId}${link}`)).status);
        return statuses;
      };
      // Somebody without a grant of their own, who only has the open link.
      expect(await open(as.outsider)).toEqual([200, 200, 200]);
      expect((await as.writer(`/${notebook.shortId}/notes/${note.shortId}`, { method: "DELETE" })).status).toBe(200);
      expect(await open(as.outsider)).toEqual([404, 404, 404]);
      expect(await open(as.reader)).toEqual([404, 404, 404]);
      // Who may read the note in the trash also sees its pictures.
      expect(await open(as.writer)).toEqual([404, 200, 200]);
      // A text that names the file finds it only when it is itself in the trash.
      const named = { shortIds: [file.shortId], notebookId: notebook.id };
      expect(await notebooksService.attachment.listByShortIds(named)).toEqual([]);
      expect(await notebooksService.attachment.listByShortIds({ ...named, trash: true })).toHaveLength(1);

      // A file that another note shows as well stays.
      const second = await createNote(contentMd);
      await notebooksService.noteRefs.reindexNotebook({ notebookId: notebook.id });
      expect(await open(as.outsider)).toEqual([404, 200, 200]);
      expect(await notebooksService.attachment.listByShortIds(named)).toHaveLength(1);
      await sql`DELETE FROM notebooks.notes WHERE id = ${second.id}::uuid`;

      expect((await as.writer(`/${notebook.shortId}/trash/${note.shortId}/restore`, { method: "POST" })).status).toBe(200);
      expect(await open(as.outsider)).toEqual([200, 200, 200]);
    } finally {
      await sql`DELETE FROM auth.access WHERE id = ${access}::uuid`;
    }
  });
});
