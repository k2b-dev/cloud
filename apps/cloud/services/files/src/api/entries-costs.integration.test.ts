import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { withSingleConnectionSql } from "../../../../../../scripts/fixtures/single-connection-sql";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { maintainStorages } from "../service/maintenance";
import { bytesOf, changeEntry, copyEntry, createFile, createFolder, replaceFile, useObjectStorage } from "./entries.test-fixture";
import { createAccount, createGroup, createPerson, createStorageOf, request, send } from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_entries_costs");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

/** Files in a folder, written to the database at once. */
const fillWith = (storage: string, folder: string, count: number, name = "file") => sql`
  WITH file AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, position FROM generate_series(1, ${count}::int) position),
  entries AS (
    INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
    SELECT id, ${storage}::uuid, ${folder}::uuid, ${`${name} `} || position, version_id FROM file
  )
  INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
  SELECT id, version_id, gen_random_uuid(), 3, sha256('') FROM file`;
/** Empty subfolders of a folder. */
const nestInto = (storage: string, folder: string, count: number) => sql`
  INSERT INTO files.entries (id, storage_id, parent_id, name)
  SELECT gen_random_uuid(), ${storage}::uuid, ${folder}::uuid, 'folder ' || position FROM generate_series(1, ${count}::int) position`;

/** Rows and entries of indexes that were read so far, those of references and triggers too. Needs one connection for everything. */
const rowsRead = async () => {
  await sql`SELECT pg_stat_force_next_flush()`;
  const [row] = await sql<{ rows: number }[]>`
    SELECT SUM(seq_tup_read + idx_tup_fetch)::float8 + (
      SELECT SUM(idx_tup_read) FROM pg_stat_user_indexes WHERE schemaname = 'files' AND relname IN ('entries', 'versions')
    )::float8 AS rows FROM pg_stat_user_tables WHERE schemaname = 'files' AND relname IN ('entries', 'versions')`;
  return row!.rows;
};
/** Removes a storage for good, with everything in it. */
const removeForGood = async (storage: string, entries: number) => {
  await sql`DELETE FROM files.storages WHERE id = ${storage}::uuid`;
  const removed = await maintainStorages({ now: new Date(), signal: new AbortController().signal, heartbeat: async () => {} });
  expect(removed).toMatchObject({ entries, failed: 0 });
};

suite("What files and folders cost the database", () => {
  useObjectStorage();

  test("each request sends a small number of statements, sign-in and permissions included", async () => {
    const [owner, member, account] = [await createPerson(), await createPerson(), await createAccount()];
    const team = await createGroup([member]);
    const { id: storage } = await createStorageOf(owner, [
      { principal: team.principal, permission: "write" },
      { principal: account.principal, permission: "write" },
    ]);
    const { id: other } = await createStorageOf(owner, [
      { principal: team.principal, permission: "write" },
      { principal: account.principal, permission: "write" },
    ]);
    // The numbers do not depend on how much there is.
    await fillWith(storage, (await createFolder(owner, storage, "Many")).id, 1000);
    const meter = await meterSql();
    try {
      const counts: Record<string, Record<string, number>> = {};
      for (const [kind, caller] of [
        ["person", member],
        ["service account", account],
      ] as const) {
        const folder = await createFolder(caller, storage, kind);
        await fillWith(storage, folder.id, 200);
        const file = await createFile(caller, folder.id, "a.txt");
        const count = async (run: () => Promise<{ status: number }>) =>
          (
            await meter.during(async () => {
              expect((await run()).status).toBeLessThan(300);
            })
          ).length;
        counts[kind] = {
          "open a folder": await count(() => send(caller, "GET", `/entries/${folder.id}/children?limit=200`)),
          "open a folder as a page": await count(() => send(caller, "GET", `/entries/${folder.id}/view`)),
          "get an entry": await count(() => send(caller, "GET", `/entries/${file.id}`)),
          download: await count(() => request(caller, `/entries/${file.id}/content`)),
          upload: await count(() => send(caller, "POST", `/entries/${folder.id}/files?name=b.txt`, bytesOf("small"))),
          replace: await count(() => send(caller, "PUT", `/entries/${file.id}/content?version=${file.version!.id}`, bytesOf("small"))),
          "create a folder": await count(() => send(caller, "POST", `/entries/${folder.id}/folders`, { name: "New" })),
          rename: await count(() => send(caller, "PATCH", `/entries/${file.id}`, { name: "c.txt" })),
          "copy a folder": await count(() => send(caller, "POST", `/entries/${folder.id}/copy`, { folderId: other })),
          "move a folder to another storage": await count(() =>
            send(caller, "PATCH", `/entries/${folder.id}`, { folderId: other, name: `${kind} 2` }),
          ),
        };
      }
      // The reached numbers, not the limits, so that every statement more is noticed. Limits: 10 to open a folder, 20 to upload.
      expect(counts).toEqual({
        person: {
          "open a folder": 5,
          "open a folder as a page": 7,
          "get an entry": 4,
          download: 5,
          upload: 20,
          replace: 18,
          "create a folder": 18,
          rename: 17,
          "copy a folder": 17,
          "move a folder to another storage": 19,
        },
        "service account": {
          "open a folder": 6,
          "open a folder as a page": 8,
          "get an entry": 5,
          download: 6,
          upload: 20,
          replace: 18,
          "create a folder": 18,
          rename: 17,
          "copy a folder": 17,
          "move a folder to another storage": 19,
        },
      });
    } finally {
      await meter.close();
    }
  });

  test("no action on a small folder reads a whole table", async () => {
    const owner = await createPerson();
    const { id: storage } = await createStorageOf(owner);
    const { id: other } = await createStorageOf(owner);
    await fillWith(other, (await createFolder(owner, other, "Many")).id, 20_000);
    const folder = await createFolder(owner, storage, "Small");
    const file = await createFile(owner, folder.id, "a.txt");
    // In a storage whose few folders are very full, the database expects as much in every other folder, also in empty ones.
    const [nested, shelf] = [await createFolder(owner, other, "Nested"), await createFolder(owner, other, "Shelf")];
    await nestInto(other, nested.id, 30);
    await sql`ANALYZE files.entries, files.versions, files.storages`;
    const scans = async () => {
      await sql`SELECT pg_stat_force_next_flush()`;
      return Object.fromEntries(
        (
          await sql<{ relname: string; whole: number; indexed: number }[]>`
            SELECT relname, seq_scan::int AS whole, idx_scan::int AS indexed FROM pg_stat_user_tables
            WHERE schemaname = 'files' AND relname IN ('entries', 'versions')`
        ).map(({ relname, whole, indexed }) => [relname, { whole, indexed }]),
      );
    };
    // PostgreSQL counts the scans of a connection itself, those of references and triggers too. One connection has them all.
    await withSingleConnectionSql(async () => {
      const before = await scans();
      const actions: Record<string, () => Promise<unknown>> = {
        list: () => send(owner, "GET", `/entries/${folder.id}/children`),
        "find a name": () => send(owner, "GET", `/entries/${folder.id}/children?name=a.txt`),
        "create a folder": () => createFolder(owner, folder.id, "New"),
        upload: () => createFile(owner, folder.id, "b.txt"),
        replace: () => replaceFile(owner, file, "new"),
        rename: () => changeEntry(owner, folder.id, { name: "Smaller" }),
        copy: () => copyEntry(owner, folder.id, { folderId: storage, name: "Copy" }),
        "move to another storage": () => changeEntry(owner, folder.id, { folderId: other }),
        "move subfolders within a storage": () => changeEntry(owner, nested.id, { folderId: shelf.id }),
        "copy subfolders": () => copyEntry(owner, nested.id, { folderId: storage, name: "Nested copy" }),
        "move subfolders to another storage": () => changeEntry(owner, nested.id, { folderId: storage }),
        "move subfolders back": () => changeEntry(owner, nested.id, { folderId: other }),
      };
      let last = before;
      for (const [action, run] of Object.entries(actions)) {
        await run();
        const now = await scans();
        const whole = Object.entries(now).flatMap(([table, { whole }]) => (whole > (last[table]?.whole ?? 0) ? [table] : []));
        expect({ action, whole }).toEqual({ action, whole: [] });
        // The counters do count.
        expect(now.entries!.indexed).toBeGreaterThan(last.entries!.indexed);
        last = now;
      }
    });
  });

  test("removing a storage with a very full folder does not read all of it for each other folder", async () => {
    const owner = await createPerson();
    const { id: storage } = await createStorageOf(owner);
    const [files, folders] = [20_000, 300];
    await fillWith(storage, (await createFolder(owner, storage, "Many")).id, files);
    await nestInto(storage, (await createFolder(owner, storage, "Nested")).id, folders);
    await sql`ANALYZE files.entries, files.versions, files.storages`;
    await withSingleConnectionSql(async () => {
      const before = await rowsRead();
      await removeForGood(storage, files + folders + 3);
      expect(((await rowsRead()) - before) / (files + folders)).toBeLessThan(60);
    });
  });

  // As after an import into a new storage: the statistics are there, and the storage is not in them.
  for (const [state, others] of [
    ["knows only other storages", 20_000],
    ["knows only empty storages", 0],
  ] as const)
    test(`a large folder costs as much as it holds, also while the database ${state}`, async () => {
      const owner = await createPerson();
      await sql`DELETE FROM files.storages`;
      await sql`DELETE FROM files.entries`;
      const { id: known } = await createStorageOf(owner);
      const createStorages = async () =>
        [(await createStorageOf(owner)).id, (await createStorageOf(owner)).id, (await createStorageOf(owner)).id] as const;
      const empty = others > 0 ? null : await createStorages();
      // Long names make the index with the names more expensive than any other, so the database takes another one if it can.
      if (others > 0) await fillWith(known, (await createFolder(owner, known, "Known")).id, others, "long name ".repeat(15));
      await sql`ALTER TABLE files.entries SET (autovacuum_enabled = false)`;
      await sql`ALTER TABLE files.versions SET (autovacuum_enabled = false)`;
      await sql`VACUUM FULL ANALYZE files.entries, files.versions, files.storages`;
      const [from, to, copies] = empty ?? (await createStorages());
      const folder = await createFolder(owner, from, "Large");
      const files = 3000;
      await fillWith(from, folder.id, files);
      await withSingleConnectionSql(async () => {
        const actions: Record<string, () => Promise<unknown>> = {
          copy: () => copyEntry(owner, folder.id, { folderId: copies }),
          "move to another storage": () => changeEntry(owner, folder.id, { folderId: to }),
          "move back": () => changeEntry(owner, folder.id, { folderId: from }),
          "remove for good": () => removeForGood(from, files + 2),
        };
        let last = await rowsRead();
        for (const [action, run] of Object.entries(actions)) {
          await run();
          const now = await rowsRead();
          // Looking through the storage for each file would read millions.
          const perFile = (now - last) / files;
          expect(perFile, action).toBeGreaterThan(1);
          expect(perFile, action).toBeLessThan(60);
          last = now;
        }
      });
    });
});
