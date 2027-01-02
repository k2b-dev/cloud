import { suiteFor } from "../../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../../scripts/fixtures/authorization-preload";
import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, CloudRuntime, User } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import * as pdfModule from "@k2b/cloud/services/pdf";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../../scripts/fixtures/sql-meter";
import notebooksApi from "../../api";
import { notebooksCapabilities } from "../../capabilities";
import { ssr } from "../../config";
import { migrate } from "../../migrate";
import { withAuthority } from "../../permissions.test-fixture";
import { notebooksService } from "../../service";
import { buildNotebookGraph } from "../../service/links";
import { workspaceOutbox } from "../../service/workspace-events";
import "./_components/detail/ssr-test-plugin";

const { default: handler } = await import("./page");
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(60_000);

const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
const open = { id: crypto.randomUUID(), shortId: testShortId() };
const closed = { id: crypto.randomUUID(), shortId: testShortId() };
const all = [notebook, open, closed];
const users: string[] = [];
const grants: string[] = [];

type Call = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
type Person = { id: string; uid: string; name: string; call: Call; page: (path: string) => Promise<string>; user: User };

const pages = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
pages.use("*", async (c, next) => {
  c.set("runtime", { apps: [] });
  await next();
});
pages.route(
  "/app/notebooks",
  new Hono<AuthContext>().get("/:id/:noteId", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...handler),
);

const person = async (name: string, profile: "user" | "guest" = "user"): Promise<Person> => {
  const id = crypto.randomUUID();
  const uid = `${name.split(" ")[0]!.toLowerCase()}-${id.slice(0, 8)}`;
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, mail)
    VALUES (${id}::uuid, ${uid}, 'local', ${profile}, ${name}, ${`${uid}@example.test`})`;
  users.push(id);
  const headers = {
    cookie: `session_token=${await createTestSession(id)}`,
    "accept-language": "en",
    "x-forwarded-for": uniqueCallerAddress(),
  };
  const user: User = {
    id,
    uid,
    roles: [profile],
    provider: "local",
    profile,
    givenname: "",
    sn: "",
    displayName: name,
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  return {
    id,
    uid,
    name,
    user,
    call: async (path, init) =>
      notebooksApi.request(path, {
        method: init?.method ?? "GET",
        headers: { ...headers, ...(init?.body === undefined ? {} : { "content-type": "application/json" }) },
        ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    page: async (path) => {
      const response = await pages.request(`/app/notebooks/${path}`, { headers });
      const html = await response.text();
      expect(response.status, html.slice(0, 300)).toBe(200);
      return html;
    },
  };
};
const grant = async (notebookId: string, user: string | null, permission: "read" | "write") => {
  const [row] = await sql<
    { id: string }[]
  >`INSERT INTO auth.access (user_id, permission) VALUES (${user}::uuid, ${permission}) RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${row!.id}::uuid)`;
  grants.push(row!.id);
};
const assistant = ({ user }: Person): CapabilityExecutionContext =>
  withAuthority({
    user,
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    requestId: "property-kinds-test",
    origin: "assistant",
    locale: "en",
    signal: new AbortController().signal,
  });

const PROPERTIES = [
  ["owner", "Owner", "person"],
  ["topics", "Topics", "tags"],
  ["related", "Related", "link"],
  ["made", "Made", "created"],
  ["changed", "Changed", "updated"],
  ["from", "From", "backlinks"],
  ["to", "To", "links"],
  ["papers", "Papers", "files"],
  ["steps", "Steps", "tasks"],
] as const;
const define = async (notebookId: string, rows: readonly (readonly [string, string, string])[] = PROPERTIES) => {
  for (const [index, [key, name, kind]] of rows.entries())
    await sql`INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position)
      VALUES (${notebookId}::uuid, ${key}, ${name}, ${kind}, ${index})`;
};
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const newNote = async (contentMd: string, notebookId = notebook.id) => {
  const created = await notebooksService.note.create({ data: { notebookId, contentMd }, exactContent: true, creatorId: null });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};
const set = (by: Person, note: { shortId: string }, property: string, value: unknown, of = notebook) =>
  by.call(`/${of.shortId}/notes/${note.shortId}/content`, {
    method: "PATCH",
    body: { operations: [{ kind: "set-property", property, value }] },
  });
const textOf = async (note: { id: string }) =>
  (await sql<{ content_md: string }[]>`SELECT content_md FROM notebooks.notes WHERE id = ${note.id}::uuid`)[0]!.content_md;
const message = async (response: Response) => ((await response.json()) as { message: string }).message;
const clear = async () => {
  for (const { id } of all) {
    await sql`DELETE FROM notebooks.note_properties WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.notes WHERE notebook_id = ${id}::uuid`;
  }
};
/** The row of a property in a page, as words. */
const rowIn = (html: string, key: string) =>
  (new RegExp(`data-nb-key="p:${key}"[\\s\\S]*?(?=<div class="nb-prop"|<nav|</div></div>)`).exec(html)?.[0] ?? "")
    .replace(/<[^>]*>/g, "|")
    .replace(/\|+/g, "|");

suite("people, tags, links and facts in the properties of a note", () => {
  let writer: Person;
  let guest: Person;
  let reader: Person;
  let stranger: Person;
  let named: Person;
  let previousRate: number | undefined;
  let delivery: { mockRestore: () => void } | undefined;

  beforeAll(async () => {
    delivery = spyOn(workspaceOutbox, "notify").mockResolvedValue(undefined);
    await migrate();
    previousRate = await coreSettings.get<number>("security.rate_limit_per_second");
    await coreSettings.set("security.rate_limit_per_second", 1000);
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
      (${notebook.id}::uuid, ${notebook.shortId}, 'Garden'), (${open.id}::uuid, ${open.shortId}, 'Notice board'),
      (${closed.id}::uuid, ${closed.shortId}, 'Closed room')`;
    [writer, reader, stranger, named, guest] = await Promise.all([
      person("Ada Renz"),
      person("Cleo Marsh"),
      person("Dana Holt"),
      person("Nora Quill"),
      person("Gil Guest", "guest"),
    ]);
    for (const { id } of all) await grant(id, writer.id, "write");
    await grant(notebook.id, guest.id, "write");
    await grant(notebook.id, reader.id, "read");
    await grant(open.id, null, "read");
    await grant(open.id, reader.id, "read");
  });
  afterAll(async () => {
    delivery?.mockRestore();
    if (previousRate !== undefined) await coreSettings.set("security.rate_limit_per_second", previousRate);
    for (const { id } of all) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
    for (const id of grants) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("a person is stored by account, named as today, and stays when the account is gone", async () => {
    await clear();
    await define(notebook.id);
    const note = await newNote("# Beds\n");
    expect((await set(writer, note, "Owner", named.uid)).status).toBe(200);
    expect(await textOf(note)).toBe(`${block(`owner: user:${named.id}`)}# Beds\n`);
    // The mail address and the id name the same person.
    for (const given of [`${named.uid}@example.test`, named.id]) expect((await set(writer, note, "owner", given)).status).toBe(200);
    expect(await textOf(note)).toBe(`${block(`owner: user:${named.id}`)}# Beds\n`);

    const at = `${notebook.shortId}/${note.shortId}`;
    for (const mode of ["write", "book"]) expect(rowIn(await writer.page(`${at}?mode=${mode}`), "owner")).toContain("|Nora Quill|");
    await sql`UPDATE auth.users SET display_name = 'Nora Married' WHERE id = ${named.id}::uuid`;
    expect(rowIn(await reader.page(`${at}?mode=book`), "owner")).toContain("|Nora Married|");
    await sql`UPDATE auth.users SET display_name = 'Nora Quill' WHERE id = ${named.id}::uuid`;

    const leaving = await person("Tom Temp");
    const twin = await person("Nora Quill");
    expect((await set(writer, note, "owner", `${named.uid}, ${twin.uid}, ${leaving.uid}`)).status).toBe(200);
    await sql`DELETE FROM auth.users WHERE id = ${leaving.id}::uuid`;
    const row = rowIn(await writer.page(`${at}?mode=write`), "owner");
    for (const words of [`Nora Quill (${named.uid})`, `Nora Quill (${twin.uid})`, "Deleted account"]) expect(row).toContain(words);
    expect(await textOf(note)).toContain(`owner: user:${leaving.id}`);
  });

  test("only people whom the writer finds elsewhere can be entered, and nobody gets a right or a message by it", async () => {
    await clear();
    await define(notebook.id);
    const note = await newNote("# Beds\n");
    // A guest finds only themselves in the directory of Cloud.
    for (const given of [named.uid, named.id, `${named.uid}@example.test`]) {
      const refused = await set(guest, note, "owner", given);
      expect(refused.status).toBe(400);
      const reason = await message(refused);
      expect(reason).toContain("you cannot find the account");
      expect(reason).not.toContain(named.name);
    }
    expect((await set(guest, note, "owner", guest.uid)).status).toBe(200);
    // Nobody is named who does not exist either, with the same words.
    expect(await message(await set(guest, note, "owner", "nobody-at-all"))).toContain("you cannot find the account");

    const rights = () =>
      sql`
      SELECT 'access' AS of, COUNT(*)::int AS count FROM auth.access
      UNION ALL SELECT 'notebook', COUNT(*)::int FROM notebooks.notebook_access
      UNION ALL SELECT 'groups', COUNT(*)::int FROM auth.user_groups_v2`.then((rows) => JSON.stringify(rows));
    const sees = async () => [
      (await named.call(`/${notebook.shortId}/notes/${note.shortId}`)).status,
      (await named.call(`/${notebook.shortId}/tree`)).status,
      (await set(named, note, "topics", "seed")).ok,
    ];
    const before = [await rights(), await sees()];
    expect((await set(writer, note, "owner", named.uid)).status).toBe(200);
    expect([await rights(), await sees()]).toEqual(before);
    // Who stands there already can stay, whoever writes; the guest still cannot enter that person elsewhere.
    expect((await set(guest, note, "owner", `${named.id}, ${guest.uid}`)).status).toBe(200);
    const other = await newNote("# Other\n");
    expect((await set(guest, other, "owner", named.id)).status).toBe(400);
  });

  test("whoever reads only because everybody may gets neither a name nor an account, in whatever they can load", async () => {
    await clear();
    await define(open.id);
    const people = `owner: user:${named.id}`;
    const note = await newNote(`${block(people, "topics: #seed")}# Board\n\nPlain words.\n`, open.id);
    await define(notebook.id);
    const pdfs: string[] = [];
    const render = spyOn(pdfModule, "renderHtmlToPdfWithConfig").mockImplementation(async ({ html }) => {
      pdfs.push(html);
      return { pdf: new TextEncoder().encode("%PDF"), filename: "note.pdf" } as never;
    });
    const config = spyOn(pdfModule, "getGotenbergConfig").mockResolvedValue({
      ...(await pdfModule.getGotenbergConfig()),
      url: "http://pdf.test",
    });
    try {
      // A version with other people in its past.
      expect((await set(writer, note, "owner", `${named.uid}, ${writer.uid}`, open)).status).toBe(200);
      const saved = await notebooksService.note.getWithContent({ id: note.id });
      const snapshot = Buffer.from(saved!.yjsSnapshot!, "base64");
      const [version] = await sql<{ id: string }[]>`
        INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_at)
        VALUES (${note.id}::uuid, ${snapshot}, ${saved!.contentMd}, now() - interval '2 days') RETURNING id`;
      const base = `/${open.shortId}/notes/${note.shortId}`;
      const annotated = await writer.call(`/notes/${note.shortId}/annotations`, {
        method: "POST",
        body: { quote: "Board", body: "Nice", idempotencyKey: crypto.randomUUID() },
      });
      expect(annotated.status, await annotated.clone().text()).toBeLessThan(300);

      const load = async (by: Person) => {
        const answers: Record<string, string> = {};
        for (const [name, path] of Object.entries({
          note: base,
          content: `${base}/content`,
          document: `${base}/document?expectedUserId=${by.id}`,
          tree: `/${open.shortId}/tree`,
          notes: `/${open.shortId}/notes`,
          noteList: `/${open.shortId}/note-list?page=1&sort=updated&direction=desc`,
          outline: `/${open.shortId}/outline?note=${note.shortId}`,
          byId: `/notes/${note.shortId}`,
          search: `/search?q=Plain&notebook=${open.shortId}`,
          excerpt: `${base}/excerpt`,
          links: `${base}/links?ids=${note.shortId}`,
          backlinks: `${base}/backlinks`,
          annotations: `/notes/${note.shortId}/annotations`,
          searchHere: `/${open.shortId}/search?q=Plain`,
          versions: `${base}/versions`,
          version: `${base}/versions/${version!.id}`,
          versionContent: `${base}/versions/${version!.id}/content`,
          versionBefore: `${base}/version-before?before=${encodeURIComponent(new Date().toISOString())}`,
          route: `/${open.shortId}/route-state?href=${encodeURIComponent(`/app/notebooks/${open.shortId}/notes/${note.shortId}`)}`,
          book: `/${open.shortId}/book?href=${encodeURIComponent(`/app/notebooks/${open.shortId}/notes/${note.shortId}?mode=book`)}`,
          properties: `/${open.shortId}/properties`,
          tags: `/${open.shortId}/tags`,
          export: `/${open.shortId}/export.zip`,
        })) {
          const response = await by.call(path);
          const text = await response.text();
          answers[name] =
            `${response.status} ${text} ${[...text.matchAll(/"yjsSnapshot":"([^"]*)"/g)].map(([, state]) => Buffer.from(state!, "base64").toString("latin1")).join(" ")}`;
        }
        const preview = await by.call(`${base}/block-preview`, { method: "POST", body: {} });
        answers.preview = `${preview.status} ${await preview.text()}`;
        pdfs.length = 0;
        const pdf = await by.call(`${base}/pdf`, { method: "POST", body: { markdown: saved!.contentMd } });
        answers.pdf = `${pdf.status} ${pdfs.join("")}`;
        const copy = await by.call(`${base}/copy`, { method: "POST", body: { targetNotebookId: notebook.shortId } });
        answers.copy = `${copy.status} ${await copy.text()}`;
        for (const mode of ["", "?mode=book", "?mode=readonly", "?mode=write", "?mode=graph", "?mode=versions"])
          answers[`page${mode}`] = `200 ${await by.page(`${open.shortId}/${note.shortId}${mode}`)}`;
        const read = await notebooksCapabilities.queries["note.read"].run(
          { id: note.shortId, contentOffset: 0, contentLimit: 10_000 } as never,
          assistant(by),
        );
        answers.assistant = `200 ${JSON.stringify(read)}`;
        const found = await notebooksCapabilities.queries["note.search"].run({ query: "Plain", limit: 10 } as never, assistant(by));
        answers.assistantSearch = `200 ${JSON.stringify(found)}`;
        return answers;
      };
      // The stranger may write in the target of the copy, so that the copy itself says what it takes along.
      await grant(notebook.id, stranger.id, "write");
      const byStranger = await load(stranger);
      for (const [name, answer] of Object.entries(byStranger))
        for (const words of [named.id, named.uid, named.name]) expect(answer.includes(words), `${name} tells "${words}"`).toBe(false);
      for (const name of [
        "note",
        "content",
        "tree",
        "book",
        "pdf",
        "copy",
        "page?mode=book",
        "page?mode=readonly",
        "assistant",
        "versionContent",
      ])
        expect(byStranger[name]!.slice(0, 3), name).toBe("200");
      // The rest of the note is there.
      expect(byStranger["page?mode=book"]).toContain("Plain words.");
      expect(rowIn(byStranger["page?mode=book"]!, "topics")).toContain("seed");
      // The words of a link's tip are those of the text.
      expect(JSON.parse(byStranger.excerpt!.slice(4))).toMatchObject({ text: "Plain words." });
      const copied = (JSON.parse(byStranger.copy!.slice(4)) as { contentMd: string }).contentMd;
      expect(copied).toContain("topics: #seed");

      // Nor does a hit tell that an account stands there, to anybody: no one looks for the id of an account.
      const hits = async (by: Person, words: string) => {
        const q = encodeURIComponent(words);
        const found = await Promise.all(
          [`/search?q=${q}&notebook=${open.shortId}`, `/${open.shortId}/search?q=${q}`, `/${open.shortId}/notes?q=${q}`].map(
            async (path) => ((await (await by.call(path)).json()) as { data: unknown[] }).data.length,
          ),
        );
        return found.join();
      };
      for (const words of [named.id, `user:${named.id}`, named.id.slice(0, 8), named.id.slice(0, 4), "user"])
        for (const by of [stranger, reader]) expect(await hits(by, words), words).toBe("0,0,0");
      expect(await hits(stranger, "seed")).toBe("1,1,1");
      expect(await hits(stranger, "board")).toBe("1,1,1");

      // Somebody whom the notebook names as a reader sees the person; an account that is asked for never brings more.
      const byReader = await load(reader);
      for (const name of ["content", "page?mode=book", "page?mode=readonly", "pdf", "book", "assistant"])
        expect(byReader[name], name).toContain(name === "content" ? named.id : named.name);
    } finally {
      render.mockRestore();
      config.mockRestore();
    }
  });

  test("a PDF names only people of the saved note, or whom the caller finds", async () => {
    await clear();
    await define(notebook.id);
    const note = await newNote("# Beds\n\n- [x] Dig\n- [ ] Sow\n");
    let html = "";
    const render = spyOn(pdfModule, "renderHtmlToPdfWithConfig").mockImplementation(async (input) => {
      html = input.html;
      return { pdf: new TextEncoder().encode("%PDF"), filename: "note.pdf" } as never;
    });
    const config = spyOn(pdfModule, "getGotenbergConfig").mockResolvedValue({
      ...(await pdfModule.getGotenbergConfig()),
      url: "http://pdf.test",
    });
    try {
      const print = async (by: Person) => {
        const answer = await by.call(`/${notebook.shortId}/notes/${note.shortId}/pdf`, {
          method: "POST",
          body: { markdown: `${block(`owner: user:${named.id}`)}# Beds\n\n- [x] Dig\n- [ ] Sow\n` },
        });
        expect(answer.status, await answer.text()).toBe(200);
        return html;
      };
      expect(await print(guest)).not.toContain(named.name);
      expect(await print(reader)).toContain(named.name);
      expect(html).toContain("1 of 2");
      expect((await set(writer, note, "owner", named.uid)).status).toBe(200);
      expect(await print(guest)).toContain(named.name);
    } finally {
      render.mockRestore();
      config.mockRestore();
    }
  });

  test("a tag in a property is the tag in the text: counted once a note, found, and gone with the trash or the kind", async () => {
    await clear();
    await define(notebook.id);
    const both = await newNote(`${block("topics: #seed", "topics: #soil")}# Both\n\nText with #SEED\n`);
    await newNote("# Text\n\n#seed\n");
    const only = await newNote("# Property\n");
    expect((await set(writer, only, "Topics", "Seed, new-bed")).status).toBe(200);
    const counts = async () =>
      Object.fromEntries((await notebooksService.tag.listForNotebook({ notebookId: notebook.id })).map(({ tag, count }) => [tag, count]));
    expect(await counts()).toEqual({ seed: 3, soil: 1, "new-bed": 1 });
    const listed = JSON.stringify(await notebooksService.tag.listNotesForTag({ notebookId: notebook.id, tag: "seed" }));
    for (const title of ["Both", "Text", "Property"]) expect(listed).toContain(title);
    const page = await writer.page(`${notebook.shortId}/${both.shortId}?mode=write`);
    // The row "Tags" has nothing left to tell.
    expect(page).not.toContain('data-nb-key="tags"');

    // Another kind takes its words out of the count, and the old kind brings them back.
    const kind = (to: string) => writer.call(`/${notebook.shortId}/properties/topics`, { method: "PATCH", body: { kind: to } });
    expect((await kind("text")).status).toBe(200);
    expect(await counts()).toEqual({ seed: 2 });
    expect((await kind("tags")).status).toBe(200);
    expect(await counts()).toEqual({ seed: 3, soil: 1, "new-bed": 1 });

    expect((await writer.call(`/${notebook.shortId}/notes/${only.shortId}`, { method: "DELETE" })).ok).toBe(true);
    expect(await counts()).toEqual({ seed: 2, soil: 1 });
  });

  test("a link in a property counts once as a backlink, also beside one in the text, and tells no title that the reader may not know", async () => {
    await clear();
    await define(notebook.id);
    const target = await newNote("# Seed list\n");
    const hidden = await newNote("# Secret plans\n", closed.id);
    const source = await newNote(`# Beds\n\nSee [seeds](note://${target.shortId}).\n`);
    expect((await set(writer, source, "related", `note://${target.shortId}, note://${hidden.shortId}, example.com/plan`)).status).toBe(200);
    const other = await newNote("# Shed\n");
    expect((await set(writer, other, "related", `note://${target.shortId}`)).status).toBe(200);
    const backlinks = await notebooksService.note.backlinks.list({ noteId: target.id, userId: reader.id, limit: 10 });
    expect(backlinks.total).toBe(2);
    expect(backlinks.items.map(({ title }) => title).sort()).toEqual(["Beds", "Shed"]);
    // The words come from the text; a property has none around its link.
    expect(Object.fromEntries(backlinks.items.map(({ title, sentence }) => [title, sentence]))).toEqual({ Beds: "See seeds.", Shed: null });
    expect((await buildNotebookGraph({ notebookId: notebook.id })).edges).toHaveLength(2);

    const at = `${notebook.shortId}/${source.shortId}?mode=book`;
    const row = rowIn(await reader.page(at), "related");
    expect(row).toContain("Seed list");
    expect(row).toContain("example.com/plan");
    expect(row).toContain(`note://${hidden.shortId}`);
    expect(await reader.page(at)).not.toContain("Secret plans");
    expect(rowIn(await writer.page(at), "related")).toContain("Secret plans");
    await writer.call(`/${notebook.shortId}/notes/${target.shortId}/content`, {
      method: "PATCH",
      body: { operations: [{ kind: "set-content", content: "# Seeds of today\n" }] },
    });
    expect(rowIn(await reader.page(at), "related")).toContain("Seeds of today");
  });

  test("what fills itself is refused with its reason, for a person and for the assistant, and never stands in the text", async () => {
    await clear();
    await define(notebook.id);
    const note = await newNote("# Beds\n\n- [x] Dig\n- [ ] Sow\n- [ ] Water\n");
    for (const key of ["made", "changed", "from", "to", "papers", "steps"]) {
      const refused = await set(writer, note, key, "2027-01-15");
      expect(refused.status).toBe(400);
      expect(await message(refused)).toContain("because Cloud fills it in");
    }
    const edit = await notebooksCapabilities.actions["note.edit"].run(
      { noteId: note.shortId, operations: [{ kind: "set-property", property: "Steps", value: 3 }] } as never,
      assistant(writer),
    );
    expect(JSON.stringify(edit)).toContain("because Cloud fills it in");
    expect(await textOf(note)).toBe("# Beds\n\n- [x] Dig\n- [ ] Sow\n- [ ] Water\n");
    const html = await writer.page(`${notebook.shortId}/${note.shortId}?mode=write`);
    expect(rowIn(html, "steps")).toContain("1 of 3");
    for (const key of ["from", "to", "papers"]) expect(rowIn(html, key)).toBe("");

    // The assistant writes people by account and reads them the same way.
    const given = await notebooksCapabilities.actions["note.edit"].run(
      {
        noteId: note.shortId,
        operations: [
          { kind: "set-property", property: "Owner", value: named.uid },
          { kind: "set-property", property: "Topics", value: "Seed" },
        ],
      } as never,
      assistant(writer),
    );
    expect(given.ok, JSON.stringify(given)).toBe(true);
    const read = await notebooksCapabilities.queries["note.read"].run(
      { id: note.shortId, contentOffset: 0, contentLimit: 10_000 } as never,
      assistant(reader),
    );
    expect(read).toMatchObject({ ok: true, data: { data: { tags: ["seed"] } } });
    expect(JSON.stringify(read)).toContain(`"key":"owner","name":"Owner","kind":"person","value":"${named.uid}"`);
  });

  test("a note with all kinds costs one statement more, and one that many link to none", async () => {
    await clear();
    const meter = await meterSql();
    try {
      const plain = await newNote("# Plain\n\nText\n");
      const full = await newNote("# Full\n\nText\n");
      const target = await newNote("# Target\n");
      const count = async (note: { shortId: string }, mode: string) => {
        const path = `${notebook.shortId}/${note.shortId}?mode=${mode}`;
        await writer.page(path);
        const from = performance.now();
        const statements = await meter.during(() => writer.page(path));
        return { statements, ms: performance.now() - from };
      };
      const before = { write: await count(plain, "write"), book: await count(plain, "book") };
      await define(notebook.id);
      // Only the definitions: nothing more is read for a note without such a value.
      for (const mode of ["write", "book"] as const)
        expect((await count(plain, mode)).statements.length, mode).toBe(before[mode].statements.length);
      expect((await set(writer, full, "owner", named.uid)).status).toBe(200);
      expect((await set(writer, full, "topics", "seed, soil")).status).toBe(200);
      const without = { write: await count(plain, "write"), book: await count(plain, "book") };
      const all = { write: await count(full, "write"), book: await count(full, "book") };
      for (const mode of ["write", "book"] as const)
        expect(all[mode].statements.length - without[mode].statements.length, all[mode].statements.join("\n")).toBe(1);

      await sql`
        INSERT INTO notebooks.notes (short_id, notebook_id, title, content_md)
        SELECT 'L' || lpad(n::text, 5, '0'), ${notebook.id}::uuid, 'Source ' || n,
          ${block(`related: note://${target.shortId}`)} || '# Source ' || n
        FROM generate_series(1, 1000) n`;
      const link = (notes: number) => sql`
        INSERT INTO notebooks.note_links (source_note_id, target_note_id)
        SELECT id, ${target.id}::uuid FROM notebooks.notes
        WHERE notebook_id = ${notebook.id}::uuid AND title LIKE 'Source %' ORDER BY title LIMIT ${notes}
        ON CONFLICT DO NOTHING`;
      await link(1);
      const few = await count(target, "write");
      await link(1000);
      const many = await count(target, "write");
      console.log(
        `TIME page: plain ${without.write.ms.toFixed(0)} ms, all kinds ${all.write.ms.toFixed(0)} ms, 1 link ${few.ms.toFixed(0)} ms, 1,000 links ${many.ms.toFixed(0)} ms`,
      );
      expect(many.statements.length).toBe(few.statements.length);
      expect(rowIn(await writer.page(`${notebook.shortId}/${target.shortId}?mode=write`), "from")).toContain("994 more notes");
    } finally {
      await meter.close();
    }
  });

  test("an installation whose table knows only the first kinds gets the others and keeps its rows", async () => {
    await clear();
    await define(notebook.id, [["status", "Status", "text"]]);
    const narrow = `ALTER TABLE notebooks.note_properties DROP CONSTRAINT note_properties_kind,
      ADD CONSTRAINT note_properties_kind CHECK (kind IN ('text', 'number', 'euro', 'percent', 'date', 'checkbox'))`;
    await sql.unsafe(narrow);
    const rows = () => sql`SELECT * FROM notebooks.note_properties WHERE notebook_id = ${notebook.id}::uuid`;
    const before = await rows();
    await expect(define(notebook.id, [["owner", "Owner", "person"]])).rejects.toThrow("note_properties_kind");
    await migrate();
    expect(await rows()).toEqual(before);
    await define(notebook.id, [["owner", "Owner", "person"]]);
    await expect(define(notebook.id, [["pick", "Pick", "choice"]])).rejects.toThrow("note_properties_kind");
  });
});
