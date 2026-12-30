import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import type { FolderView } from "../contracts";
import { changeEntry, copyEntry, createFile, createFolder, replaceFile, useObjectStorage } from "./entries.test-fixture";
import { type Caller, createPerson, createStorageOf, request, send } from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_folder_view");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

const view = async (caller: Caller, id: string, query = ""): Promise<FolderView> => {
  const { status, body } = await send(caller, "GET", `/entries/${id}/view${query}`);
  if (status !== 200) throw new Error(`Expected 200, got ${status}: ${JSON.stringify(body)}`);
  return body;
};
const names = async (caller: Caller, id: string, query = "") => (await view(caller, id, query)).items.map((item) => item.name);
/** Every page of a list, with the size of the pages. */
const allNames = async (caller: Caller, id: string, order: string, limit: number) => {
  const found: string[] = [];
  for (let cursor = ""; ; ) {
    const page = await view(caller, id, `?${order}&limit=${limit}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
    found.push(...page.items.map((item) => item.name));
    if (!page.nextCursor) return found;
    cursor = page.nextCursor;
  }
};
/** Outbox rows of the live updates about one storage, oldest first. */
const published = (storage: string) =>
  sql<{ payload: { a?: true; d?: { type: string; folders?: string[]; entries?: string[] } } }[]>`
    SELECT payload FROM events.outbox WHERE app_id = 'files' AND kind = 'live' AND ordering_key = ${storage} ORDER BY seq`.then((rows) =>
    rows.map((row) => row.payload),
  );

suite("A folder as a page shows it", () => {
  useObjectStorage();

  test("carries the storage, the path, the count, and who changed what last", async () => {
    const [owner, writer] = [await createPerson("Owner"), await createPerson("Writer")];
    const { id: storage } = await createStorageOf(owner, [{ principal: writer.principal, permission: "write" }], "Workshop");
    const projects = await createFolder(owner, storage, "Projects");
    const stairs = await createFolder(owner, projects.id, "Stairs");
    const plan = await createFile(owner, stairs.id, "plan.pdf", "one");
    await replaceFile(writer, plan, "three");

    const shown = await view(writer, stairs.id);
    expect(shown.storage).toEqual({ id: storage, name: "Workshop", icon: "folders", personal: false, permission: "write", access: null });
    expect(shown.path).toEqual([
      { id: storage, name: null },
      { id: projects.id, name: "Projects" },
      { id: stairs.id, name: "Stairs" },
    ]);
    expect(shown).toMatchObject({ fileId: null, count: 1, nextCursor: null });
    expect(shown.items).toEqual([
      { id: plan.id, type: "file", name: "plan.pdf", size: 5, changedAt: expect.any(String), changedBy: writer.name },
    ]);
    // The address of a file shows the folder it is in.
    expect(await view(writer, plan.id)).toEqual({ ...shown, fileId: plan.id });
    // Moving is no change of the file; renaming is one.
    await changeEntry(owner, plan.id, { folderId: projects.id });
    expect((await view(owner, plan.id)).items.find((item) => item.id === plan.id)).toEqual(shown.items[0]);
    await changeEntry(owner, plan.id, { name: "final.pdf" });
    expect((await view(owner, plan.id)).items.find((item) => item.id === plan.id)).toMatchObject({
      name: "final.pdf",
      changedBy: owner.name,
    });
  });

  test("sorts folders first and names the way people read them, in pages that miss nothing", async () => {
    const owner = await createPerson();
    const { id: storage } = await createStorageOf(owner);
    for (const name of ["Zeta", "alpha", "Übersicht", "Umbau"]) await createFolder(owner, storage, name);
    for (const [name, content] of [
      ["Plan 10.pdf", "1"],
      ["Plan 2.pdf", "22"],
      ["plan 1.pdf", "333"],
      ["ärger.txt", "1"],
    ] as const)
      await createFile(owner, storage, name, content);

    const byName = ["alpha", "Übersicht", "Umbau", "Zeta", "ärger.txt", "plan 1.pdf", "Plan 2.pdf", "Plan 10.pdf"];
    const orders = {
      "sort=name": byName,
      "sort=name&direction=desc": [...byName.slice(0, 4).toReversed(), ...byName.slice(4).toReversed()],
      "sort=size": [...byName.slice(0, 4), "ärger.txt", "Plan 10.pdf", "Plan 2.pdf", "plan 1.pdf"],
      "sort=size&direction=desc": [...byName.slice(0, 4), "plan 1.pdf", "Plan 2.pdf", "ärger.txt", "Plan 10.pdf"],
      "sort=changed": ["Zeta", "alpha", "Übersicht", "Umbau", "Plan 10.pdf", "Plan 2.pdf", "plan 1.pdf", "ärger.txt"],
      "sort=changed&direction=desc": ["Umbau", "Übersicht", "alpha", "Zeta", "ärger.txt", "plan 1.pdf", "Plan 2.pdf", "Plan 10.pdf"],
    };
    for (const [order, expected] of Object.entries(orders)) {
      expect(await names(owner, storage, `?${order}`), order).toEqual(expected);
      for (const limit of [1, 3]) expect(await allNames(owner, storage, order, limit), `${order} by ${limit}`).toEqual(expected);
    }

    // The last row of a page goes: the next page goes on where it stood.
    const first = await view(owner, storage, "?limit=5");
    await changeEntry(owner, first.items[4]!.id, { name: "zz.txt" });
    expect(await names(owner, storage, `?limit=5&cursor=${first.nextCursor}`)).toEqual([
      "plan 1.pdf",
      "Plan 2.pdf",
      "Plan 10.pdf",
      "zz.txt",
    ]);
    for (const cursor of ["nonsense", Buffer.from('{"file":1}').toString("base64url")])
      expect((await send(owner, "GET", `/entries/${storage}/view?cursor=${cursor}`)).status).toBe(400);
  });

  test("answers alike for an entry that does not exist and one of somebody else", async () => {
    const [owner, stranger] = [await createPerson(), await createPerson()];
    const { id: storage } = await createStorageOf(owner);
    const folder = await createFolder(owner, storage, "Private");
    const file = await createFile(owner, folder.id, "secret.txt");
    const missing = await send(stranger, "GET", `/entries/${crypto.randomUUID()}/view`);
    expect(missing.status).toBe(404);
    for (const id of [storage, folder.id, file.id, "no-id"]) expect(await send(stranger, "GET", `/entries/${id}/view`)).toEqual(missing);
    expect(await send(stranger, "GET", `/entries/${folder.id}/free-name?name=a`)).toMatchObject({ status: 404, body: missing.body });
  });

  test("suggests a name that is free, also when a number, letters, or the length are in the way", async () => {
    const [owner, reader] = [await createPerson(), await createPerson()];
    const { id: storage } = await createStorageOf(owner, [{ principal: reader.principal, permission: "read" }]);
    const suggested = async (name: string) =>
      (await send(owner, "GET", `/entries/${storage}/free-name?name=${encodeURIComponent(name)}`)).body.name;
    expect(await suggested("New document.docx")).toBe("New document.docx");
    await createFile(owner, storage, "New document.docx");
    await createFile(owner, storage, "new document 2.docx");
    expect(await suggested("New document.docx")).toBe("New document 3.docx");
    await createFolder(owner, storage, ".notes");
    expect(await suggested(".notes")).toBe(".notes 2");
    const long = `${"ä".repeat(125)}.docx`;
    await createFile(owner, storage, long);
    const shorter = await suggested(long);
    expect(shorter).toEndWith(" 2.docx");
    expect(Buffer.byteLength(shorter)).toBeLessThanOrEqual(255);
    await createFile(owner, storage, shorter);
    expect((await send(reader, "GET", `/entries/${storage}/free-name?name=a`)).status).toBe(403);
  });

  test("a blank file opens in its program, carries its extension once, and needs Write", async () => {
    const [owner, reader] = [await createPerson(), await createPerson()];
    const { id: storage } = await createStorageOf(owner, [{ principal: reader.principal, permission: "read" }]);
    const blank = (caller: Caller, name: string, type: string) => send(caller, "POST", `/entries/${storage}/blank-files`, { name, type });
    for (const [name, type, stored] of [
      ["Letter", "document", "Letter.docx"],
      ["Budget.XLSX", "spreadsheet", "Budget.XLSX"],
      ["Talk v1.2", "presentation", "Talk v1.2.pptx"],
      ["Notes", "note", "Notes.md"],
    ] as const) {
      const created = await blank(owner, name, type);
      expect({ status: created.status, name: created.body.name }).toEqual({ status: 201, name: stored });
      const answer = await request(owner, `/entries/${created.body.id}/content`);
      const bytes = new Uint8Array(await answer.arrayBuffer());
      // An office file is a ZIP archive, a note starts with nothing.
      if (type === "note") expect(bytes).toHaveLength(0);
      else expect(new TextDecoder().decode(bytes.subarray(0, 2))).toBe("PK");
    }
    expect((await blank(owner, "Letter", "document")).status).toBe(409);
    expect((await blank(owner, " ", "document")).status).toBe(400);
    expect((await blank(reader, "Mine", "note")).status).toBe(403);
    expect(await names(owner, storage)).toEqual(["Budget.XLSX", "Letter.docx", "Notes.md", "Talk v1.2.pptx"]);
  });

  test("reads 5,000 entries in pages of 1,000, each entry once", async () => {
    const owner = await createPerson();
    const { id: storage } = await createStorageOf(owner);
    await sql`
      WITH file AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, position FROM generate_series(1, 5000) position),
      entries AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
        SELECT id, ${storage}::uuid, ${storage}::uuid, 'Photo ' || position || '.jpg', version_id FROM file
      )
      INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
      SELECT id, version_id, gen_random_uuid(), position, sha256('') FROM file`;
    for (const order of ["sort=name", "sort=size&direction=desc", "sort=changed"]) {
      const started = performance.now();
      const found = await allNames(owner, storage, order, 1000);
      console.info(`5,000 entries, ${order}: ${Math.round(performance.now() - started)} ms`);
      expect(new Set(found).size, order).toBe(5000);
      expect(found, order).toHaveLength(5000);
    }
    expect((await allNames(owner, storage, "sort=name", 1000)).at(-1)).toBe("Photo 5000.jpg");
  });
});

suite("Live updates about files and folders", () => {
  useObjectStorage();

  test("name the folders whose content changed, for each storage its own", async () => {
    const owner = await createPerson();
    const { id: storage } = await createStorageOf(owner);
    const { id: other } = await createStorageOf(owner);
    const folder = await createFolder(owner, storage, "A");
    const target = await createFolder(owner, other, "B");
    const file = await createFile(owner, folder.id, "a.txt");
    const last = async (id: string) => (await published(id)).at(-1)?.d;
    expect(await last(storage)).toMatchObject({ type: "entries.changed", folders: [folder.id], entries: [] });
    await replaceFile(owner, file, "new");
    expect(await last(storage)).toMatchObject({ folders: [folder.id], entries: [file.id] });
    await changeEntry(owner, folder.id, { name: "A2" });
    expect(await last(storage)).toMatchObject({ folders: [storage], entries: [folder.id] });
    await changeEntry(owner, folder.id, { folderId: target.id });
    // The storage it left hears nothing about the folder it went to, whose readers may be others.
    expect(await last(storage)).toMatchObject({ folders: [storage], entries: [folder.id] });
    expect(await last(other)).toMatchObject({ folders: [target.id], entries: [] });
    const heard = (await published(other)).length;
    await copyEntry(owner, file.id, { folderId: storage });
    expect((await published(other)).length).toBe(heard);
    expect(await last(storage)).toMatchObject({ folders: [storage], entries: [] });
  });

  test("announce a change of the storage or its access as one, and nothing when it is refused", async () => {
    const [owner, member] = [await createPerson(), await createPerson()];
    const { id: storage } = await createStorageOf(owner);
    const access = async () => (await published(storage)).filter((row) => row.a).length;
    expect(await access()).toBe(1);
    expect((await send(owner, "POST", `/storages/${storage}/access`, { principal: member.principal, permission: "read" })).status).toBe(
      201,
    );
    expect(await access()).toBe(2);
    expect((await send(owner, "PATCH", `/storages/${storage}`, { name: "Renamed" })).status).toBe(200);
    expect(await access()).toBe(3);
    const heard = (await published(storage)).length;
    expect((await send(member, "POST", `/entries/${storage}/folders`, { name: "No" })).status).toBe(403);
    expect((await send(member, "DELETE", `/storages/${storage}`)).status).toBe(403);
    expect((await published(storage)).length).toBe(heard);
  });
});
