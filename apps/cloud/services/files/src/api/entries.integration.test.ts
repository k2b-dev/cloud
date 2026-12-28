import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import type { Entry } from "../contracts";
import { MAX_COPIED_ENTRIES, MAX_LEVELS, MAX_MOVED_ENTRIES } from "../contracts";
import {
  brokenEntries,
  changeEntry,
  copyEntry,
  createFile,
  createFolder,
  namesIn,
  replaceFile,
  useObjectStorage,
} from "./entries.test-fixture";
import { activityOf, type Caller, createGroup, createPerson, createStorageOf, request, send } from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_entries");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

const setUp = async (count = 1) => {
  const owner = await createPerson();
  const storages: string[] = [];
  for (let index = 0; index < count; index++) storages.push((await createStorageOf(owner)).id);
  return { owner, storages, storage: storages[0]!, other: storages[1]! };
};
const get = (caller: Caller, id: string) => send(caller, "GET", `/entries/${id}`);
const refusal = async (answer: ReturnType<typeof send>) => {
  const { status, body } = await answer;
  return `${status} ${body.code}`;
};
/** The operations of a storage: their action, and how many entries each one changed. */
const operationsOf = async (storage: string) => {
  const operations = new Map<string, { action: string; entries: number }>();
  for (const { operation_id, action } of await activityOf(storage))
    operations.set(operation_id, { action, entries: (operations.get(operation_id)?.entries ?? 0) + 1 });
  return [...operations.values()];
};
/** Folders inside each other, written to the database at once. Returns their IDs from the outside to the inside. */
const chain = async (storage: string, parent: string, length: number) => {
  const ids = Array.from({ length }, () => crypto.randomUUID());
  await sql`
    INSERT INTO files.entries (id, storage_id, parent_id, name)
    SELECT id, ${storage}::uuid, COALESCE(LAG(id) OVER (ORDER BY position), ${parent}::uuid), 'level'
    FROM UNNEST(${sql.array(ids, "uuid")}::uuid[]) WITH ORDINALITY AS level(id, position)`;
  return ids;
};
/** Many empty files in a folder, written to the database at once. */
const fillWith = (storage: string, folder: string, count: number) => sql`
  WITH file AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, position FROM generate_series(1, ${count}::int) position),
  entries AS (
    INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
    SELECT id, ${storage}::uuid, ${folder}::uuid, 'file ' || lpad(position::text, 6, '0'), version_id FROM file
  )
  INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
  SELECT id, version_id, gen_random_uuid(), 3, sha256('') FROM file`;

suite("Files and folders", () => {
  useObjectStorage();

  test("the database itself keeps the tree whole", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Reports");
    const file = await createFile(owner, storage, "a.txt");
    const second = await createFile(owner, storage, "b.txt");
    const add = (values: { storage?: string; parent?: string | null; name?: string | null; version?: string | null }) =>
      sql`
      INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
      VALUES (gen_random_uuid(), ${values.storage ?? storage}::uuid, ${values.parent === undefined ? folder.id : values.parent}::uuid,
        ${values.name === undefined ? "name" : values.name}, ${values.version ?? null}::uuid)`.then(
        () => "stored",
        (error: { constraint?: string }) => error.constraint,
      );
    expect(await add({ storage: other })).toBe("entries_same_storage");
    expect(await add({ parent: crypto.randomUUID() })).toBe("entries_same_storage");
    expect(await add({ parent: null })).toBe("entries_top_folder");
    expect(await add({ name: null })).toBe("entries_top_folder");
    expect(await add({ name: "a/b" })).toBe("entries_name");
    expect(await add({ name: "" })).toBe("entries_name");
    expect(await add({ name: "ü".repeat(128) })).toBe("entries_name");
    expect(await add({ name: `${"ü".repeat(127)}x` })).toBe("stored");
    expect(await add({ parent: storage, name: "Reports" })).toBe("entries_one_name");
    // The version of another file, and one that does not exist.
    expect(await add({ version: second.version!.id })).toBe("entries_current_version");
    const point = await sql`UPDATE files.entries SET version_id = ${second.version!.id}::uuid WHERE id = ${file.id}::uuid`.then(
      () => "stored",
      (error: { constraint?: string }) => error.constraint,
    );
    expect(point).toBe("entries_current_version");
    // A folder with something in it does not go alone, and neither changes the storage alone.
    for (const change of [
      sql`DELETE FROM files.entries WHERE id = ${folder.id}::uuid`,
      sql`UPDATE files.entries SET storage_id = ${other}::uuid, parent_id = ${other}::uuid WHERE id = ${folder.id}::uuid`,
    ])
      await expect(Promise.resolve(change)).rejects.toMatchObject({ constraint: "entries_same_storage" });
  });

  test("a storage has a top folder with its ID, which nobody renames, moves, or copies", async () => {
    const { owner, storage } = await setUp();
    const folder = await createFolder(owner, storage, "Reports");
    expect((await get(owner, storage)).body).toEqual({
      id: storage,
      type: "folder",
      name: null,
      folderId: null,
      storageId: storage,
      createdAt: expect.any(String),
      version: null,
    });
    expect(await refusal(send(owner, "PATCH", `/entries/${storage}`, { name: "Other" }))).toBe("409 TOP_FOLDER");
    expect(await refusal(send(owner, "PATCH", `/entries/${storage}`, { folderId: folder.id }))).toBe("409 TOP_FOLDER");
    expect(await refusal(send(owner, "POST", `/entries/${storage}/copy`, { folderId: folder.id, name: "Copy" }))).toBe("409 TOP_FOLDER");
    expect(await refusal(send(owner, "GET", `/entries/${storage}/move-preview?folderId=${folder.id}`))).toBe("409 TOP_FOLDER");
    const personal = (await send(owner, "GET", "/storages/personal")).body.id;
    expect((await get(owner, personal)).body).toMatchObject({ id: personal, type: "folder", folderId: null });
  });

  test("a name is compared and stored with composed characters, and refused when it cannot be one", async () => {
    const { owner, storage } = await setUp();
    const composed = "Übersicht";
    const apart = composed.normalize("NFD");
    expect(apart).not.toBe(composed);
    const folder = await createFolder(owner, storage, apart);
    expect(folder.name).toBe(composed);
    expect(await refusal(send(owner, "POST", `/entries/${storage}/folders`, { name: composed }))).toBe("409 NAME_TAKEN");
    for (const name of [composed, apart])
      expect((await send(owner, "GET", `/entries/${storage}/children?name=${encodeURIComponent(name)}`)).body.items).toEqual([folder]);

    // Capital letters and spaces around a name make another name; nothing is changed silently.
    for (const name of ["übersicht", " Übersicht", "Übersicht ", "..."]) expect((await createFolder(owner, storage, name)).name).toBe(name);
    expect(await namesIn(owner, storage)).toEqual([" Übersicht", "...", "Übersicht", "Übersicht ", "übersicht"]);

    // U+0958 has 3 bytes and is written as two characters with 6 bytes when composed.
    const grows = "\u0958".repeat(43);
    expect(Buffer.byteLength(grows)).toBe(129);
    const tooLong = {
      status: 400,
      body: { code: "NAME_LONG", message: expect.stringContaining("has 258 bytes and at most 255 are allowed") },
    };
    expect(await send(owner, "POST", `/entries/${storage}/folders`, { name: grows })).toEqual(tooLong);
    expect((await createFolder(owner, storage, "\u0958".repeat(42))).name).toHaveLength(84);
    expect((await createFolder(owner, storage, "x".repeat(255))).name).toHaveLength(255);
  });

  test("a name that cannot be one is refused in every place, in the language of the request", async () => {
    for (const [name, code] of [
      ["", "NAME_EMPTY"],
      ["  ", "NAME_EMPTY"],
      ["\u200b", "NAME_EMPTY"],
      [".", "NAME_DOTS"],
      ["..", "NAME_DOTS"],
      ["a/b", "NAME_SLASH"],
      ["a\nb", "NAME_CONTROL"],
      ["a\u0000b", "NAME_CONTROL"],
      ["a\u007fb", "NAME_CONTROL"],
      ["\ud800", "NAME_CONTROL"],
      ["x".repeat(256), "NAME_LONG"],
    ] as const) {
      // Somebody else for each name, because one person can only send so many requests.
      const { owner, storage } = await setUp();
      const file = await createFile(owner, storage, "a.txt");
      expect(await refusal(send(owner, "POST", `/entries/${storage}/folders`, { name }))).toBe(`400 ${code}`);
      expect(await refusal(send(owner, "PATCH", `/entries/${file.id}`, { name }))).toBe(`400 ${code}`);
      expect(await refusal(send(owner, "POST", `/entries/${file.id}/copy`, { folderId: storage, name }))).toBe(`400 ${code}`);
      // Half a character does not survive an address: it arrives as U+FFFD, which is a name.
      if (name === "\ud800") continue;
      expect(await refusal(send(owner, "POST", `/entries/${storage}/files?name=${encodeURIComponent(name)}`, new Uint8Array(1)))).toBe(
        `400 ${code}`,
      );
      expect(await refusal(send(owner, "GET", `/entries/${storage}/children?name=${encodeURIComponent(name)}`))).toBe(`400 ${code}`);
    }
    const { owner, storage } = await setUp();
    await createFolder(owner, storage, "Übersicht");
    const german = await request(owner, `/entries/${storage}/folders`, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "de" },
      body: JSON.stringify({ name: "Übersicht" }),
    });
    expect((await german.json()).message).toContain("In diesem Ordner gibt es schon");
  });

  test("an entry keeps its ID, versions, and history through every change, and the history is enough to go back", async () => {
    const { owner, storage, other } = await setUp(2);
    const [from, to] = [await createFolder(owner, storage, "From"), await createFolder(owner, other, "To")];
    const file = await createFile(owner, from.id, "a.txt", "one");
    const replaced = await replaceFile(owner, file, "two");
    expect(replaced).toMatchObject({ id: file.id, createdAt: file.createdAt, version: { size: 3 } });
    expect(replaced.version!.id).not.toBe(file.version!.id);
    expect(await changeEntry(owner, file.id, { name: "b.txt" })).toEqual({ ...replaced, name: "b.txt" });
    const moved = await changeEntry(owner, file.id, { folderId: to.id, name: "c.txt" });
    expect(moved).toEqual({ ...replaced, name: "c.txt", folderId: to.id, storageId: other });
    expect(await sql`SELECT 1 FROM files.versions WHERE entry_id = ${file.id}::uuid`).toHaveLength(2);

    const history = await sql<{ action: string; storage_id: string; before: Record<string, unknown>; after: Record<string, unknown> }[]>`
      SELECT action, storage_id, before, after FROM files.activity WHERE entry_id = ${file.id}::uuid ORDER BY id`;
    const states = [
      { storageId: storage, folderId: from.id, name: "a.txt", versionId: file.version!.id },
      { storageId: storage, folderId: from.id, name: "a.txt", versionId: replaced.version!.id },
      { storageId: storage, folderId: from.id, name: "b.txt", versionId: replaced.version!.id },
      { storageId: other, folderId: to.id, name: "c.txt", versionId: replaced.version!.id },
    ];
    expect([...history]).toEqual([
      { action: "file.created", storage_id: storage, before: null, after: states[0] } as never,
      { action: "file.replaced", storage_id: storage, before: states[0], after: states[1] } as never,
      { action: "entry.renamed", storage_id: storage, before: states[1], after: states[2] } as never,
      { action: "entry.moved", storage_id: other, before: states[2], after: states[3] } as never,
    ]);
  });

  test("a large folder moves within its storage by changing one row", async () => {
    const { owner, storage } = await setUp();
    const [folder, target] = [await createFolder(owner, storage, "Large"), await createFolder(owner, storage, "Target")];
    await fillWith(storage, folder.id, 500);
    const before = await operationsOf(storage);
    await changeEntry(owner, folder.id, { name: "Larger" });
    await changeEntry(owner, folder.id, { folderId: target.id });
    expect((await operationsOf(storage)).slice(before.length)).toEqual([
      { action: "entry.renamed", entries: 1 },
      { action: "entry.moved", entries: 1 },
    ]);
    expect(await brokenEntries([storage])).toEqual([]);
  });

  test("the same request a second time does nothing twice", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Reports");
    const file = await createFile(owner, storage, "a.txt", "one");
    const activity = async () => (await activityOf(storage)).length + (await activityOf(other)).length;

    let before = await activity();
    expect(await refusal(send(owner, "POST", `/entries/${storage}/folders`, { name: "Reports" }))).toBe("409 NAME_TAKEN");
    expect(await refusal(send(owner, "POST", `/entries/${storage}/files?name=a.txt`, new Uint8Array(3)))).toBe("409 NAME_TAKEN");
    expect(await activity()).toBe(before);

    // The second replacement finds the version of the first one, and the fingerprint says that it is the same content.
    const replace = () => send(owner, "PUT", `/entries/${file.id}/content?version=${file.version!.id}`, new TextEncoder().encode("two"));
    const first = await replace();
    before = await activity();
    expect(await replace()).toEqual({
      status: 409,
      body: { message: expect.any(String), code: "VERSION_CONFLICT", current: first.body.version },
    });

    for (const change of [{ name: "b.txt" }, { folderId: folder.id }, { folderId: other, name: "c.txt" }, { name: "c.txt" }]) {
      const once = await changeEntry(owner, file.id, change);
      before = await activity();
      expect(await changeEntry(owner, file.id, change)).toEqual(once);
      expect(await activity()).toBe(before);
    }
    await copyEntry(owner, folder.id, { folderId: other });
    before = await activity();
    expect(await refusal(send(owner, "POST", `/entries/${folder.id}/copy`, { folderId: other }))).toBe("409 NAME_TAKEN");
    expect(await activity()).toBe(before);
  });

  test("folders nest 100 levels deep, counted for everything that moves or is copied", async () => {
    const { owner, storage, other } = await setUp(2);
    const levels = await chain(storage, storage, MAX_LEVELS);
    const [last, above] = [levels.at(-1)!, levels.at(-2)!];
    expect(await refusal(send(owner, "POST", `/entries/${last}/folders`, { name: "deeper" }))).toBe("409 TOO_MANY_LEVELS");
    expect(await refusal(send(owner, "POST", `/entries/${last}/files?name=deeper`, new Uint8Array(1)))).toBe("409 TOO_MANY_LEVELS");
    await createFile(owner, above, "deepest.txt");

    // Two levels, of which only the first would fit.
    for (const target of [storage, other]) {
      const branch = await createFolder(owner, target, "Branch");
      await createFile(owner, branch.id, "leaf.txt");
      const twig = await createFolder(owner, target, "Twig");
      expect(await refusal(send(owner, "PATCH", `/entries/${branch.id}`, { folderId: above }))).toBe("409 TOO_MANY_LEVELS");
      expect(await refusal(send(owner, "POST", `/entries/${branch.id}/copy`, { folderId: above }))).toBe("409 TOO_MANY_LEVELS");
      expect((await changeEntry(owner, branch.id, { folderId: levels.at(-3)! })).folderId).toBe(levels.at(-3)!);
      expect((await changeEntry(owner, twig.id, { folderId: above })).storageId).toBe(storage);
      await changeEntry(owner, branch.id, { name: `Branch of ${target}` });
      await changeEntry(owner, twig.id, { name: `Twig of ${target}` });
    }
    // The whole chain does not fit below another folder, in either storage.
    for (const target of [await createFolder(owner, storage, "Down"), await createFolder(owner, other, "Down")]) {
      expect(await refusal(send(owner, "PATCH", `/entries/${levels[0]}`, { folderId: target.id }))).toBe("409 TOO_MANY_LEVELS");
      expect(await refusal(send(owner, "POST", `/entries/${levels[0]}/copy`, { folderId: target.id }))).toBe("409 TOO_MANY_LEVELS");
    }
    expect((await changeEntry(owner, levels[0]!, { folderId: other })).storageId).toBe(other);
    expect(await brokenEntries([storage, other])).toEqual([]);
  });

  test("nothing goes into itself, and nothing goes into a file", async () => {
    const { owner, storage } = await setUp();
    const outer = await createFolder(owner, storage, "Outer");
    const inner = await createFolder(owner, outer.id, "Inner");
    const file = await createFile(owner, storage, "a.txt");
    for (const folderId of [outer.id, inner.id])
      expect(await refusal(send(owner, "PATCH", `/entries/${outer.id}`, { folderId }))).toBe("409 INTO_ITSELF");
    for (const [method, path, body] of [
      ["PATCH", `/entries/${outer.id}`, { folderId: file.id }],
      ["POST", `/entries/${outer.id}/copy`, { folderId: file.id }],
      ["POST", `/entries/${file.id}/folders`, { name: "in a file" }],
      ["POST", `/entries/${file.id}/files?name=x`, new Uint8Array(1)],
      ["GET", `/entries/${file.id}/children`, undefined],
      ["GET", `/entries/${outer.id}/move-preview?folderId=${file.id}`, undefined],
    ] as const)
      expect(await refusal(send(owner, method, path, body))).toBe("409 NOT_A_FOLDER");
    expect(await refusal(send(owner, "GET", `/entries/${outer.id}/content`))).toBe("409 NOT_A_FILE");
    expect(await refusal(send(owner, "PUT", `/entries/${outer.id}/content?version=${file.version!.id}`, new Uint8Array(1)))).toBe(
      "409 NOT_A_FILE",
    );
    // A copy of a folder may go into the folder: it holds what was there before.
    const copy = await copyEntry(owner, outer.id, { folderId: inner.id });
    expect(await namesIn(owner, copy.id)).toEqual(["Inner"]);
    expect(await brokenEntries([storage])).toEqual([]);
  });

  test("a folder is listed in pages with an order that stays the same while the folder changes", async () => {
    const { owner, storage } = await setUp();
    const folder = await createFolder(owner, storage, "Many");
    await fillWith(storage, folder.id, 25);
    const page = async (cursor?: string) =>
      (await send(owner, "GET", `/entries/${folder.id}/children?limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`))
        .body as {
        items: Entry[];
        nextCursor: string | null;
      };
    const first = await page();
    expect(first.items.map((entry) => entry.name)).toEqual(
      Array.from({ length: 10 }, (_, index) => `file ${String(index + 1).padStart(6, "0")}`),
    );
    // What was the last entry of the page goes away, and something new comes before the next one.
    await changeEntry(owner, first.items[9]!.id, { name: "zz" });
    await createFolder(owner, folder.id, "file 000001a");
    const second = await page(first.nextCursor!);
    const third = await page(second.nextCursor!);
    expect(third.nextCursor).toBeNull();
    const seen = [...first.items, ...second.items, ...third.items].map((entry) => entry.name);
    expect(seen).toEqual([...Array.from({ length: 25 }, (_, index) => `file ${String(index + 1).padStart(6, "0")}`), "zz"]);
    for (const query of ["limit=0", "limit=201", "limit=x", "cursor=%00"])
      expect((await send(owner, "GET", `/entries/${folder.id}/children?${query}`)).status).toBe(400);
    expect((await send(owner, "GET", `/entries/${folder.id}/children?cursor=zzz`)).body).toEqual({ items: [], nextCursor: null });
  });

  test("a folder goes to another storage with everything in it, all or nothing", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Project");
    const inner = await createFolder(owner, folder.id, "Inner");
    const file = await createFile(owner, inner.id, "a.txt", "one");
    const replaced = await replaceFile(owner, file, "two");
    await createFolder(owner, other, "Project");
    const before = [...(await sql`SELECT * FROM files.entries WHERE storage_id = ${storage}::uuid ORDER BY id`)];
    expect(await refusal(send(owner, "PATCH", `/entries/${folder.id}`, { folderId: other }))).toBe("409 NAME_TAKEN");
    expect([...(await sql`SELECT * FROM files.entries WHERE storage_id = ${storage}::uuid ORDER BY id`)]).toEqual(before);

    await changeEntry(owner, folder.id, { folderId: other, name: "Project 2" });
    expect((await get(owner, file.id)).body).toEqual({ ...replaced, storageId: other });
    expect(await namesIn(owner, storage)).toEqual([]);
    expect(await sql`SELECT 1 FROM files.versions WHERE entry_id = ${file.id}::uuid`).toHaveLength(2);
    expect((await operationsOf(other)).at(-1)).toEqual({ action: "entry.moved", entries: 3 });
    const rows = await sql<{ entry_id: string; before: unknown; after: unknown }[]>`
      SELECT entry_id, before, after FROM files.activity WHERE storage_id = ${other}::uuid AND action = 'entry.moved'`;
    expect(rows.find((row) => row.entry_id === folder.id)).toMatchObject({
      before: { storageId: storage, folderId: storage, name: "Project", versionId: null },
      after: { storageId: other, folderId: other, name: "Project 2", versionId: null },
    });
    expect(rows.find((row) => row.entry_id === file.id)).toMatchObject({
      before: { storageId: storage, folderId: inner.id, name: "a.txt", versionId: replaced.version!.id },
      after: { storageId: other, folderId: inner.id, name: "a.txt", versionId: replaced.version!.id },
    });
    expect(await brokenEntries([storage, other])).toEqual([]);
  });

  test("a copy has IDs of its own, the current versions, and the same contents", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Project");
    const inner = await createFolder(owner, folder.id, "Inner");
    const file = await replaceFile(owner, await createFile(owner, inner.id, "a.txt", "one"), "two");
    const contents = async (entry: string) =>
      (await sql<{ content_id: string }[]>`SELECT content_id FROM files.versions WHERE entry_id = ${entry}::uuid`).map(
        (row) => row.content_id,
      );

    const copy = await copyEntry(owner, folder.id, { folderId: other, name: "Copy" });
    const copiedInner = (await send(owner, "GET", `/entries/${copy.id}/children`)).body.items[0] as Entry;
    const copied = (await send(owner, "GET", `/entries/${copiedInner.id}/children`)).body.items[0] as Entry;
    expect(copied).toMatchObject({ name: "a.txt", storageId: other, version: { size: 3, fingerprint: file.version!.fingerprint } });
    expect(new Set([folder.id, inner.id, file.id, copy.id, copiedInner.id, copied.id]).size).toBe(6);
    expect(copied.version!.id).not.toBe(file.version!.id);
    const [source, taken] = [await contents(file.id), await contents(copied.id)];
    expect(source).toHaveLength(2);
    expect(taken).toHaveLength(1);
    expect(source).toContain(taken[0]!);
    expect((await operationsOf(other)).at(-1)).toEqual({ action: "entry.copied", entries: 3 });
    // From now on the two have nothing to do with each other.
    await replaceFile(owner, copied, "three");
    expect((await get(owner, file.id)).body).toEqual(file);
    expect(await brokenEntries([storage, other])).toEqual([]);
  });

  test("too many entries are refused before anything changes", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Large");
    await fillWith(storage, folder.id, MAX_MOVED_ENTRIES);
    const moved = await send(owner, "PATCH", `/entries/${folder.id}`, { folderId: other });
    expect(moved).toMatchObject({ status: 409, body: { code: "TOO_MANY_TO_MOVE", message: expect.stringContaining("50,000") } });
    // Within the storage the size does not matter.
    await changeEntry(owner, folder.id, { name: "Large as ever" });
    await sql`UPDATE files.entries SET parent_id = ${storage}::uuid WHERE parent_id = ${folder.id}::uuid AND name = 'file 000001'`;
    await changeEntry(owner, folder.id, { folderId: other });
    expect((await operationsOf(other)).at(-1)).toEqual({ action: "entry.moved", entries: MAX_MOVED_ENTRIES });

    await sql`
      WITH file AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, position FROM generate_series(1, 50001) position),
      entries AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
        SELECT id, ${other}::uuid, ${folder.id}::uuid, 'more ' || position, version_id FROM file)
      INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
      SELECT id, version_id, gen_random_uuid(), 3, sha256('') FROM file`;
    const copied = await send(owner, "POST", `/entries/${folder.id}/copy`, { folderId: storage });
    expect(copied).toMatchObject({ status: 409, body: { code: "TOO_MANY_TO_COPY", message: expect.stringContaining("100,000") } });
    expect(await namesIn(owner, storage)).toEqual(["file 000001"]);
    await sql`UPDATE files.entries SET parent_id = ${other}::uuid WHERE parent_id = ${folder.id}::uuid AND name = 'more 1'`;
    await copyEntry(owner, folder.id, { folderId: storage });
    expect((await operationsOf(storage)).at(-1)).toEqual({ action: "entry.copied", entries: MAX_COPIED_ENTRIES });
  });

  test("the preview counts the people and groups the other storage is shared with, and says nothing else", async () => {
    const { owner, storage } = await setUp();
    const [member, reader] = [await createPerson(), await createPerson()];
    const team = await createGroup([member, reader]);
    const { id: shared } = await createStorageOf(owner, [
      { principal: member.principal, permission: "write" },
      { principal: reader.principal, permission: "read" },
      { principal: team.principal, permission: "read" },
    ]);
    const file = await createFile(owner, storage, "a.txt");
    const target = await createFolder(owner, shared, "Inbox");
    const preview = (folderId: string) => send(owner, "GET", `/entries/${file.id}/move-preview?folderId=${folderId}`);
    expect(await preview(target.id)).toEqual({ status: 200, body: { storageId: shared, otherStorage: true, people: 3, groups: 1 } });
    expect((await preview(storage)).body).toEqual({ storageId: storage, otherStorage: false, people: 1, groups: 0 });
    // Looking changes nothing.
    expect((await get(owner, file.id)).body.folderId).toBe(storage);
  });

  test("nothing in a deleted storage is found until it is restored", async () => {
    const { owner, storage, other } = await setUp(2);
    const folder = await createFolder(owner, storage, "Reports");
    const file = await createFile(owner, folder.id, "a.txt");
    await send(owner, "DELETE", `/storages/${storage}`);
    for (const id of [storage, folder.id, file.id]) expect((await get(owner, id)).status).toBe(404);
    const mine = await createFile(owner, other, "b.txt");
    expect((await send(owner, "PATCH", `/entries/${mine.id}`, { folderId: folder.id })).status).toBe(404);
    await send(owner, "POST", `/storages/${storage}/restore`);
    expect((await get(owner, file.id)).body).toEqual(file);
  });

  test("an administrator sees how much one storage holds, and nothing of what it is", async () => {
    const { owner, storage, other } = await setUp(2);
    const admin = await createPerson("Ada Admin", { admin: true });
    const usage = (id: string) => send(admin, "GET", `/admin/storages/${id}/usage`);
    expect((await usage(storage)).body).toEqual({ files: 0, size: 0, earlierVersions: 0 });
    const folder = await createFolder(owner, storage, "Reports");
    await replaceFile(owner, await createFile(owner, folder.id, "a.txt", "12345"), "123");
    await createFile(owner, storage, "b.txt", "1234567");
    expect((await usage(storage)).body).toEqual({ files: 2, size: 10, earlierVersions: 5 });
    await copyEntry(owner, folder.id, { folderId: other });
    expect((await usage(other)).body).toEqual({ files: 1, size: 3, earlierVersions: 0 });
    await send(owner, "DELETE", `/storages/${storage}`);
    expect((await usage(storage)).body).toMatchObject({ files: 2 });
    for (const id of [crypto.randomUUID(), "no-id"]) expect((await usage(id)).status).toBe(404);
    expect((await get(admin, folder.id)).status).toBe(404);
  });
});
