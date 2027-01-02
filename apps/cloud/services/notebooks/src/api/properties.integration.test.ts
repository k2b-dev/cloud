import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { coreSettings, serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import "../../../../../../scripts/fixtures/authorization-preload";
import type { NoteProperty } from "../lib/note-properties";
import { migrate } from "../migrate";
import { notebooksService } from "../service";
import { listUnchecked } from "../service/note-property-definitions";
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

const notebook = { id: crypto.randomUUID(), shortId: testShortId() };
const other = { id: crypto.randomUUID(), shortId: testShortId() };
const open = { id: crypto.randomUUID(), shortId: testShortId() };
const users: string[] = [];
const accounts: string[] = [];
const grants: string[] = [];

type Principal = { user: string } | { account: string } | { everyone: "public" };
const grant = async (notebookId: string, principal: Principal, permission: "read" | "write") => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, service_account_id, permission)
    VALUES (${"user" in principal ? principal.user : null}::uuid, ${"account" in principal ? principal.account : null}::uuid, ${permission})
    RETURNING id`;
  await sql`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebookId}::uuid, ${row!.id}::uuid)`;
  grants.push(row!.id);
  return row!.id;
};

const person = async (name: string) => {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
    VALUES (${id}::uuid, ${`properties-${id}`}, 'local', 'user', ${name})`;
  users.push(id);
  return { id, call: caller({ cookie: `session_token=${await createTestSession(id)}` }) };
};

const machine = async (kind: "agent" | "bound", scopes: string[], boundTo?: string) => {
  const name = `Properties ${crypto.randomUUID()}`;
  const [account] = boundTo
    ? await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${name}, 'resource_bound', 'notebooks', 'notebook', ${boundTo}) RETURNING id`
    : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES (${name}, 'agent') RETURNING id`;
  accounts.push(account!.id);
  const token = await serviceAccountCredentials.createApiToken({ serviceAccountId: account!.id, name: "properties", scopes });
  if (!token.ok) throw new Error(token.error.message);
  return { id: account!.id, call: caller({ authorization: `Bearer ${token.data.token}` }) };
};

const path = (key = "", of = notebook.shortId) => `/${of}/properties${key && `/${key}`}`;
const create = (call: Caller, name: string, kind = "text", of?: string) => call(path("", of), { method: "POST", body: { name, kind } });
const change = (call: Caller, key: string, body: unknown, locale?: string) => call(path(key), { method: "PATCH", body, locale });
const remove = (call: Caller, key: string) => call(path(key), { method: "DELETE" });
const list = async (call: Caller, of?: string) => (await (await call(path("", of))).json()) as NoteProperty[];
const usage = async (call: Caller, key: string, kind = "") => (await call(`${path(key)}/usage${kind && `?kind=${kind}`}`)).json();
const set = (call: Caller, note: { shortId: string }, property: string, value: string | number | boolean | null, locale?: string) =>
  call(`/${notebook.shortId}/notes/${note.shortId}/content`, {
    method: "PATCH",
    body: { operations: [{ kind: "set-property", property, value }] },
    locale,
  });
const newNote = async (contentMd: string, notebookId = notebook.id) => {
  const created = await notebooksService.note.create({ data: { notebookId, contentMd }, creatorId: null });
  if (!created.ok) throw new Error(created.error);
  return created.data;
};
const textOf = async (note: { id: string }) =>
  (await sql<{ content_md: string }[]>`SELECT content_md FROM notebooks.notes WHERE id = ${note.id}::uuid`)[0]!.content_md;
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const clear = async () => {
  for (const { id } of [notebook, other, open]) {
    await sql`DELETE FROM notebooks.note_properties WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.notes WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.activity_events WHERE notebook_id = ${id}::uuid`;
    await sql`DELETE FROM notebooks.workspace_outbox WHERE notebook_id = ${id}::uuid`;
  }
};

suite("the properties of a notebook", () => {
  let writer: Awaited<ReturnType<typeof person>>;
  let second: Awaited<ReturnType<typeof person>>;
  let reader: Awaited<ReturnType<typeof person>>;
  let previousRate: number | undefined;
  let delivery: { mockRestore: () => void } | undefined;

  beforeAll(async () => {
    delivery = spyOn(workspaceOutbox, "notify").mockResolvedValue(undefined);
    await migrate();
    previousRate = await coreSettings.get<number>("security.rate_limit_per_second");
    await coreSettings.set("security.rate_limit_per_second", 1000);
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES
      (${notebook.id}::uuid, ${notebook.shortId}, 'Kitchen'), (${other.id}::uuid, ${other.shortId}, 'Garden'),
      (${open.id}::uuid, ${open.shortId}, 'Notice board')`;
    [writer, second, reader] = await Promise.all([person("Ada Renz"), person("Ben Falk"), person("Cleo Marsh")]);
    for (const { id } of [notebook, other]) await grant(id, { user: writer.id }, "write");
    await grant(notebook.id, { user: second.id }, "write");
    await grant(notebook.id, { user: reader.id }, "read");
    await grant(open.id, { everyone: "public" }, "read");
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

  test("reading needs read, changing and counting need write, and nobody else learns that the notebook exists", async () => {
    await clear();
    const stranger = await person("Dana Holt");
    const agent = await machine("agent", ["read", "write"]);
    const limited = await machine("agent", ["read"]);
    for (const { id } of [agent, limited]) await grant(notebook.id, { account: id }, "write");
    const without = await machine("agent", ["read", "write"]);
    const key = await machine("bound", ["read", "write"], notebook.id);
    await grant(notebook.id, { account: key.id }, "write");
    const otherKey = await machine("bound", ["read", "write"], other.id);
    await grant(other.id, { account: otherKey.id }, "write");

    const statuses = async (call: Caller) => {
      await clear();
      expect((await create(writer.call, "Status")).status).toBe(200);
      const note = await newNote("# Soup\n");
      return [
        (await call(path())).status,
        (await create(call, "Due")).status,
        (await call(`${path("status")}/usage`)).status,
        (await change(call, "status", { name: "State" })).status,
        (await set(call, note, "status", "open")).status,
        (await remove(call, "status")).status,
      ];
    };
    expect(await statuses(caller({}))).toEqual([401, 401, 401, 401, 401, 401]);
    for (const allowed of [writer, agent, key]) expect(await statuses(allowed.call)).toEqual([200, 200, 200, 200, 200, 200]);
    // A service account with the scope "read" stays a reader, also where the notebook lets it write.
    for (const reading of [reader, limited]) expect(await statuses(reading.call)).toEqual([200, 403, 403, 403, 403, 403]);
    for (const outside of [stranger, without, otherKey]) {
      const [read, made, counted, changed, written, removed] = await statuses(outside.call);
      expect([read, made, counted, changed, removed]).toEqual([404, 404, 404, 404, 404]);
      // A value goes the way of the text, and is refused as the text is.
      const note = await newNote("# Soup\n");
      const text = await outside.call(`/${notebook.shortId}/notes/${note.shortId}/content`, {
        method: "PATCH",
        body: { operations: [{ kind: "append", content: "Salt" }] },
      });
      expect([403, 404]).toContain(text.status);
      expect(written).toBe(text.status);
      expect(await textOf(note)).toBe("# Soup\n");
    }
    // The refused calls changed nothing.
    expect(await list(reader.call)).toEqual([{ key: "status", name: "Status", kind: "text" }]);
    expect((await sql`SELECT 1 FROM notebooks.notes WHERE data_properties ? '_properties'`).length).toBe(0);

    // A public notebook is open to read for everyone who is signed in.
    expect((await stranger.call(path("", open.shortId))).status).toBe(200);
    expect((await create(stranger.call, "Due", "date", open.shortId)).status).toBe(403);

    // The same answer, word for word, as for a notebook that does not exist.
    const missing = testShortId();
    for (const [address, init] of [
      ["", {}],
      ["", { method: "POST", body: { name: "Due", kind: "date" } }],
      ["status/usage", {}],
      ["status", { method: "PATCH", body: { name: "State" } }],
      ["status", { method: "DELETE" }],
    ] as const) {
      const answers = await Promise.all([notebook.shortId, missing].map((of) => stranger.call(path(address, of), init)));
      expect(answers[0]!.status).toBe(404);
      expect(await answers[0]!.text()).toBe(await answers[1]!.text());
    }
  });

  test("a right that is taken away ends a change that already waits", async () => {
    await clear();
    const leaving = await person("Finn Adler");
    const access = await grant(notebook.id, { user: leaving.id }, "write");
    let waiting: Promise<Response> | undefined;
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM notebooks.notebooks WHERE id = ${notebook.id}::uuid FOR UPDATE`;
      waiting = create(leaving.call, "Status");
      const deadline = performance.now() + 20_000;
      while (true) {
        const [blocked] = await sql<{ count: number }[]>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE ${holder!.pid}::int = ANY(pg_blocking_pids(pid))`;
        if (blocked!.count > 0) break;
        if (performance.now() > deadline) throw new Error("The change did not wait for the notebook");
        await Bun.sleep(20);
      }
      await tx`DELETE FROM notebooks.notebook_access WHERE access_id = ${access}::uuid`;
    });
    expect((await waiting!).status).toBe(403);
    expect(await list(writer.call)).toEqual([]);
  });

  test("a property has one name whatever its case, a key that stays, and no change of it writes to a note", async () => {
    await clear();
    const note = await newNote("# Soup\n\nStir.\n");
    const locked = await newNote(`${block("status: open")}# Stew\n`);
    await sql`UPDATE notebooks.notes SET locked_at = now() WHERE id = ${locked.id}::uuid`;
    const rows = () => sql`SELECT * FROM notebooks.notes WHERE notebook_id = ${notebook.id}::uuid ORDER BY id`;
    const before = await rows();

    expect(await (await create(writer.call, " Status ")).json()).toEqual({ key: "status", name: "Status", kind: "text" });
    expect((await create(second.call, "STATUS", "date")).status).toBe(409);
    expect(await (await create(second.call, "Fällig am", "date")).json()).toMatchObject({ key: "faellig-am", kind: "date" });
    expect((await change(writer.call, "faellig-am", { name: "status" })).status).toBe(409);
    // Only the case of its own name may change.
    expect(await (await change(writer.call, "status", { name: "STATUS" })).json()).toMatchObject({ key: "status", name: "STATUS" });
    expect(await (await change(writer.call, "status", { name: "State" })).json()).toEqual({ key: "status", name: "State", kind: "text" });
    // The old name is free again, and its key is not.
    expect(await (await create(writer.call, "Status")).json()).toMatchObject({ key: "status-2", name: "Status" });
    expect(await list(reader.call)).toEqual([
      { key: "status", name: "State", kind: "text" },
      { key: "faellig-am", name: "Fällig am", kind: "date" },
      { key: "status-2", name: "Status", kind: "text" },
    ]);
    expect((await remove(writer.call, "status")).status).toBe(200);
    expect((await remove(writer.call, "status")).status).toBe(404);
    // Somebody creates the property again: it gets the same key, so the value that stayed in the locked note shows again.
    expect(await (await create(writer.call, "state")).json()).toMatchObject({ key: "status", name: "state" });
    expect(await rows()).toEqual(before);
    expect(await textOf(note)).toBe("# Soup\n\nStir.\n");
  });

  test("a deleted property comes back with its last name, with its values and the kind that is chosen now", async () => {
    await clear();
    const names = async () => (await list(reader.call)).map(({ key, name, kind }) => `${key}: ${name}, ${kind}`);
    await create(writer.call, "Place");
    await create(writer.call, "Due", "date");
    const notes = [await newNote(`${block("place: Harbour")}# Soup\n`), await newNote(`${block("place: 7")}# Stew\n`)];
    const before = await Promise.all(notes.map(textOf));
    await change(writer.call, "place", { name: "Location" });
    expect((await remove(writer.call, "place")).status).toBe(200);
    expect(await names()).toEqual(["due: Due, date"]);

    // The first name is another property now, and never gets the values of the one that had it before.
    expect(await (await create(second.call, "Place")).json()).toEqual({ key: "place-2", name: "Place", kind: "text" });
    expect(await usage(writer.call, "place-2")).toEqual({ notes: 0, unfit: 0 });
    expect(await (await create(second.call, "location", "number")).json()).toEqual({ key: "place", name: "location", kind: "number" });
    expect(await names()).toEqual(["due: Due, date", "place-2: Place, text", "place: location, number"]);
    expect(await usage(writer.call, "place")).toEqual({ notes: 2, unfit: 1 });
    expect(await Promise.all(notes.map(textOf))).toEqual(before);

    // A name that two deleted ones had last brings back the one that was deleted last.
    await remove(writer.call, "place");
    await change(writer.call, "place-2", { name: "Location" });
    await remove(writer.call, "place-2");
    expect(await (await create(writer.call, "Location")).json()).toMatchObject({ key: "place-2" });
  });

  test("nothing that reads the properties knows a deleted one", async () => {
    await clear();
    await create(writer.call, "Secret plan");
    await create(writer.call, "Status");
    const note = await newNote(`${block("secret-plan: blue", "status: open")}# Soup\n\nStir.\n`);
    await remove(writer.call, "secret-plan");
    const only: NoteProperty = { key: "status", name: "Status", kind: "text" };
    expect(await list(writer.call)).toEqual([only]);
    expect(await listUnchecked(notebook.id)).toEqual([only]);
    expect((await writer.call(`${path("secret-plan")}/usage`)).status).toBe(404);
    expect((await change(writer.call, "secret-plan", { name: "Plan" })).status).toBe(404);
    expect((await remove(writer.call, "secret-plan")).status).toBe(404);
    for (const ref of ["secret-plan", "Secret plan"]) expect((await set(writer.call, note, ref, "red")).status).toBe(404);
    // Fifty others still fit: a deleted one takes no place.
    await sql`INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position)
      SELECT ${notebook.id}::uuid, 'p' || place, 'Property ' || place, 'text', place FROM generate_series(1, 48) AS place`;
    expect((await create(writer.call, "Due", "date")).status).toBe(200);
  });

  test("two people at once: one deletes while the other renames, sets a value or creates the same name", async () => {
    for (let round = 0; round < 8; round++) {
      await clear();
      await create(writer.call, "Status");
      const note = await newNote(`${block("status: open")}# Soup\n`);
      const changes = [
        () => remove(writer.call, "status"),
        () => create(second.call, "Status", "text"),
        () => change(second.call, "status", { name: "State" }),
        () => set(second.call, note, "status", "closed"),
        () => create(second.call, "State", "text"),
      ];
      const answers = await Promise.all([...changes.slice(round % 5), ...changes.slice(0, round % 5)].map((run) => run()));
      for (const { status } of answers) expect([200, 404, 409]).toContain(status);
      const found = await list(reader.call);
      const names = found.map(({ name }) => name.toLowerCase());
      expect(new Set(names).size).toBe(names.length);
      // The value is in the note, as it was or as it was set, and its name leads to it again.
      const written = await textOf(note);
      expect([block("status: open"), block("status: closed")]).toContain(written.slice(0, written.indexOf("# Soup")));
      if (!found.some(({ key }) => key === "status")) {
        const [row] = await sql<{ name: string }[]>`
          SELECT name FROM notebooks.note_properties WHERE notebook_id = ${notebook.id}::uuid AND key = 'status'`;
        if (!names.includes(row!.name.toLowerCase()))
          expect(await (await create(writer.call, row!.name)).json()).toMatchObject({ key: "status" });
      }
    }
  });

  test("people who create the same name at the same moment get one property", async () => {
    await clear();
    const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => create(index % 2 ? writer.call : second.call, "Status")));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, ...Array.from({ length: 11 }, () => 409)]);
    expect(await list(reader.call)).toHaveLength(1);
  });

  test("a notebook holds 50 properties", async () => {
    await clear();
    await sql`INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position)
      SELECT ${notebook.id}::uuid, 'p' || place, 'Property ' || place, 'text', place FROM generate_series(1, 49) AS place`;
    expect((await create(writer.call, "Status")).status).toBe(200);
    const refused = await create(writer.call, "Due", "date");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { message: string }).message).toContain("at most 50 properties");
  });

  test("what does not fit is refused with its reason, in the caller's language", async () => {
    await clear();
    await create(writer.call, "Price", "euro");
    const note = await newNote("# Soup\n");
    for (const [answer, status, reason] of [
      [await create(writer.call, " "), 400, /name of 1 to 60 characters/],
      [await create(writer.call, "a".repeat(61)), 400, /60/],
      [await create(writer.call, "Choice", "choice"), 400, /./],
      [await change(writer.call, "price", {}), 400, /./],
      [await change(writer.call, "missing", { name: "Cost" }), 404, /does not exist/],
      [await change(writer.call, "missing", { name: "Cost" }, "de"), 404, /gibt es in diesem Notizbuch nicht/],
      [await set(writer.call, note, "Missing", "1"), 404, /does not exist/],
      [await set(writer.call, note, "Price", "soon"), 400, /does not fit the property “Price”, which is of the kind “Euro”/],
      [await set(writer.call, note, "Price", "bald", "de"), 400, /passt nicht zur Eigenschaft „Price“/],
    ] as const) {
      expect(answer.status).toBe(status);
      expect(((await answer.json()) as { message: string }).message).toMatch(reason);
    }
    expect(await textOf(note)).toBe("# Soup\n");
  });

  test("an edit of a note names a property by key or name and writes one block, which goes with its last value", async () => {
    await clear();
    await create(writer.call, "Status");
    await create(writer.call, "Price", "euro");
    await create(writer.call, "Done", "checkbox");
    const note = await newNote("# Soup\n\nStir.\n");
    expect((await set(writer.call, note, "STATUS", "open")).status).toBe(200);
    expect((await set(writer.call, note, "price", "1.234,50", "de")).status).toBe(200);
    expect((await set(writer.call, note, "Done", true)).status).toBe(200);
    expect(await textOf(note)).toBe(`${block("status: open", "price: 1234.5", "done: true")}# Soup\n\nStir.\n`);
    for (const property of ["status", "price", "done"]) expect((await set(writer.call, note, property, null)).status).toBe(200);
    expect(await textOf(note)).toBe("# Soup\n\nStir.\n");

    await sql`UPDATE notebooks.notes SET locked_at = now() WHERE id = ${note.id}::uuid`;
    expect((await set(writer.call, note, "status", "open")).ok).toBe(false);
    expect(await textOf(note)).toBe("# Soup\n\nStir.\n");
  });

  test("the numbers before a change count notes with a value, and those that do not fit the new kind", async () => {
    await clear();
    await create(writer.call, "Amount");
    for (const value of ["12", "12", "soon", "2027-01-15"]) await newNote(`${block(`amount: ${value}`)}# ${value}\n`);
    await newNote("# Without\n");
    await newNote(`${block("amount: 1")}# In another notebook\n`, other.id);
    // A data block that calls itself alike is no value of the property.
    await newNote("# Data\n\n@amount\n:::data\namount: 3\n:::\n");
    expect(await usage(writer.call, "amount")).toEqual({ notes: 4, unfit: 0 });
    expect(await usage(writer.call, "amount", "number")).toEqual({ notes: 4, unfit: 2 });
    expect(await usage(writer.call, "amount", "date")).toEqual({ notes: 4, unfit: 3 });
    expect((await writer.call(`${path("missing")}/usage`)).status).toBe(404);
    // An editor counts its open note itself, with the value that is not saved yet.
    const { shortId } = await newNote(`${block("amount: later")}# Open\n`);
    expect(await (await writer.call(`${path("amount")}/usage?kind=number&without=${shortId}`)).json()).toEqual({ notes: 4, unfit: 2 });
    expect(await usage(writer.call, "amount", "number")).toEqual({ notes: 5, unfit: 3 });
  });

  test("each change is in the activity and tells open pages to read the properties again", async () => {
    await clear();
    await create(writer.call, "Status");
    await change(second.call, "status", { kind: "text" });
    await change(second.call, "status", { name: "State" });
    await remove(writer.call, "status");
    const activity = await sql<{ action: string; metadata: unknown; actor_id: string }[]>`
      SELECT action, metadata, actor_id FROM notebooks.activity_events WHERE notebook_id = ${notebook.id}::uuid ORDER BY id`;
    expect([...activity]).toEqual([
      { action: "property.created", metadata: { key: "status", name: "Status" }, actor_id: writer.id },
      { action: "property.changed", metadata: { key: "status", name: "State" }, actor_id: second.id },
      { action: "property.deleted", metadata: { key: "status", name: "State" }, actor_id: writer.id },
    ]);
    const events = await sql<{ payload: unknown }[]>`
      SELECT payload FROM notebooks.workspace_outbox WHERE notebook_id = ${notebook.id}::uuid ORDER BY seq`;
    expect(events.map(({ payload }) => payload)).toEqual(
      activity.map(() => ({ v: 1, type: "workspace.invalidated", notebookId: notebook.id, reason: "bulk", scopes: ["properties"] })),
    );
  });

  test("a note copied into another notebook uses the property with the same name and kind, or gets a new one", async () => {
    await clear();
    for (const [name, kind] of [
      ["Status", "text"],
      ["Due", "date"],
      ["Cost", "euro"],
    ] as const)
      await create(writer.call, name, kind);
    // The same name under another key, and the same name for another kind.
    await create(writer.call, "State", "text", other.shortId);
    await writer.call(path("state", other.shortId), { method: "PATCH", body: { name: "status" } });
    await create(writer.call, "Due", "text", other.shortId);
    const note = await newNote(`${block("status: open", "due: 2027-01-15", "gone: 7", "cost: 12.5")}# Soup\n`);
    const copied = await writer.call(`/${notebook.shortId}/notes/${note.shortId}/copy`, {
      method: "POST",
      body: { targetNotebookId: other.shortId },
    });
    expect(copied.status).toBe(200);
    expect(await list(writer.call, other.shortId)).toEqual([
      { key: "state", name: "status", kind: "text" },
      { key: "due", name: "Due", kind: "text" },
      { key: "due-2", name: "Due 2", kind: "date" },
      { key: "cost", name: "Cost", kind: "euro" },
    ]);
    const [row] = await sql<{ content_md: string }[]>`SELECT content_md FROM notebooks.notes WHERE notebook_id = ${other.id}::uuid`;
    expect(row!.content_md).toBe(`${block("state: open", "due-2: 2027-01-15", "gone: 7", "cost: 12.5")}# Soup\n`);
    // Where the copy is refused, no property stays behind.
    const refused = await reader.call(`/${notebook.shortId}/notes/${note.shortId}/copy`, {
      method: "POST",
      body: { targetNotebookId: other.shortId },
    });
    expect(refused.ok).toBe(false);
    expect(await list(writer.call, other.shortId)).toHaveLength(4);
  });

  test("a note copied into another notebook brings a deleted property of the same name back, with its key and the new kind", async () => {
    await clear();
    await create(writer.call, "Due", "date");
    await create(writer.call, "Place", "text", other.shortId);
    await writer.call(path("place", other.shortId), { method: "PATCH", body: { name: "due" } });
    const old = await newNote(`${block("place: soon")}# Old\n`, other.id);
    await writer.call(path("place", other.shortId), { method: "DELETE" });
    // "place" belongs to no property here and to a deleted one there, which must not get this value.
    const note = await newNote(`${block("place: Harbour", "due: 2027-01-15")}# Soup\n`);
    const copied = await writer.call(`/${notebook.shortId}/notes/${note.shortId}/copy`, {
      method: "POST",
      body: { targetNotebookId: other.shortId },
    });
    expect(copied.status).toBe(200);
    expect(await list(writer.call, other.shortId)).toEqual([{ key: "place", name: "Due", kind: "date" }]);
    const rows = await sql<{ content_md: string }[]>`
      SELECT content_md FROM notebooks.notes WHERE notebook_id = ${other.id}::uuid AND id <> ${old.id}::uuid`;
    expect(rows.map(({ content_md }) => content_md)).toEqual([`${block("place-2: Harbour", "place: 2027-01-15")}# Soup\n`]);
    expect(await textOf(old)).toBe(`${block("place: soon")}# Old\n`);
  });

  test("the values are found by the search, and its excerpt shows the text of the note", async () => {
    await clear();
    await newNote(`${block("status: zweiundvierzig")}# Soup\n\nStir the pot.\n`);
    const answer = (await (await writer.call("/search?q=zweiundvierzig")).json()) as { data: { note: { title: string } }[] };
    expect(answer.data.map(({ note }) => note.title)).toEqual(["Soup"]);
    expect(JSON.stringify(answer.data)).not.toContain("_properties");
  });

  test("the table refuses what the service refuses, goes with its notebook, and its migration runs again without a change", async () => {
    await clear();
    const garden = { id: crypto.randomUUID(), shortId: testShortId() };
    await sql`INSERT INTO notebooks.notebooks (id, short_id, name) VALUES (${garden.id}::uuid, ${garden.shortId}, 'Shed')`;
    // As a note of today has them: a data block, also at the very top of the text.
    const data = await newNote("@recipe\n:::data\nstatus: open\nportions: 4\n:::\n\n# Soup\n", garden.id);
    const row = () => sql`SELECT * FROM notebooks.notes WHERE id = ${data.id}::uuid`;
    const note = await row();
    expect(note[0]!.data_properties).toEqual({ recipe: { status: "open", portions: 4 } });
    const insert = (key: string, name: string, kind = "text") => sql`
      INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position) VALUES (${garden.id}::uuid, ${key}, ${name}, ${kind}, 0)`;
    try {
      await insert("status", "Status");
      const refused: [[string, string, string?], string][] = [
        [["status", "Other"], "note_properties_pkey"],
        [["other", "STATUS"], "idx_note_properties_name"],
        [["1st", "First"], "note_properties_key"],
        [["a b", "First"], "note_properties_key"],
        [["first", ""], "note_properties_name_length"],
        [["first", "a".repeat(61)], "note_properties_name_length"],
        [["first", "First", "choice"], "note_properties_kind"],
      ];
      for (const [values, constraint] of refused)
        await expect(insert(...values), values.join()).rejects.toThrow(new RegExp(`"${constraint}"`));
      // A deleted one leaves its name to others, but not its key.
      await insert("state", "State");
      await sql`UPDATE notebooks.note_properties SET deleted_at = now() WHERE notebook_id = ${garden.id}::uuid AND key = 'state'`;
      await insert("state-2", "State");
      await expect(insert("state", "Third")).rejects.toThrow(/"note_properties_pkey"/);
      const rows = () => sql`SELECT * FROM notebooks.note_properties WHERE notebook_id = ${garden.id}::uuid`;
      const before = await rows();
      await migrate();
      expect(await rows()).toEqual(before);
      expect(await row()).toEqual(note);
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${garden.id}::uuid`;
      expect(await rows()).toHaveLength(0);
    } finally {
      await sql`DELETE FROM notebooks.notebooks WHERE id = ${garden.id}::uuid`;
    }
  });
});
