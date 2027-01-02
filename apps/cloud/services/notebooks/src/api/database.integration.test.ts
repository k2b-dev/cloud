import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { coreSettings, serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import type { DatabasePage, DatabaseRow } from "../lib/database-block";
import { migrate } from "../migrate";
import { notebooksService } from "../service";
import { resolveBookDatabase } from "../service/book";
import { workspaceOutbox } from "../service/workspace-events";
import notebooksApi from ".";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(60_000);

type Init = { method?: string; body?: unknown; locale?: string };
type Caller = (path: string, init?: Init) => Promise<Response>;
const caller =
  (headers: Record<string, string>): Caller =>
  async (path, init) =>
    notebooksApi.request(path, {
      method: init?.method ?? "GET",
      headers: {
        "x-forwarded-for": uniqueCallerAddress(),
        "accept-language": init?.locale ?? "en",
        ...headers,
        ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

type Book = { id: string; shortId: string };
const notebook: Book = { id: crypto.randomUUID(), shortId: testShortId() };
const other: Book = { id: crypto.randomUUID(), shortId: testShortId() };
const open: Book = { id: crypto.randomUUID(), shortId: testShortId() };
const users: string[] = [];
const accounts: string[] = [];
const grants: string[] = [];

const grant = async (notebookId: string, principal: { user: string } | { account: string } | { everyone: true }, permission: string) => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, service_account_id, permission)
    VALUES (${"user" in principal ? principal.user : null}::uuid, ${"account" in principal ? principal.account : null}::uuid, ${permission})
    RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${row!.id}::uuid)`;
  grants.push(row!.id);
};
const person = async (name: string) => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
    VALUES (${id}::uuid, ${`database-${id}`}, 'local', 'user', ${name})`;
  users.push(id);
  return { id, call: caller({ cookie: `session_token=${await createTestSession(id)}` }) };
};
const machine = async (scopes: string[], boundTo?: string) => {
  const name = `Database ${crypto.randomUUID()}`;
  const [account] = boundTo
    ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${name}, 'resource_bound', 'notebooks', 'notebook', ${boundTo}) RETURNING id`
    : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES (${name}, 'agent') RETURNING id`;
  accounts.push(account!.id);
  const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "database", scopes });
  if (!token.ok) throw new Error(token.error.message);
  return { id: account!.id, call: caller({ authorization: `Bearer ${token.data.token}` }) };
};

const newNote = async (contentMd: string, parentId: string | null = null, notebookId = notebook.id) => {
  const created = await notebooksService.note.create({ data: { notebookId, contentMd, parentId: parentId ?? undefined }, creatorId: null });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};
type Note = Awaited<ReturnType<typeof newNote>>;
const textOf = async (note: { id: string }) =>
  (await sql<{ content_md: string }[]>`SELECT content_md FROM notebooks.notes WHERE id = ${note.id}::uuid`)[0]?.content_md;
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const path = (note: { shortId: string }, rest = "", of = notebook) => `/${of.shortId}/notes/${note.shortId}/database${rest}`;
const read = async (call: Caller, note: Note, query = "", of = notebook): Promise<DatabasePage> =>
  (await call(path(note, query, of))).json();
const change = (call: Caller, parent: Note, row: { shortId: string }, body: unknown, locale?: string) =>
  call(path(parent, `/rows/${row.shortId}`), { method: "PATCH", body, locale });
const clear = async () => {
  for (const { id } of [notebook, other, open]) {
    await sql`DELETE FROM notebooks.note_properties WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.notes WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.activity_events WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id = ${id}::uuid`;
  }
};

suite("the database of a note", () => {
  let writer: Awaited<ReturnType<typeof person>>;
  let reader: Awaited<ReturnType<typeof person>>;
  let stranger: Awaited<ReturnType<typeof person>>;
  let previousRate: number | undefined;
  let delivery: { mockRestore: () => void } | undefined;
  let orders: Note;
  let boat: Note;
  let sail: Note;
  let rope: Note;

  beforeAll(async () => {
    delivery = spyOn(workspaceOutbox, "notify").mockResolvedValue(undefined);
    await migrate();
    previousRate = await coreSettings.get<number>("security.rate_limit_per_second");
    await coreSettings.set("security.rate_limit_per_second", 1000);
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
      (${notebook.id}::uuid, ${notebook.shortId}, 'Harbour'), (${other.id}::uuid, ${other.shortId}, 'Garden'),
      (${open.id}::uuid, ${open.shortId}, 'Notice board')`;
    [writer, reader, stranger] = await Promise.all([person("Ada Renz"), person("Cleo Marsh"), person("Dana Holt")]);
    for (const { id } of [notebook, other]) await grant(id, { user: writer.id }, "write");
    await grant(notebook.id, { user: reader.id }, "read");
    await grant(open.id, { everyone: true }, "read");
  });
  beforeEach(async () => {
    await clear();
    orders = await newNote("# Orders\n\n:::database\ncolumns: status\n:::\n");
    boat = await newNote(`${block("status: open", "price: 12.5")}# Boat\n\nBlue\n`, orders.id);
    sail = await newNote("# Sail\n", boat.id);
    rope = await newNote("# Rope\n", sail.id);
    await newNote("# Beside\n");
    for (const body of [
      { name: "Status", kind: "text" },
      { name: "Price", kind: "euro" },
      { name: "Due", kind: "date" },
    ])
      expect((await writer.call(`/${notebook.shortId}/properties`, { method: "POST", body })).status).toBe(200);
  });
  afterAll(async () => {
    delivery?.mockRestore();
    if (previousRate !== undefined) await coreSettings.set("security.rate_limit_per_second", previousRate);
    await clear();
    for (const { id } of [notebook, other, open]) await sql`DELETE FROM notebooks.notebooks WHERE id = ${id}::uuid`;
    for (const id of grants) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
    for (const id of accounts) {
      await sql`DELETE FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    }
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("the rows are the notes below the note at any depth, the newest last, in parts", async () => {
    const page = await read(reader.call, orders);
    expect(page).toMatchObject({ title: "Orders", total: 3, offset: 0 });
    expect(page.rows.map(({ id, title }) => [id, title])).toEqual([
      [boat.shortId, "Boat"],
      [sail.shortId, "Sail"],
      [rope.shortId, "Rope"],
    ]);
    expect(page.rows[0]!.values).toEqual([
      { key: "price", value: 12.5 },
      { key: "status", value: "open" },
    ]);
    expect(page.properties.map(({ key }) => key)).toEqual(["status", "price", "due"]);
    expect((await read(reader.call, orders, "?offset=1&limit=1")).rows.map(({ title }) => title)).toEqual(["Sail"]);
    expect(await read(reader.call, orders, "?offset=9")).toMatchObject({ rows: [], total: 3 });
    expect((await read(reader.call, sail)).rows.map(({ title }) => title)).toEqual(["Rope"]);
    expect(await read(reader.call, rope)).toMatchObject({ rows: [], total: 0 });
    // A changed title or value moves no row.
    expect((await change(writer.call, orders, boat, { title: "Zebra" })).status).toBe(200);
    expect((await read(reader.call, orders)).rows.map(({ title }) => title)).toEqual(["Zebra", "Sail", "Rope"]);
  });

  test("only who may read sees rows and numbers, only who may write changes them, and nobody else learns of the notes", async () => {
    const agent = await machine(["read", "write"]);
    const limited = await machine(["read"]);
    for (const { id } of [agent, limited]) await grant(notebook.id, { account: id }, "write");
    const without = await machine(["read", "write"]);
    const key = await machine(["read", "write"], notebook.id);
    await grant(notebook.id, { account: key.id }, "write");
    const otherKey = await machine(["read", "write"], other.id);
    await grant(other.id, { account: otherKey.id }, "write");
    const before = await textOf(boat);
    const statuses = async (call: Caller) => {
      const made = await call(path(orders, "/rows"), { method: "POST" });
      const row: { row?: DatabaseRow; hash?: string } = made.ok ? await made.clone().json() : {};
      return [
        (await call(path(orders))).status,
        made.status,
        (await change(call, orders, boat, { property: "status", written: "sent" })).status,
        (await change(call, orders, boat, { title: "Ship" })).status,
        (await call(path(orders, `/rows/${row.row?.id ?? boat.shortId}?hash=${row.hash ?? "any"}`), { method: "DELETE" })).status,
      ];
    };
    expect(await statuses(caller({}))).toEqual([401, 401, 401, 401, 401]);
    for (const { call } of [reader, limited]) expect(await statuses(call)).toEqual([200, 403, 403, 403, 403]);
    for (const { call } of [stranger, without, otherKey]) expect(await statuses(call)).toEqual([404, 404, 404, 404, 404]);
    expect(await textOf(boat)).toBe(before!);
    expect((await read(reader.call, orders)).total).toBe(3);
    for (const { call } of [writer, agent, key]) expect(await statuses(call)).toEqual([200, 200, 200, 200, 200]);

    // Word for word the answer for a notebook that does not exist.
    const missing = { ...notebook, shortId: testShortId() };
    for (const [rest, init] of [
      ["", {}],
      ["/rows", { method: "POST" }],
      [`/rows/${boat.shortId}`, { method: "PATCH", body: { title: "Ship" } }],
      [`/rows/${boat.shortId}?hash=x`, { method: "DELETE" }],
    ] as const) {
      const [real, none] = await Promise.all([notebook, missing].map((of) => stranger.call(path(orders, rest, of), init)));
      expect([real!.status, await real!.text()]).toEqual([404, await none!.text()]);
    }
  });

  test("a note of another notebook is neither a place to ask from nor a row to change", async () => {
    const secret = await newNote("# Secret\n", null, other.id);
    const below = await newNote("# Below\n", secret.id, other.id);
    for (const response of [
      await reader.call(path(secret)),
      await writer.call(path(secret)),
      await writer.call(path(secret, "/rows"), { method: "POST" }),
      await change(writer.call, orders, below, { title: "Mine" }),
      await writer.call(path(orders, `/rows/${below.shortId}?hash=x`), { method: "DELETE" }),
    ]) {
      expect(response.status).toBe(404);
      expect(await response.text()).not.toMatch(/Secret|Below|Garden/);
    }
    expect(await textOf(below)).toBe("# Below\n");
    expect((await sql`SELECT 1 FROM notebooks.notes WHERE notebook_id = ${other.id}::uuid`).length).toBe(2);
  });

  test("a public notebook shows its own notes and takes no change", async () => {
    const list = await newNote("# Notices\n", null, open.id);
    await newNote("# Open day\n", list.id, open.id);
    const page = await read(stranger.call, list, "", open);
    expect(page.rows.map(({ title }) => title)).toEqual(["Open day"]);
    expect(page.total).toBe(1);
    expect((await stranger.call(path(list, "/rows", open), { method: "POST" })).status).toBe(403);
    // Book and the PDF ask in the same place, so they show the same rows.
    const drawn = await resolveBookDatabase({
      notebookId: open.id,
      noteId: list.id,
      markdown: "# Notices\n\n:::database\ncolumns:\n:::\n",
      use: "print",
    });
    expect(drawn.get(3)?.rows.map(({ title }) => title)).toEqual(["Open day"]);
  });

  test("a value and a title go into the text of the note, and the rest of it stays", async () => {
    const answered: DatabaseRow = await (await change(writer.call, orders, boat, { property: "due", written: "2027-01-15" })).json();
    expect(answered.values).toEqual([
      { key: "status", value: "open" },
      { key: "price", value: 12.5 },
      { key: "due", value: "2027-01-15" },
    ]);
    expect((await change(writer.call, orders, boat, { title: "Blue boat" })).status).toBe(200);
    expect(await textOf(boat)).toBe(`${block("status: open", "price: 12.5", "due: 2027-01-15")}# Blue boat\n\nBlue\n`);
    // The last value takes the block with it.
    for (const property of ["status", "price", "due"])
      expect((await change(writer.call, orders, boat, { property, written: "" })).status).toBe(200);
    expect(await textOf(boat)).toBe("# Blue boat\n\nBlue\n");
    // What is written is one line, whatever was sent.
    expect((await change(writer.call, orders, sail, { property: "status", written: "a\n:::\n# b" })).status).toBe(200);
    expect(await textOf(sail)).toBe(`${block("status: a ::: # b")}# Sail\n`);
    expect((await change(writer.call, orders, sail, { property: "colour", written: "red" })).status).toBe(404);
    expect((await change(writer.call, orders, sail, { title: "  " })).status).toBe(400);
  });

  test("a change that names what stood there is refused once somebody else was faster", async () => {
    expect((await change(writer.call, orders, boat, { property: "status", written: "sent", ifWritten: "open" })).status).toBe(200);
    const late = await change(writer.call, orders, boat, { property: "status", written: "open", ifWritten: "open" }, "de");
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ message: expect.stringMatching(/geändert/) });
    expect((await change(writer.call, orders, boat, { title: "Ship", ifTitle: "Barge" })).status).toBe(409);
    expect(await textOf(boat)).toBe(`${block("status: sent", "price: 12.5")}# Boat\n\nBlue\n`);
  });

  test("a locked note stays a row that says so and takes no change", async () => {
    await sql`UPDATE notebooks.notes SET locked_at = now() WHERE id = ${boat.id}::uuid`;
    expect((await read(reader.call, orders)).rows.map(({ locked }) => locked)).toEqual([true, false, false]);
    const refused = await change(writer.call, orders, boat, { property: "status", written: "sent" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ message: expect.stringMatching(/locked/i) });
    expect(await textOf(boat)).toContain("status: open");
  });

  test("a deleted note is no row any more and takes no change", async () => {
    expect((await writer.call(`/${notebook.shortId}/notes/${rope.shortId}`, { method: "DELETE" })).status).toBe(200);
    expect(await read(reader.call, orders)).toMatchObject({ total: 2 });
    expect((await change(writer.call, orders, rope, { title: "Cord" })).status).toBe(404);
  });

  test("a new row is a note directly below, and undo takes it back while nobody has touched it", async () => {
    const make = async (): Promise<{ row: DatabaseRow; hash: string }> =>
      (await writer.call(path(orders, "/rows"), { method: "POST" })).json();
    const parentOf = async ({ row }: { row: DatabaseRow }) =>
      (
        await sql<{ short_id: string }[]>`SELECT p.short_id FROM notebooks.notes n JOIN notebooks.notes p ON p.id = n.parent_id
          WHERE n.short_id = ${row.id}`
      )[0]?.short_id;
    const take = (made: { row: DatabaseRow; hash: string }) =>
      writer.call(path(orders, `/rows/${made.row.id}?hash=${encodeURIComponent(made.hash)}`), { method: "DELETE" });

    const first = await make();
    expect(await parentOf(first)).toBe(orders.shortId);
    expect((await read(reader.call, orders)).rows.at(-1)).toEqual(first.row);
    expect((await take(first)).status).toBe(200);
    expect((await read(reader.call, orders)).total).toBe(3);
    expect((await take(first)).status).toBe(404);

    const written = await make();
    expect((await change(writer.call, orders, { shortId: written.row.id }, { property: "status", written: "open" })).status).toBe(200);
    expect((await take(written)).status).toBe(409);
    const holding = await make();
    const [parent] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE short_id = ${holding.row.id}`;
    await newNote("# Child\n", parent!.id);
    expect((await take(holding)).status).toBe(409);
    // A note that was no new row is not deleted this way either, whatever hash is sent.
    expect((await take({ row: { ...first.row, id: boat.shortId }, hash: first.hash })).status).toBe(409);
    expect((await read(reader.call, orders)).total).toBe(6);
  });
});
