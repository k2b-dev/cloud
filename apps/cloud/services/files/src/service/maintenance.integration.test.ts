import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { accessOf, activityOf, createPerson, createStorageOf, deletePerson, leftovers, send } from "../api/storages.test-fixture";
import { maintainStorages } from "./maintenance";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_maintenance");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(30_000);
const suite = suiteFor("database", "nats", "valkey");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const start = new Date("2026-03-01T03:20:00.000Z");
const run = (now: Date, options: { signal?: AbortSignal; heartbeat?: () => Promise<unknown> } = {}) =>
  maintainStorages({ now, signal: options.signal ?? new AbortController().signal, heartbeat: options.heartbeat ?? (async () => {}) });
const at = (offset: number) => new Date(start.getTime() + offset);
const storageOf = async (id: string) =>
  (
    await sql<
      { deleted_at: Date | null; owner_name: string | null }[]
    >`SELECT deleted_at, owner_name FROM files.storages WHERE id = ${id}::uuid`
  )[0];
const deletedAtStart = async (owner: Awaited<ReturnType<typeof createPerson>>) => {
  const { id } = await createStorageOf(owner, [{ principal: (await createPerson()).principal, permission: "read" }]);
  await send(owner, "DELETE", `/storages/${id}`);
  await sql`UPDATE files.storages SET deleted_at = ${start} WHERE id = ${id}::uuid`;
  return id;
};

suite("The daily work", () => {
  test("removes a deleted storage after 30 days, not an hour before, with its access list", async () => {
    const owner = await createPerson();
    const id = await deletedAtStart(owner);
    const entries = (await accessOf(id)).map((entry) => entry.id);
    expect(entries).toHaveLength(2);
    expect(await run(at(30 * DAY - HOUR))).toEqual({ abandoned: 0, removed: 0, entries: 0, failed: 0 });
    expect(await storageOf(id)).toMatchObject({ deleted_at: start });
    expect(await run(at(30 * DAY))).toEqual({ abandoned: 0, removed: 1, entries: 1, failed: 0 });
    expect(await storageOf(id)).toBeUndefined();
    for (const entry of entries) expect(await sql`SELECT 1 FROM auth.access WHERE id = ${entry}::uuid`).toHaveLength(0);
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(404);
    // What happened outlives the storage.
    expect((await activityOf(id)).at(-1)).toMatchObject({
      action: "storage.removed",
      actor_type: null,
      before: { name: "Shared work", deletedAt: start.toISOString() },
    });
  });

  test("a storage that was brought back on the last day stays", async () => {
    const owner = await createPerson();
    const id = await deletedAtStart(owner);
    // The server asks the clock of the database whether the time is over.
    await sql`UPDATE files.storages SET deleted_at = now() - interval '29 days 23 hours' WHERE id = ${id}::uuid`;
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(200);
    expect(await run(new Date(Date.now() + 60 * DAY))).toMatchObject({ removed: 0 });
    expect((await send(owner, "GET", `/storages/${id}`)).status).toBe(200);
  });

  test("stops in the middle, and the next run finishes", async () => {
    const owner = await createPerson();
    const ids = [await deletedAtStart(owner), await deletedAtStart(owner), await deletedAtStart(owner)];
    const stop = new AbortController();
    let beats = 0;
    // The first beat belongs to the search for deleted accounts, the second to the first storage.
    const partial = await run(at(31 * DAY), {
      signal: stop.signal,
      heartbeat: async () => {
        if (++beats === 2) stop.abort();
      },
    });
    expect(partial).toEqual({ abandoned: 0, removed: 1, entries: 0, failed: 0 });
    expect(await leftovers()).toBe(0);
    // With the top folder of the first storage, which the stopped run left.
    expect(await run(at(31 * DAY))).toEqual({ abandoned: 0, removed: 2, entries: 3, failed: 0 });
    for (const id of ids) {
      expect(await storageOf(id)).toBeUndefined();
      expect((await activityOf(id)).filter((row) => row.action === "storage.removed")).toHaveLength(1);
    }
  });

  test("a storage that fails is reported and does not hold up the others", async () => {
    const owner = await createPerson();
    const [stuck, free] = [await deletedAtStart(owner), await deletedAtStart(owner)];
    await sql.unsafe(`
      CREATE FUNCTION files.refuse_removal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stuck'; END $$;
      CREATE TRIGGER refuse_removal BEFORE DELETE ON files.storages FOR EACH ROW WHEN (OLD.id = '${stuck}') EXECUTE FUNCTION files.refuse_removal();`);
    try {
      expect(await run(at(31 * DAY))).toEqual({ abandoned: 0, removed: 1, entries: 1, failed: 1 });
      expect(await storageOf(free)).toBeUndefined();
      expect(await accessOf(stuck)).toHaveLength(2);
    } finally {
      await sql.unsafe("DROP FUNCTION files.refuse_removal() CASCADE");
    }
    expect(await run(at(31 * DAY))).toMatchObject({ removed: 1, failed: 0 });
  });

  test("keeps My files of a deleted account for 30 days from when it notices, with the last known name", async () => {
    const [person, stays] = [await createPerson("Mara Lind"), await createPerson()];
    const { id } = (await send(person, "GET", "/storages/personal")).body;
    const other = (await send(stays, "GET", "/storages/personal")).body.id;
    await sql`UPDATE auth.users SET display_name = 'Mara Berg' WHERE id = ${person.id}::uuid`;
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 year' WHERE id = ${stays.id}::uuid`;
    expect(await run(start)).toMatchObject({ abandoned: 0 });
    await deletePerson(person);
    expect(await run(start)).toMatchObject({ abandoned: 1, removed: 0 });
    expect(await storageOf(id)).toEqual({ deleted_at: start, owner_name: "Mara Berg" });
    expect(await run(at(29 * DAY))).toMatchObject({ abandoned: 0, removed: 0 });
    expect(await run(at(30 * DAY))).toMatchObject({ abandoned: 0, removed: 1 });
    // The name of the person goes with the storage; that something was removed stays.
    expect(await storageOf(id)).toBeUndefined();
    const activity = await activityOf(id);
    expect(activity.map((row) => row.action)).toEqual(["storage.deleted", "storage.removed"]);
    expect(JSON.stringify(activity)).not.toContain("Mara");
    // An expired account still exists.
    expect((await storageOf(other))?.deleted_at).toBeNull();
  });

  test("removes 100,000 files in steps that may stop at any moment, and queues every content", async () => {
    const owner = await createPerson();
    const id = await deletedAtStart(owner);
    const files = 100_000;
    // Ten folders inside each other with 10,000 files each, so that steps meet both files and folders.
    await sql`
      WITH RECURSIVE folder AS (
        SELECT gen_random_uuid() AS id, ${id}::uuid AS parent_id, 1 AS position
        UNION ALL SELECT gen_random_uuid(), folder.id, position + 1 FROM folder WHERE position < 10
      ),
      folders AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name) SELECT id, ${id}::uuid, parent_id, 'folder' FROM folder
      ),
      file AS (
        SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, folder.id AS parent_id, number
        FROM folder CROSS JOIN generate_series(1, ${files / 10}::int) number
      ),
      entries AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
        SELECT id, ${id}::uuid, parent_id, 'file ' || number, version_id FROM file
      )
      INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
      SELECT id, version_id, gen_random_uuid(), 3, sha256('') FROM file`;
    const contents = new Set((await sql<{ content_id: string }[]>`SELECT content_id FROM files.versions`).map((row) => row.content_id));
    expect(contents.size).toBe(files);
    const left = async () =>
      (await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM files.entries WHERE storage_id = ${id}::uuid`)[0]!.count;

    const stop = new AbortController();
    let beats = 0;
    const partial = await run(at(31 * DAY), {
      signal: stop.signal,
      heartbeat: async () => {
        if (++beats === 5) stop.abort();
      },
    });
    expect(partial).toMatchObject({ removed: 1, failed: 0 });
    expect(partial.entries).toBeGreaterThan(0);
    expect(await left()).toBe(files + 11 - partial.entries);
    // The storage is gone at once, and what is left of it is found by nobody.
    expect((await send(owner, "GET", `/entries/${id}`)).status).toBe(404);

    const rest = await run(at(31 * DAY));
    expect(rest).toEqual({ abandoned: 0, removed: 0, entries: files + 11 - partial.entries, failed: 0 });
    expect(await left()).toBe(0);
    const queued = await sql<{ content_id: string }[]>`SELECT content_id FROM files.content_deletions WHERE due_at IS NULL`;
    expect(queued).toHaveLength(files);
    expect(queued.every((row) => contents.has(row.content_id))).toBeTrue();
    // The database runs four triggers for each file, which takes its time on a busy machine.
  }, 120_000);
});
