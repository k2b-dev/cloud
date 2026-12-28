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
          "get an entry": 4,
          download: 5,
          upload: 18,
          replace: 16,
          "create a folder": 14,
          rename: 13,
          "copy a folder": 13,
          "move a folder to another storage": 14,
        },
        "service account": {
          "open a folder": 6,
          "get an entry": 5,
          download: 6,
          upload: 19,
          replace: 17,
          "create a folder": 15,
          rename: 14,
          "copy a folder": 14,
          "move a folder to another storage": 15,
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

  test("a large folder costs as much as it holds, also while the database has no statistics about its storage", async () => {
    const owner = await createPerson();
    const { id: known } = await createStorageOf(owner);
    // Long names make the index with the names more expensive than any other, so the database takes another one if it can.
    await fillWith(known, (await createFolder(owner, known, "Known")).id, 20_000, "long name ".repeat(15));
    // As after an import into a new storage: the statistics are there, and the storage is not in them.
    await sql`ALTER TABLE files.entries SET (autovacuum_enabled = false)`;
    await sql`ALTER TABLE files.versions SET (autovacuum_enabled = false)`;
    await sql`ANALYZE files.entries, files.versions, files.storages`;
    const [from, to, copies] = [(await createStorageOf(owner)).id, (await createStorageOf(owner)).id, (await createStorageOf(owner)).id];
    const folder = await createFolder(owner, from, "Large");
    const files = 3000;
    await fillWith(from, folder.id, files);
    await withSingleConnectionSql(async () => {
      const read = async () => {
        await sql`SELECT pg_stat_force_next_flush()`;
        const [row] = await sql<{ rows: number }[]>`
          SELECT SUM(seq_tup_read + idx_tup_fetch)::float8 + (
            SELECT SUM(idx_tup_read) FROM pg_stat_user_indexes WHERE schemaname = 'files' AND relname IN ('entries', 'versions')
          )::float8 AS rows FROM pg_stat_user_tables WHERE schemaname = 'files' AND relname IN ('entries', 'versions')`;
        return row!.rows;
      };
      const actions: Record<string, () => Promise<unknown>> = {
        copy: () => copyEntry(owner, folder.id, { folderId: copies }),
        "move to another storage": () => changeEntry(owner, folder.id, { folderId: to }),
        "move back": () => changeEntry(owner, folder.id, { folderId: from }),
        "remove for good": async () => {
          await sql`DELETE FROM files.storages WHERE id = ${from}::uuid`;
          const removed = await maintainStorages({ now: new Date(), signal: new AbortController().signal, heartbeat: async () => {} });
          expect(removed).toMatchObject({ entries: files + 2, failed: 0 });
        },
      };
      let last = await read();
      for (const [action, run] of Object.entries(actions)) {
        await run();
        const now = await read();
        // Looking through the storage for each file would read millions.
        const perFile = (now - last) / files;
        expect(perFile, action).toBeGreaterThan(1);
        expect(perFile, action).toBeLessThan(60);
        last = now;
      }
    });
  });
});
