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
import type { PageTemplateSummary } from "../lib/page-templates";
import { migrate } from "../migrate";
import { testPermissions, withAuthority } from "../permissions.test-fixture";
import { notebooksService } from "../service";

spyOn(server, "rateLimit").mockReturnValue(async (_c, next) => next());
const { default: notebooksApi } = await import(".");

const suite = databaseSuite();
setDefaultTimeout(60_000);

type Role = "writer" | "reader";
type Call = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;

const users = {} as Record<Role, string>;
const as = {} as Record<Role, Call>;
const accountIds: string[] = [];
const notebookIds: string[] = [];

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  for (const role of ["writer", "reader"] as const) {
    const uid = `templates-${role}-${crypto.randomUUID().slice(0, 8)}`;
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${uid}, 'local', 'user', ${`The ${role}`}) RETURNING id`;
    users[role] = user!.id;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${uid}, 'user_delegated', ${user!.id}::uuid) RETURNING id`;
    accountIds.push(account!.id);
    const key = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account!.id,
      name: uid,
      scopes: ["openid", "read", "write", "admin"],
    });
    if (!key.ok) throw new Error(key.error.message);
    as[role] = async (path, init) =>
      notebooksApi.request(path, {
        method: init?.method ?? "GET",
        headers: {
          authorization: `Bearer ${key.data.token}`,
          ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
  }
});

afterAll(async () => {
  if (!testInfra.database) return;
  for (const id of notebookIds) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
  for (const id of accountIds) {
    await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
  }
  for (const id of Object.values(users)) {
    await sql`DELETE FROM auth.access WHERE user_id = ${id}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  }
});

const newNotebook = async () => {
  const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
  notebookIds.push(notebook.id);
  await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${notebook.id}::uuid, ${notebook.shortId}, 'Templates')`;
  for (const [userId, permission] of [
    [users.writer, "write"],
    [users.reader, "read"],
  ]) {
    const [access] = await sql<
      { id: string }[]
    >`INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id`;
    await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${access!.id}::uuid)`;
  }
  const path = `/${notebook.shortId}`;
  const note = async (contentMd: string, parentId?: string) => {
    const created = await notebooksService.note.create({ data: { notebookId: notebook.id, contentMd, parentId }, creatorId: users.writer });
    if (!created.ok) throw new Error(created.error);
    return created.data;
  };
  const picture = (name: string) =>
    notebooksService.attachment.upload({
      notebookId: notebook.id,
      filename: `${name}.png`,
      mimeType: "image/png",
      content: new TextEncoder().encode(`picture ${name}`),
      userId: users.writer,
    });
  const saveAsTemplate = async (noteId: string, name?: string) => {
    const response = await as.writer(`${path}/page-templates`, { method: "POST", body: { noteId, name } });
    if (response.status !== 201) throw new Error(await response.text());
    return (await response.json()) as PageTemplateSummary;
  };
  const use = async (templateId: string, place: Record<string, unknown> = {}) => {
    const response = await as.writer(`${path}/notes`, { method: "POST", body: { templateId, ...place } });
    if (response.status !== 200) throw new Error(await response.text());
    return (await response.json()) as { id: string; title: string; parentId: string | null; icon: string | null; cover: unknown };
  };
  const text = async (shortId: string, template = false) =>
    (await notebooksService.note.getWithContentByShortId({ shortId, template }))?.contentMd ?? null;
  const files = async () =>
    (
      await sql<
        { short_id: string }[]
      >`SELECT short_id FROM notebooks.attachments WHERE notebook_id = ${notebook.id}::uuid ORDER BY short_id`
    ).map((row) => row.short_id);
  const rows = async () =>
    (await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM notebooks.notes WHERE notebook_id = ${notebook.id}::uuid`)[0]!.count;
  return { ...notebook, path, note, picture, saveAsTemplate, use, text, files, rows };
};

const context = (userId: string): CapabilityExecutionContext => {
  const user = UserSchema.parse({
    id: userId,
    uid: `templates-${userId}`,
    provider: "local",
    profile: "user",
    roles: ["user"],
    displayName: "The writer",
    givenname: "The",
    sn: "Writer",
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
    requestId: "templates-test",
    origin: "app",
    signal: new AbortController().signal,
  });
};

suite("templates that are notes", () => {
  test("a template carries text, symbol, cover and files into every new note, and each note has files of its own", async () => {
    const notebook = await newNotebook();
    const trips = await notebook.note("# Trips\n");
    const [map, hills] = [await notebook.picture("map"), await notebook.picture("hills")];
    const trip = await notebook.note(`# Trip\n\n![map](attach://${map.shortId})\n\n- [ ] Pack\n`, trips.id);
    await as.writer(`${notebook.path}/notes/${trip.shortId}/appearance`, {
      method: "PATCH",
      body: { icon: "emoji:🏕️", cover: { kind: "image", value: hills.shortId } },
    });

    const template = await notebook.saveAsTemplate(trip.shortId);
    expect(template).toMatchObject({ name: "Trip", isNote: true, builtIn: false, target: { id: trips.shortId, title: "Trips" } });
    expect(await notebook.files()).toHaveLength(4);

    const made = await notebook.use(template.id);
    expect(made).toMatchObject({ title: "Trip", parentId: trips.shortId, icon: "emoji:🏕️", cover: { kind: "image" } });
    const files = await notebook.files();
    expect(files).toHaveLength(6);
    const shown = (await notebook.text(made.id))!;
    expect(shown.replace(/attach:\/\/\w+/, "attach://file")).toBe("# Trip\n\n![map](attach://file)\n\n- [ ] Pack\n");
    for (const other of [map.shortId, hills.shortId]) {
      expect(shown).not.toContain(other);
      expect(JSON.stringify(made.cover)).not.toContain(other);
    }
    // The bytes are the same.
    const copy = /attach:\/\/(\w+)/.exec(shown)![1]!;
    const content = await as.writer(`${notebook.path}/attachments/${copy}/content`);
    expect(await content.text()).toBe("picture map");

    // A place that is named wins over the template's, also the top level.
    const other = await notebook.note("# Other\n");
    expect((await notebook.use(template.id, { parentId: other.shortId })).parentId).toBe(other.shortId);
    expect((await notebook.use(template.id, { parentId: null })).parentId).toBeNull();

    // Deleting the template takes its files along, and no others.
    const before = (await notebook.files()).length;
    expect((await as.writer(`${notebook.path}/page-templates/${template.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await notebook.files()).toHaveLength(before - 2);
    expect(await notebook.text(made.id)).toBe(shown);
    expect((await as.writer(`${notebook.path}/attachments/${map.shortId}/content`)).status).toBe(200);
  });

  test("new notes go to the place of the template; it becomes the top level when that note is deleted for good", async () => {
    const notebook = await newNotebook();
    const place = await notebook.note("# Place\n");
    const template = await notebook.saveAsTemplate((await notebook.note("# Plan\n")).shortId);
    expect(template.target).toBeNull();
    const patch = (targetId: string | null) =>
      as.writer(`${notebook.path}/page-templates/${template.id}`, { method: "PATCH", body: { targetId } });
    expect(await (await patch(place.shortId)).json()).toMatchObject({ target: { id: place.shortId, title: "Place" } });
    expect((await notebook.use(template.id)).parentId).toBe(place.shortId);
    // A template is no place, neither itself nor another one.
    expect((await patch(template.id)).status).toBe(404);
    // Nor is it a start page, so a notebook never opens with one and can always be changed.
    const [own] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE short_id = ${template.id}`;
    const start = await notebooksService.notebook.update({ id: notebook.id, data: { homepageNoteId: own!.id } });
    expect(start).toMatchObject({ ok: false });
    expect(await notebooksService.notebook.update({ id: notebook.id, data: { name: "Renamed" } })).toMatchObject({ ok: true });

    await as.writer(`${notebook.path}/notes/${place.shortId}`, { method: "DELETE" });
    expect((await notebook.use(template.id)).parentId).toBeNull();
    expect((await as.writer(`${notebook.path}/trash/${place.shortId}/restore`, { method: "POST" })).status).toBe(200);
    expect((await notebook.use(template.id)).parentId).toBe(place.shortId);
    await as.writer(`${notebook.path}/notes/${place.shortId}`, { method: "DELETE" });
    expect((await as.writer(`${notebook.path}/trash/${place.shortId}`, { method: "DELETE" })).status).toBe(200);
    const [row] = await sql`SELECT template_target_id FROM notebooks.notes WHERE short_id = ${template.id}`;
    expect(row).toEqual({ template_target_id: null });
    expect((await notebook.use(template.id)).parentId).toBeNull();
  });

  test("a template becomes a normal note with its versions and files, where its new notes went", async () => {
    const notebook = await newNotebook();
    const place = await notebook.note("# Place\n");
    await notebook.note("# First\n", place.id);
    const source = await notebook.note("# Plan #rare\n\n[Place](note://x)\n", place.id);
    const template = await notebook.saveAsTemplate(source.shortId, "Plan two");
    const count = async () => ((await (await as.reader(`${notebook.path}/workspace-state`)).json()) as { noteCount: number }).noteCount;
    const before = await count();
    const turned = await as.writer(`${notebook.path}/page-templates/${template.id}/note`, { method: "POST" });
    expect(await turned.json()).toEqual({ id: template.id });
    expect(await count()).toBe(before + 1);
    const note = await notebooksService.note.getByShortId({ shortId: template.id });
    expect(note).toMatchObject({ parentId: place.id, title: "Plan two" });
    expect((await as.reader(`${notebook.path}/notes/${template.id}`)).status).toBe(200);
    // It is no template any more, for no route.
    expect((await as.writer(`${notebook.path}/page-templates/${template.id}/note`, { method: "POST" })).status).toBe(404);
    expect((await as.writer(`${notebook.path}/page-templates/${template.id}`, { method: "DELETE" })).status).toBe(404);
  });

  test("nothing half made stays when making a note breaks off, and many pictures stay fast", async () => {
    const notebook = await newNotebook();
    const pictures = await Promise.all(Array.from({ length: 60 }, (_, at) => notebook.picture(`p${at}`)));
    await sql`UPDATE notebooks.attachments SET content = decode(repeat('ab', 500000), 'hex') WHERE notebook_id = ${notebook.id}::uuid`;
    const album = await notebook.note(`# Album\n\n${pictures.map(({ shortId }) => `![p](attach://${shortId})`).join("\n\n")}\n`);
    const template = await notebook.saveAsTemplate(album.shortId);
    expect(await notebook.files()).toHaveLength(120);

    const prepared = await notebooksService.pageTemplate.prepareNote({
      notebookId: notebook.id,
      templateId: template.id,
      permissions: testPermissions(users.writer),
      placeholders: { now: new Date("2026-12-26T09:05:00Z"), timeZone: "UTC", locale: "en", author: "A" },
      creatorId: users.writer,
    });
    if (!prepared.ok) throw new Error(prepared.error.message);
    const rows = await notebook.rows();
    const broken = notebooksService.note.create({
      data: { notebookId: notebook.id, contentMd: prepared.data.contentMd },
      creatorId: users.writer,
      look: prepared.data.from.look,
      before: async (tx) => {
        const failure = await prepared.data.from.before!(tx);
        if (failure) return failure;
        throw new Error("the connection broke");
      },
    });
    await expect(broken).rejects.toThrow("the connection broke");
    expect(await notebook.rows()).toBe(rows);
    expect(await notebook.files()).toHaveLength(120);

    const start = performance.now();
    const made = await notebook.use(template.id);
    const took = performance.now() - start;
    expect((await notebook.text(made.id))!.match(/attach:\/\//g)).toHaveLength(60);
    expect(await notebook.files()).toHaveLength(180);
    console.info(`a note with 60 pictures of 500 KB took ${Math.round(took)} ms`);
    expect(took).toBeLessThan(5_000);
  });

  test("a person who may only read finds no template by its address, and changes none", async () => {
    const notebook = await newNotebook();
    const template = await notebook.saveAsTemplate((await notebook.note("# Quokka plan\n\nThe quokka sleeps.\n")).shortId, "Quokka two");
    const row = async () =>
      (await sql`SELECT title, content_md, icon, is_template, template_target_id FROM notebooks.notes WHERE short_id = ${template.id}`)[0];
    const before = await row();

    const spec = (await generateSpecs(notebooksApi)) as unknown as { paths: Record<string, Record<string, unknown>> };
    const bodies: Record<string, unknown> = {
      "/content": { operations: [{ kind: "append", content: "more\n" }] },
      "/comments": { content: "hello" },
      "/appearance": { icon: "ti:star" },
      "/move": { parentId: null },
      "/favorite": { favorite: true },
      "/block-preview": { markdown: "# x" },
      "/copy": { targetNotebookId: notebook.shortId },
    };
    const open: string[] = [];
    for (const [path, methods] of Object.entries(spec.paths)) {
      if (!path.startsWith("/{id}/") || !/\{(?:noteId|templateId)\}/.test(path)) continue;
      for (const method of Object.keys(methods)) {
        const end = path.slice(path.lastIndexOf("/"));
        const url = path
          .replace("{id}", notebook.shortId)
          .replace(/\{(?:noteId|templateId)\}/, template.id)
          .replace(/\{\w+\}/g, crypto.randomUUID());
        const response = await as.reader(
          `${url}?ids=${template.id}&before=2100-01-01T00:00:00Z&expectedUserId=${users.reader}`,
          method === "get" ? undefined : { method: method.toUpperCase(), body: bodies[end] ?? {} },
        );
        const answer = (await response.text()).toLowerCase();
        if (response.ok || answer.includes("quokka")) open.push(`${method} ${path} ${response.status}`);
      }
    }
    expect(open).toEqual([]);
    expect(await row()).toEqual(before);

    // Only the lists of templates name it, as they did before.
    expect(await (await as.reader(`${notebook.path}/page-templates`)).json()).toContainEqual(
      expect.objectContaining({ id: template.id, name: "Quokka two" }),
    );
    // Whoever may write opens and changes it like a note.
    expect((await as.writer(`${notebook.path}/notes/${template.id}`)).status).toBe(200);
    const edited = await as.writer(`${notebook.path}/notes/${template.id}/content`, {
      method: "PATCH",
      body: { operations: [{ kind: "append", content: "New line.\n" }] },
    });
    expect(edited.status).toBe(200);
    expect((await notebook.text((await notebook.use(template.id)).id))!).toContain("New line.");
  });

  test("templates from before and templates that are notes work the same for the browser, the CLI and the assistant", async () => {
    const notebook = await newNotebook();
    const source = await notebook.note("# Report {{date}}\n\nBy {{author}}\n");
    const note = await notebook.saveAsTemplate(source.shortId, "As note");
    const stored = testShortId();
    await sql`INSERT INTO notebooks.page_templates (short_id, notebook_id, name, content_md)
      VALUES (${stored}, ${notebook.id}::uuid, 'As text', E'# Report {{date}}\n\nBy {{author}}\n')`;

    const list = (await (await as.reader(`${notebook.path}/page-templates`)).json()) as PageTemplateSummary[];
    expect(list.filter((template) => !template.builtIn).map(({ id, isNote }) => [id, isNote])).toEqual([
      [note.id, true],
      [stored, false],
    ]);
    const listed = await notebooksCapabilities.queries["template.list"].run({ notebookId: notebook.shortId }, context(users.reader));
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.data.data.map((template) => template.id)).toEqual(list.map((template) => template.id));

    const create = notebooksCapabilities.actions["note.create"];
    for (const templateId of [note.id, stored]) {
      // The browser and the CLI call this route.
      const made = await notebook.use(templateId);
      const assistant = await create.run(create.input.parse({ templateId }), {
        ...context(users.writer),
        target: { type: "notebooks.notebook", id: notebook.shortId },
        idempotencyKey: crypto.randomUUID(),
      } as never);
      if (!assistant.ok) throw new Error(assistant.error.message);
      const body = (await notebook.text(made.id))!.split("\n").slice(1).join("\n");
      expect(body).toBe("\nBy The writer\n");
      const byAssistant = (assistant.data as { data: { id: string } }).data.id;
      expect((await notebook.text(byAssistant))!.split("\n").slice(1).join("\n")).toBe(body);

      // Changing, replacing and deleting.
      const path = `${notebook.path}/page-templates/${templateId}`;
      const renamed = await as.writer(path, { method: "PATCH", body: { name: `Renamed ${templateId}` } });
      expect(await renamed.json()).toMatchObject({ id: templateId, name: `Renamed ${templateId}` });
      const changed = await notebook.note("# Other text\n\nChanged.\n");
      const replaced = await as.writer(path, { method: "PATCH", body: { noteId: changed.shortId } });
      expect(await replaced.json()).toMatchObject({ id: templateId, name: `Renamed ${templateId}` });
      expect(await notebook.text((await notebook.use(templateId)).id)).toContain("Changed.");
      expect((await as.reader(path, { method: "DELETE" })).status).toBe(403);
      expect((await as.writer(path, { method: "DELETE" })).status).toBe(200);
      expect(await notebook.text(made.id)).not.toBeNull();
    }
    expect(await notebook.rows()).toBe(9);
  });

  test("the update adds columns and changes no note and no template from before", async () => {
    const notebook = await newNotebook();
    const note = await notebook.note("# Before\n\nText.\n");
    const stored = testShortId();
    await sql`INSERT INTO notebooks.page_templates (short_id, notebook_id, name, content_md)
      VALUES (${stored}, ${notebook.id}::uuid, 'Old', '# Old')`;
    const state = async () => ({
      notes: [
        ...(await sql`SELECT to_jsonb(n) - 'is_template' - 'template_target_id' AS row FROM notebooks.notes n
        WHERE notebook_id = ${notebook.id}::uuid ORDER BY id`),
      ],
      templates: [...(await sql`SELECT * FROM notebooks.page_templates WHERE notebook_id = ${notebook.id}::uuid`)],
    });
    const before = await state();
    await migrate();
    await migrate();
    expect(await state()).toEqual(before);
    expect([...(await sql`SELECT is_template, template_target_id FROM notebooks.notes WHERE id = ${note.id}::uuid`)]).toEqual([
      { is_template: false, template_target_id: null },
    ]);
    expect((await notebook.use(stored)).title).toBe("Old");
  });
});
