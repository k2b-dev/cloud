import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { FilegateError } from "@k2b/filegate";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { assertPrivateDatabase } from "../../test/private-database";
import { migrateS3Store } from "../data/s3-store-migration";
import { S3RootClient } from "./s3-root";

const failure = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof FilegateError)) throw new Error(`Expected a FilegateError, got ${String(error)}`);
  return { status: error.status, code: error.code };
};
const blob = (text: string) => new Blob([text], { type: "text/plain" });
const text = async (root: S3RootClient, path: string) => (await root.contentRaw(path)).text();
const objectKeys = async (root: string) =>
  (
    await sql<{ object_key: string }[]>`
      SELECT DISTINCT r.object_key FROM filesv2.s3_revisions r JOIN filesv2.s3_entries e ON e.id = r.entry_id WHERE e.root = ${root}`
  )
    .map((row) => row.object_key)
    .sort();
const until = async (probe: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await probe()) return;
    await Bun.sleep(25);
  }
  throw new Error("The expected lock wait did not happen.");
};
/** The backends that wait for one of `pids`, except `pids` themselves. */
const waitingOn = async (...pids: number[]) =>
  (
    await sql<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE pg_blocking_pids(pid) && ${sql.array(pids, "int4")}::int[] AND NOT pid = ANY(${sql.array(pids, "int4")}::int[])`
  ).map((row) => row.pid);
const queued = async (key: string) => (await sql`SELECT 1 FROM filesv2.s3_object_deletions WHERE object_key = ${key}`).length > 0;
const keyOf = async (revision: string) =>
  (await sql<{ object_key: string }[]>`SELECT object_key FROM filesv2.s3_revisions WHERE id = ${revision}`)[0]!.object_key;

const suite = suiteFor("s3", "database", "valkey");
suite("Files S3 versions, copies and moves against Postgres and S3", () => {
  // Registered before the settings hooks, which need the table.
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
  });
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
  });
  let root: S3RootClient;
  beforeEach(() => {
    root = new S3RootClient(`s3-${crypto.randomUUID()}`);
  });
  /**
   * S3 refuses requests signed with a shifted clock, so tests date a kept version back instead: a fixed time in the past
   * also ends the cooldown it started.
   */
  const keptAt = (revision: string, iso: string) =>
    sql`UPDATE filesv2.s3_revisions SET retired_at = ${new Date(iso)} WHERE id = ${revision}`;
  afterAll(async () => {
    const keys = (await sql<{ object_key: string }[]>`SELECT object_key FROM filesv2.s3_revisions`).map((row) => row.object_key);
    await Promise.all(
      keys.map((key) =>
        storage
          .file(key)
          .delete()
          .catch(() => {}),
      ),
    );
  });

  test("versions follow the cooldown; comments, pins, restore, download, copy and delete work like Filegate", async () => {
    await root.mkdir("docs");
    const first = await root.put("docs/plan.txt", blob("one"));
    const second = await root.put("docs/plan.txt", blob("two"), { onConflict: "overwrite" });
    // Within a minute of the last kept version, the replaced content is dropped and its object queued.
    const secondKey = await keyOf(second.revision!);
    const third = await root.put("docs/plan.txt", blob("three"), { onConflict: "overwrite" });
    const versions = await root.versions("docs/plan.txt");
    expect(versions.map((version) => version.id)).toEqual([first.revision!]);
    expect(versions[0]).toMatchObject({ fileId: first.id, size: 3, pinned: false });
    expect(Date.now() - Date.parse(versions[0]!.created)).toBeLessThan(60_000);
    expect(await queued(secondKey)).toBe(true);
    expect(await (await root.info()).versioning).toEqual({
      enabled: true,
      keep: { last: 10, hourly: 0, daily: 30, weekly: 0, monthly: 12 },
    });

    const commented = await root.updateVersion("docs/plan.txt", first.revision!, { pinned: true, metadata: { comment: "Kickoff" } });
    expect(commented).toMatchObject({ id: first.revision, pinned: true, metadata: { comment: "Kickoff" } });
    expect(await root.updateVersion("docs/plan.txt", first.revision!, { pinned: true })).toMatchObject({
      metadata: { comment: "Kickoff" },
    });
    expect(
      await failure(root.updateVersion("docs/plan.txt", first.revision!, { pinned: true, metadata: { note: "x".repeat(8200) } })),
    ).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.updateVersion("docs/plan.txt", third.revision!, { pinned: true }))).toEqual({
      status: 404,
      code: "not_found",
    });

    // Restore skips the cooldown: the replaced content becomes a version, and the file keeps its identity.
    const restored = await root.restore("docs/plan.txt", first.revision!);
    expect(restored).toMatchObject({ id: first.id, path: "docs/plan.txt", size: 3 });
    expect(restored.revision).not.toBe(first.revision);
    // Like Filegate, the restored content keeps the version's metadata.
    expect((await sql<{ metadata: unknown }[]>`SELECT metadata FROM filesv2.s3_revisions WHERE id = ${restored.revision!}`)[0]).toEqual({
      metadata: { comment: "Kickoff" },
    });
    expect(await text(root, "docs/plan.txt")).toBe("one");
    expect((await root.versions("docs/plan.txt")).map((version) => version.id)).toEqual([third.revision!, first.revision!]);

    const lease = await root.directVersionDownload("docs/plan.txt", third.revision!, { fileName: "Plan.txt" });
    const download = await fetch(lease.url);
    expect(await download.text()).toBe("three");
    expect(download.headers.get("content-disposition")).toContain("Plan.txt");

    // A version copy is a new file whose revision names the version's object.
    const copy = await root.copyVersion("docs/plan.txt", third.revision!, root.name, "docs/plan (three).txt");
    expect(copy.id).not.toBe(first.id);
    expect(await text(root, "docs/plan (three).txt")).toBe("three");
    expect(await root.versions("docs/plan (three).txt")).toEqual([]);
    expect(await keyOf(copy.revision!)).toBe(await keyOf(third.revision!));
    expect(await failure(root.copyVersion("docs/plan.txt", third.revision!, root.name, "docs/plan.txt"))).toEqual({
      status: 400,
      code: "invalid_argument",
    });
    expect(await failure(root.copyVersion("docs/plan.txt", third.revision!, "elsewhere", "docs/x.txt"))).toEqual({
      status: 400,
      code: "invalid_argument",
    });
    expect(await failure(root.copyVersion("docs/plan.txt", third.revision!, root.name, "docs/plan (three).txt"))).toEqual({
      status: 409,
      code: "path_conflict",
    });

    // Deleting a version queues its object, which the sweep keeps while the copy still names it.
    const thirdKey = await keyOf(third.revision!);
    await root.deleteVersion("docs/plan.txt", third.revision!);
    expect((await root.versions("docs/plan.txt")).map((version) => version.id)).toEqual([first.revision!]);
    expect(await queued(thirdKey)).toBe(true);
    expect(await objectKeys(root.name)).toContain(thirdKey);
    expect(await failure(root.deleteVersion("docs/plan.txt", third.revision!))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(root.restore("docs/plan.txt", crypto.randomUUID()))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(root.restore("docs/missing.txt", first.revision!))).toEqual({ status: 404, code: "not_found" });
  });

  test("the keep policy prunes unpinned versions after each kept one; pins survive", async () => {
    let current = (await root.put("log.txt", blob("v0"))).revision!;
    const revisions: string[] = [];
    for (let index = 1; index <= 13; index++) {
      const node = await root.put("log.txt", blob(`v${index}`), { onConflict: "overwrite" });
      // Two minutes apart on a fixed day, so the day and month tiers do not depend on when the test runs.
      await keptAt(current, new Date(Date.UTC(2026, 11, 1, 9, index * 2)).toISOString());
      current = node.revision!;
      revisions.push(node.revision!);
      if (index === 1) {
        const [oldest] = await root.versions("log.txt");
        await root.updateVersion("log.txt", oldest!.id, { pinned: true });
      }
    }
    const versions = await root.versions("log.txt");
    // Ten newest, plus the pinned first one; the daily and monthly tiers pick versions the last ten already hold.
    expect(versions).toHaveLength(11);
    expect(versions.at(-1)).toMatchObject({ pinned: true, size: 2 });
    expect(versions.slice(0, 10).map((version) => version.id)).toEqual(revisions.slice(1, 12).reverse().slice(0, 10));
  });

  test("moves keep identities and versions; copies share objects; conflicts follow Filegate", async () => {
    await root.mkdir("a");
    await root.mkdir("a/b");
    await root.mkdir("a/b/📁");
    const file = await root.put("a/b/📁/deep.txt", blob("deep"));
    await root.put("a/b/📁/deep.txt", blob("deeper"), { onConflict: "overwrite" });
    await root.mkdir("a_b");
    await root.put("a_b/neighbour.txt", blob("stay"));
    await root.mkdir("z");

    expect(await failure(root.transfer("a", root.name, "a/b/inside", { move: true }))).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.transfer("a", root.name, "z", { move: true }))).toEqual({ status: 409, code: "path_conflict" });
    expect(await failure(root.transfer("a", root.name, "a", { move: true }))).toEqual({ status: 409, code: "path_conflict" });
    expect(
      await failure(root.transfer("a/b/📁/deep.txt", root.name, "z/x.txt", { move: true, precondition: { ifNoneMatch: true } })),
    ).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.transfer("a", "elsewhere", "z/a", { move: true }))).toEqual({ status: 400, code: "invalid_argument" });

    const moved = await root.transfer("a/b", root.name, "z/b", { move: true });
    expect(moved).toMatchObject({ state: "completed", node: { path: "z/b", directory: true } });
    expect(await root.stat("z/b/📁/deep.txt")).toMatchObject({ id: file.id, size: 6 });
    expect(await root.versions("z/b/📁/deep.txt")).toHaveLength(1);
    expect((await root.list("z/b/📁")).items.map((item) => item.path)).toEqual(["z/b/📁/deep.txt"]);
    expect(await failure(root.stat("a/b"))).toEqual({ status: 404, code: "not_found" });
    expect(await root.stat("a_b/neighbour.txt")).toMatchObject({ size: 4 });
    expect((await root.transfer("z/b", root.name, "z/b", { move: true, onConflict: "rename" })).node).toMatchObject({ path: "z/b (1)" });

    // A file moved over a file replaces it with its history.
    await root.put("z/old.txt", blob("old"));
    const replacedKey = await keyOf((await root.stat("z/old.txt")).revision!);
    const over = await root.transfer("a_b/neighbour.txt", root.name, "z/old.txt", { move: true, onConflict: "overwrite" });
    expect(over.node).toMatchObject({ path: "z/old.txt", size: 4 });
    expect(await text(root, "z/old.txt")).toBe("stay");
    expect(await queued(replacedKey)).toBe(true);
    expect(await failure(root.transfer("z/old.txt", root.name, "z/b (1)", { move: true, onConflict: "overwrite" }))).toEqual({
      status: 409,
      code: "path_conflict",
    });

    // Copies add entries and revisions that name the same objects; no object is written.
    const keys = await objectKeys(root.name);
    const tree = await root.transfer("z/b (1)", root.name, "copy", {});
    expect(tree.node).toMatchObject({ path: "copy", directory: true });
    const copied = await root.stat("copy/📁/deep.txt");
    expect(copied.id).not.toBe(file.id);
    expect(await text(root, "copy/📁/deep.txt")).toBe("deeper");
    expect(await root.versions("copy/📁/deep.txt")).toEqual([]);
    expect(await objectKeys(root.name)).toEqual(keys);
    expect((await root.transfer("copy", root.name, "copy", { onConflict: "rename" })).node).toMatchObject({ path: "copy (1)" });
    expect(await failure(root.transfer("copy", root.name, "copy/inner", {}))).toEqual({ status: 400, code: "invalid_argument" });

    // A file copied over a file keeps the target's identity and keeps its content as a version.
    const target = await root.put("z/target.txt", blob("target"));
    const overwritten = await root.transfer("z/old.txt", root.name, "z/target.txt", { onConflict: "overwrite" });
    expect(overwritten.node).toMatchObject({ id: target.id, size: 4 });
    expect((await root.versions("z/target.txt")).map((version) => version.id)).toEqual([target.revision!]);
  });

  test("a folder move or copy costs the same statements for three or thirty entries", async () => {
    const statements: number[][] = [];
    for (const size of [3, 30]) {
      const folder = `bulk-${size}`;
      await root.mkdir(folder);
      for (let index = 0; index < size; index++) await root.put(`${folder}/${index}.txt`, blob(String(index)));
      const meter = await meterSql();
      try {
        statements.push([
          (await meter.during(() => root.transfer(folder, root.name, `${folder}-moved`, { move: true }))).length,
          (await meter.during(() => root.transfer(`${folder}-moved`, root.name, `${folder}-copy`, {}))).length,
        ]);
      } finally {
        await meter.close();
      }
    }
    expect(statements[1]).toEqual(statements[0]!);
    // Move: begin, source, target, one rename, result, commit, and the time budget at the start and before the target and
    // the rename. Copy: the source check, then begin, and the time budget before each of source, subtree lock with its
    // count, target, the one insert and the result, then commit. Paths below the top level add the lock of the folders
    // above source and target, for a copy with its budget.
    expect(statements[0]).toEqual([9, 13]);
  });

  test("a folder's removal queues its objects in the statement that deletes it, for three or thirty files", async () => {
    const statements: number[] = [];
    for (const size of [3, 30]) {
      const folder = `gone-${size}`;
      await root.mkdir(folder);
      for (let index = 0; index < size; index++) await root.put(`${folder}/${index}.txt`, blob(String(index)));
      // Two files name one object, which needs one row.
      await root.transfer(`${folder}/0.txt`, root.name, `${folder}/copy.txt`);
      const keys = (
        await sql<{ object_key: string }[]>`
          SELECT DISTINCT r.object_key FROM filesv2.s3_revisions r JOIN filesv2.s3_entries e ON e.id = r.entry_id
          WHERE e.root = ${root.name} AND e.parent = ${folder}`
      ).map((row) => row.object_key);
      expect(keys).toHaveLength(size);
      const meter = await meterSql();
      try {
        statements.push((await meter.during(() => root.remove(folder, true))).length);
      } finally {
        await meter.close();
      }
      const queued = await sql<{ object_key: string }[]>`
        SELECT object_key FROM filesv2.s3_object_deletions WHERE object_key = ANY(${sql.array(keys, "text")}::text[]) AND due_at > now()`;
      expect(queued.map((row) => row.object_key).sort()).toEqual([...keys].sort());
    }
    // The deletion delay comes from the settings cache. Begin, budget, the folder's lock, budget, the one removal, commit.
    expect(statements).toEqual([6, 6]);
  });

  test("an overwrite costs the same statements for three or thirty versions, kept or within the cooldown", async () => {
    const statements: Record<string, number[]> = {};
    for (const size of [3, 30]) {
      const path = `versions-${size}.txt`;
      const file = await root.put(path, blob("current"));
      // Versions from one fixed past day, a minute apart: the keep policy then drops all but ten of thirty.
      for (let index = 0; index < size; index++)
        await sql`INSERT INTO filesv2.s3_revisions (id, entry_id, object_key, size, sha256, media_type, created_at, retired_at)
          VALUES (${crypto.randomUUID()}, ${file.id}, ${`s3-test/${crypto.randomUUID()}`}, 1, null, null,
            ${new Date(Date.UTC(2025, 0, 1, 9, index))}, ${new Date(Date.UTC(2025, 0, 1, 9, index))})`;
      const meter = await meterSql();
      try {
        statements[size] = [
          (await meter.during(() => root.put(path, blob("kept"), { onConflict: "overwrite" }))).length,
          (await meter.during(() => root.put(path, blob("cooled"), { onConflict: "overwrite" }))).length,
        ];
      } finally {
        await meter.close();
      }
      expect(await root.versions(path)).toHaveLength(size === 3 ? 4 : 10);
    }
    // Both: the storage settings, the deletion queued before the bytes, begin, target, object lock, update, new revision,
    // the cooldown check. Kept: retire, read versions, commit; a prune adds one delete and one queue insert, whether it
    // drops one version or twenty-one. Cooldown: drop, queue, commit.
    expect(statements).toEqual({ 3: [11, 11], 30: [13, 11] });
  });

  test("conflicts and errors answer like Filegate, also for concurrent writers", async () => {
    await root.mkdir("dir");
    await root.put("dir/a.txt", blob("a"));
    await root.mkdir("other");
    expect(await failure(root.transfer("dir/a.txt", root.name, "dir/a.txt", { onConflict: "overwrite" }))).toEqual({
      status: 400,
      code: "invalid_argument",
    });
    expect(await failure(root.transfer("dir/a.txt", root.name, "dir/a.txt", {}))).toEqual({ status: 409, code: "path_conflict" });
    expect(await failure(root.transfer("dir", root.name, "other", { precondition: { ifNoneMatch: true } }))).toEqual({
      status: 412,
      code: "precondition_failed",
    });
    expect(await failure(root.transfer("dir", root.name, "fresh", { precondition: { ifMatch: "x" }, onConflict: "overwrite" }))).toEqual({
      status: 412,
      code: "precondition_failed",
    });
    // Only a folder can hold its own target; a file below a file is an occupied path.
    expect(await failure(root.transfer("dir/a.txt", root.name, "dir/a.txt/b.txt", { move: true }))).toEqual({
      status: 409,
      code: "path_conflict",
    });
    expect(await failure(root.transfer("dir/a.txt", root.name, "dir/a.txt/b.txt", {}))).toEqual({ status: 409, code: "path_conflict" });

    // Writers racing for one new name: one wins, the others get the conflict a sequential writer gets.
    const raced = await Promise.allSettled([1, 2, 3, 4].map((index) => root.put("dir/new.txt", blob(String(index)))));
    expect(raced.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of raced)
      if (result.status === "rejected")
        expect({ status: result.reason.status, code: result.reason.code }).toEqual({ status: 409, code: "path_conflict" });
  });

  test("a folder copy inside a folder that is being deleted waits for the delete instead of deadlocking with it", async () => {
    await root.mkdir("A");
    await root.put("A/a.txt", blob("a"));
    await root.mkdir("A/b");
    await root.put("A/b/f.txt", blob("f"));
    let remove: Promise<unknown> | undefined;
    let copy: Promise<unknown> | undefined;
    // A second connection keeps the entry table from writes: the delete holds the folder and waits at its delete.
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`LOCK TABLE filesv2.s3_entries IN SHARE MODE`;
      remove = root.remove("A", true);
      let remover = 0;
      await until(async () => {
        remover = (await waitingOn(holder!.pid))[0] ?? 0;
        return remover !== 0;
      });
      // The copy waits for the folder the delete holds. Locking its source before that folder would deadlock the two.
      copy = root.transfer("A/b", root.name, "A/c");
      await until(async () => (await waitingOn(remover)).length > 0);
    });
    const [removed, copied] = await Promise.allSettled([remove, copy]);
    expect(removed.status).toBe("fulfilled");
    expect(copied.status === "rejected" && { status: copied.reason.status, code: copied.reason.code }).toEqual({
      status: 404,
      code: "not_found",
    });
    expect((await root.list("")).items).toEqual([]);
  });

  test("a transfer onto its source or a folder above it does not lock that folder for writing", async () => {
    await root.mkdir("same");
    await root.mkdir("same/sub");
    await root.put("same/sub/f.txt", blob("f"));
    const quick = async (transfer: Promise<{ node?: { path: string } }>) => {
      const result = await Promise.race([transfer, Bun.sleep(5000).then(() => "waited")]);
      return typeof result === "string" ? result : result.node?.path;
    };
    // A reader holds the folder shared, as a writer below it or a second copy does; a transfer that wanted it for
    // writing would wait here.
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${root.name} AND path = 'same' FOR SHARE`;
      expect(await quick(root.transfer("same", root.name, "same", { onConflict: "rename" }))).toBe("same (1)");
      expect(await quick(root.transfer("same/sub", root.name, "same", { onConflict: "rename" }))).toBe("same (2)");
      expect(await failure(root.transfer("same/sub", root.name, "same", { move: true }))).toEqual({ status: 409, code: "path_conflict" });
      expect(await quick(root.transfer("same/sub", root.name, "same", { onConflict: "rename", move: true }))).toBe("same (3)");
    });
    expect((await root.list("")).items.map((item) => item.path)).toEqual(["same", "same (1)", "same (2)", "same (3)"]);
  });

  test("two moves into each other's folder: Postgres rolls one back, and it answers 409 conflict", async () => {
    await root.mkdir("a");
    await root.mkdir("b");
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;
    // A reader holds `a` shared. The first move then holds `b` (above its target) and waits for `a`; the second holds
    // `a` (above its target) and waits for `b`. When the reader ends, the two wait for each other.
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${root.name} AND path = 'a' FOR SHARE`;
      first = root.transfer("a", root.name, "b/x", { move: true });
      let mover = 0;
      await until(async () => {
        mover = (await waitingOn(holder!.pid))[0] ?? 0;
        return mover !== 0;
      });
      second = root.transfer("b", root.name, "a/y", { move: true });
      await until(async () => (await waitingOn(mover)).length > 0);
    });
    const results = await Promise.allSettled([first, second]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const [lost] = results.filter((result) => result.status === "rejected");
    expect({ status: lost?.reason.status, code: lost?.reason.code }).toEqual({ status: 409, code: "conflict" });
  });

  test("a folder copy, move or removal past its time budget answers 413, also while it waits; another cancelled statement 503", async () => {
    await root.mkdir("t");
    await root.put("t/f.txt", blob("f"));
    const hurried = new S3RootClient(root.name, storage, { treeMs: 300 });
    // A writer holds a file below the folder: each operation waits for it past the budget and rolls back.
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${root.name} AND path = 't/f.txt' FOR UPDATE`;
      expect(await failure(hurried.transfer("t", root.name, "t2"))).toEqual({ status: 413, code: "limit_exceeded" });
      expect(await failure(hurried.transfer("t", root.name, "t2", { move: true }))).toEqual({ status: 413, code: "limit_exceeded" });
      expect(await failure(hurried.remove("t", true))).toEqual({ status: 413, code: "limit_exceeded" });
    });
    expect((await root.list("")).items.map((item) => item.path)).toEqual(["t"]);
    expect((await root.list("t")).items.map((item) => item.path)).toEqual(["t/f.txt"]);

    // A statement cancelled from outside before the budget ends is a busy storage, not a size limit.
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT 1 FROM filesv2.s3_entries WHERE root = ${root.name} AND path = 't' FOR SHARE`;
      const move = failure(root.transfer("t", root.name, "u", { move: true }));
      let mover = 0;
      await until(async () => {
        mover = (await waitingOn(holder!.pid))[0] ?? 0;
        return mover !== 0;
      });
      await tx`SELECT pg_cancel_backend(${mover}::int)`;
      expect(await move).toEqual({ status: 503, code: "busy" });
    });
    expect((await root.list("")).items.map((item) => item.path)).toEqual(["t"]);
  });
});
