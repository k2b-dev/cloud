import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { sql, storage } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { FilegateError } from "@k2b/filegate";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { assertPrivateDatabase } from "../../test/private-database";
import { migrateS3Store } from "../data/s3-store-migration";
import { sweepObjectDeletions } from "./s3-objects";
import { S3RootClient } from "./s3-root";

const failure = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof FilegateError)) throw new Error(`Expected a FilegateError, got ${String(error)}`);
  return { status: error.status, code: error.code };
};
const blob = (text: string, type = "text/plain") => new Blob([text], { type });
const objectKeys = async (root: string) =>
  (
    await sql<{ object_key: string }[]>`
      SELECT r.object_key FROM filesv2.s3_revisions r JOIN filesv2.s3_entries e ON e.id = r.entry_id WHERE e.root = ${root}`
  ).map((row) => row.object_key);

const suite = suiteFor("s3", "database", "valkey");
suite("Files S3 root against Postgres and S3", () => {
  // Registered before the settings hooks, which need the table.
  beforeAll(async () => {
    await assertPrivateDatabase();
    bindProcessApplicationId("filesv2");
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid)`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS filesv2`.simple();
    await migrateS3Store();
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
  const written: string[] = [];
  let root: S3RootClient;
  beforeEach(() => {
    root = new S3RootClient(`s3-${crypto.randomUUID()}`);
  });
  afterAll(async () => {
    written.push(...(await sql<{ object_key: string }[]>`SELECT object_key FROM filesv2.s3_revisions`).map((row) => row.object_key));
    await Promise.all(
      written.map((key) =>
        storage
          .file(key)
          .delete()
          .catch(() => {}),
      ),
    );
  });

  test("directories need their parent, names stay unique, and ids resolve", async () => {
    expect(await failure(root.mkdir("a/b"))).toEqual({ status: 404, code: "not_found" });
    const a = await root.mkdir("a");
    expect(a).toMatchObject({ root: root.name, path: "a", directory: true, size: 0, mode: "0700" });
    expect(await failure(root.mkdir("a"))).toEqual({ status: 409, code: "path_conflict" });
    await root.mkdir("a/b");
    expect(await root.resolve(a.id!)).toEqual(a);
    expect(await root.stat("")).toMatchObject({ path: "", directory: true });
    expect(await failure(root.stat("missing"))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(root.resolve(crypto.randomUUID()))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(new S3RootClient("other-root").resolve(a.id!))).toEqual({ status: 404, code: "not_found" });
    for (const path of ["../x", "a//b", "a/./b", "/a", "a/", "a/\u0000"])
      expect(await failure(root.mkdir(path))).toEqual({ status: 400, code: "invalid_argument" });
    await root.put("file.txt", blob("x"));
    expect(await failure(root.mkdir("file.txt/child"))).toEqual({ status: 409, code: "path_conflict" });
  });

  test("files stream to new objects; overwrites keep earlier revisions as versions", async () => {
    await root.mkdir("docs");
    const first = await root.put("docs/report.txt", blob("first version"));
    expect(first).toMatchObject({ path: "docs/report.txt", directory: false, size: 13 });
    const raw = await root.contentRaw("docs/report.txt");
    expect(raw.headers.get("etag")).toBe(`"${first.revision}"`);
    expect(raw.headers.get("content-type")).toStartWith("text/plain");
    expect(await raw.text()).toBe("first version");

    expect(await failure(root.put("docs/report.txt", blob("again")))).toEqual({ status: 409, code: "path_conflict" });
    expect(await failure(root.put("docs/report.txt", blob("stale"), { precondition: { ifMatch: crypto.randomUUID() } }))).toEqual({
      status: 412,
      code: "precondition_failed",
    });
    expect(await failure(root.put("docs/report.txt", blob("exists"), { precondition: { ifNoneMatch: true } }))).toEqual({
      status: 412,
      code: "precondition_failed",
    });
    // Rejected writes leave no revision; their objects wait for deletion.
    expect(await objectKeys(root.name)).toHaveLength(1);
    expect(
      Number(
        (await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM filesv2.s3_object_deletions WHERE due_at > now()`)[0]?.count,
      ),
    ).toBeGreaterThanOrEqual(3);

    const second = await root.put("docs/report.txt", blob("second version"), { precondition: { ifMatch: first.revision! } });
    expect(second.id).toBe(first.id);
    expect(second.revision).not.toBe(first.revision);
    expect(await (await root.contentRaw("docs/report.txt")).text()).toBe("second version");
    const versions = await root.versions("docs/report.txt");
    expect(versions).toEqual([expect.objectContaining({ id: first.revision, fileId: first.id, size: 13, pinned: false })]);

    const renamed = await root.put("docs/report.txt", blob("third"), { onConflict: "rename" });
    expect(renamed.path).toBe("docs/report (1).txt");
    expect((await root.put("docs/report.txt", blob("fourth"), { onConflict: "rename" })).path).toBe("docs/report (2).txt");
    const overwritten = await root.put("docs/report.txt", blob("fifth"), { onConflict: "overwrite" });
    expect(overwritten.id).toBe(first.id);
    // Within Filegate's one-minute cooldown an overwrite keeps no further version; after it, it does.
    expect(await root.versions("docs/report.txt")).toHaveLength(1);
    // S3 refuses a shifted clock, so the kept version is dated back past the cooldown instead.
    await sql`UPDATE filesv2.s3_revisions SET retired_at = retired_at - interval '2 minutes' WHERE entry_id = ${first.id}`;
    await root.put("docs/report.txt", blob("sixth"), { onConflict: "overwrite" });
    expect(await root.versions("docs/report.txt")).toHaveLength(2);
    // The operator setting (32 MiB here) is the ceiling below Files' own limit; nothing is published.
    expect(await failure(root.put("docs/huge.bin", new Blob([new Uint8Array(32 * 1024 ** 2 + 1)])))).toEqual({
      status: 413,
      code: "limit_exceeded",
    });
    expect(await failure(root.stat("docs/huge.bin"))).toEqual({ status: 404, code: "not_found" });
    expect(await failure(root.contentRaw("docs"))).toEqual({ status: 400, code: "not_file" });
    expect(await failure(root.put("docs", blob("x"), { onConflict: "overwrite" }))).toEqual({ status: 409, code: "path_conflict" });
  });

  test("a signed download answers with the file's name and type", async () => {
    await root.put("Bericht März.pdf", blob("%PDF-1.7 example", "application/pdf"));
    const lease = await root.directDownload("Bericht März.pdf", { expiresIn: 60 });
    expect(lease.method).toBe("GET");
    const response = await fetch(lease.url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      `attachment; filename="Bericht M_rz.pdf"; filename*=UTF-8''Bericht%20M%C3%A4rz.pdf`,
    );
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(await response.text()).toBe("%PDF-1.7 example");
    expect(await failure(root.directDownload("Bericht März.pdf", { expiresIn: 901 }))).toEqual({ status: 400, code: "invalid_argument" });
  });

  test("listings page by path, size and modification time with stable cursors", async () => {
    await root.mkdir("list");
    const names = ["b.txt", "a.txt", "e.txt", "c", "d.txt", "f.txt", "ä.txt"];
    for (const [index, name] of names.entries()) {
      if (name === "c") await root.mkdir(`list/${name}`);
      else await root.put(`list/${name}`, blob("x".repeat(index % 3)));
    }
    const all = async (options: Parameters<S3RootClient["list"]>[1]) => {
      const paths: string[] = [];
      let after: string | undefined;
      do {
        const page = await root.list("list", { ...options, limit: 2, after });
        expect(page.items.length).toBeLessThanOrEqual(2);
        paths.push(...page.items.map((item) => item.path.slice("list/".length)));
        after = page.next;
      } while (after);
      return paths;
    };
    // Byte order, as S3 lists: "ä" (0xC3) sorts after ASCII.
    expect(await all({})).toEqual(["a.txt", "b.txt", "c", "d.txt", "e.txt", "f.txt", "ä.txt"]);
    expect(await all({ sort: "name", order: "desc" })).toEqual(["ä.txt", "f.txt", "e.txt", "d.txt", "c", "b.txt", "a.txt"]);
    expect(await all({ type: "directories" })).toEqual(["c"]);
    expect(await all({ type: "files" })).toHaveLength(6);
    const bySize = (await root.list("list", { sort: "size", limit: 100 })).items.map((item) => [item.size, item.path]);
    expect(await all({ sort: "size" })).toEqual(bySize.map(([, path]) => String(path).slice("list/".length)));
    expect(bySize.map(([size]) => size)).toEqual([...bySize.map(([size]) => size)].sort((a, b) => Number(a) - Number(b)));
    const byModified = await all({ sort: "modified", order: "desc" });
    expect(new Set(byModified)).toEqual(new Set(names));
    expect(await failure(root.list("list", { after: "not-a-cursor" }))).toEqual({ status: 409, code: "cursor_invalid" });
    const forged = (key: unknown) => Buffer.from(JSON.stringify({ key, path: "list/a.txt" })).toString("base64url");
    expect(await failure(root.list("list", { sort: "modified", after: forged("yesterday") }))).toEqual({
      status: 409,
      code: "cursor_invalid",
    });
    expect(await failure(root.list("list", { sort: "size", after: forged(-1) }))).toEqual({ status: 409, code: "cursor_invalid" });
    expect(await failure(root.list("list", { limit: 1001 }))).toEqual({ status: 400, code: "invalid_argument" });
    expect(await failure(root.list("list/a.txt"))).toEqual({ status: 400, code: "not_directory" });
    expect(await failure(root.list("missing"))).toEqual({ status: 404, code: "not_found" });
  });

  test("reads and writes cost a fixed number of statements", async () => {
    await root.mkdir("hot");
    await root.put("hot/one.txt", blob("1"));
    const meter = await meterSql();
    try {
      expect(await meter.during(() => root.stat("hot/one.txt"))).toHaveLength(1);
      // The parent check and the page itself.
      expect(await meter.during(() => root.list("hot", { limit: 10 }))).toHaveLength(2);
      expect(await meter.during(() => root.list("", { limit: 10 }))).toHaveLength(1);
      expect(await meter.during(() => root.info())).toEqual([]);
      const counts = [
        (await meter.during(() => root.contentRaw("hot/one.txt").then((response) => response.text()))).length,
        (await meter.during(() => root.directDownload("hot/one.txt"))).length,
        (await meter.during(() => root.put("hot/two.txt", blob("2")))).length,
      ];
      // Reads: the file with its revision, and the storage settings. Write: the settings, the deletion queued before
      // the bytes, then begin, folders, object lock, target, entry, revision, commit.
      expect(counts).toEqual([2, 2, 9]);
    } finally {
      await meter.close();
    }
  });

  test("writers racing for one new name end as sequential writers would", async () => {
    await root.mkdir("race");
    const settled = async (onConflict?: "overwrite" | "rename") =>
      Promise.allSettled([1, 2, 3, 4].map((index) => root.put(`race/${onConflict ?? "error"}.txt`, blob(String(index)), { onConflict })));
    const plain = await settled();
    expect(plain.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of plain)
      if (result.status === "rejected")
        expect({ status: result.reason.status, code: result.reason.code }).toEqual({ status: 409, code: "path_conflict" });
    const overwrite = await settled("overwrite");
    expect(overwrite.every((result) => result.status === "fulfilled")).toBe(true);
    // The first overwrite keeps a version; the next two fall inside the one-minute cooldown.
    expect(await root.versions("race/overwrite.txt")).toHaveLength(1);
    const rename = await settled("rename");
    const paths = rename.map((result) => (result.status === "fulfilled" ? result.value.path : "failed"));
    expect(new Set(paths).size).toBe(4);
    expect(paths).not.toContain("failed");
  });

  test("a rename writer that loses the next free name again and again still finds one", async () => {
    await root.mkdir("free");
    await root.put("free/r.txt", blob("first"));
    // Writers of the same name wait for each other on its entry. Other writers creating the next free names do not:
    // two connections take "r (1)" and then "r (2)" just before the rename writer would, so it loses twice.
    const take = async (name: string) => {
      const holder = await sql.reserve();
      await holder`BEGIN`.simple();
      await holder`INSERT INTO filesv2.s3_entries (root, path, parent, directory) VALUES (${root.name}, ${name}, 'free', true)`;
      const [row] = await holder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      return { holder, pid: row!.pid };
    };
    const blocks = async (pid: number) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        const [blocked] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
        if (blocked!.count > 0) return;
        await Bun.sleep(25);
      }
      throw new Error("The writer did not wait for the held name.");
    };
    const first = await take("free/r (1).txt");
    let second: Awaited<ReturnType<typeof take>> | undefined;
    try {
      const writer = root.put("free/r.txt", blob("renamed"), { onConflict: "rename" }).then(
        (node) => node.path,
        (error: unknown) => String(error),
      );
      await blocks(first.pid);
      second = await take("free/r (2).txt");
      await first.holder`COMMIT`.simple();
      await blocks(second.pid);
      await second.holder`COMMIT`.simple();
      expect(await writer).toBe("free/r (3).txt");
    } finally {
      for (const taken of [first, second]) {
        if (!taken) continue;
        await taken.holder`ROLLBACK`.simple();
        taken.holder.release();
      }
    }
  });

  test("an object is queued for deletion before its bytes are written, so a crash cannot strand it", async () => {
    const unnamed = async () =>
      (
        await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM filesv2.s3_object_deletions d
          WHERE NOT EXISTS (SELECT 1 FROM filesv2.s3_revisions r WHERE r.object_key = d.object_key)`
      )[0]!.count;
    const before = await unnamed();
    // A write that never finishes, as when the process ends during it: the object is already queued.
    const ended = new AbortController();
    ended.abort(new Error("process ends"));
    await expect(root.put("lost.txt", blob("x"), {}, ended.signal)).rejects.toThrow("process ends");
    expect(await unnamed()).toBe(before + 1);
    expect(await failure(root.stat("lost.txt"))).toEqual({ status: 404, code: "not_found" });
    // A published object leaves the queue with its revision, not only when the sweep comes by.
    const kept = await root.put("kept.txt", blob("x"));
    const [queued] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM filesv2.s3_object_deletions d JOIN filesv2.s3_revisions r ON r.object_key = d.object_key
      WHERE r.id = ${kept.revision!.replaceAll('"', "")}`;
    expect(queued!.count).toBe(0);
  });

  test("a subtree is one index range also in a generic plan, which a LIKE pattern is not", async () => {
    // EXPLAIN (GENERIC_PLAN) needs PostgreSQL 16; a prepared statement with this setting shows the same plan from 12 on.
    const plan = async (predicate: string) => {
      const rows = await sql.begin(async (tx) => {
        await tx`SET LOCAL enable_seqscan = off`;
        await tx`SET LOCAL plan_cache_mode = force_generic_plan`;
        await tx
          .unsafe(`PREPARE subtree_plan(text, text, text, text) AS SELECT id FROM filesv2.s3_entries WHERE root = $1 AND ${predicate}`)
          .simple();
        try {
          return await tx.unsafe(`EXPLAIN (COSTS OFF) EXECUTE subtree_plan(NULL, NULL, NULL, NULL)`).simple();
        } finally {
          await tx.unsafe("DEALLOCATE subtree_plan").simple();
        }
      });
      return (rows as { "QUERY PLAN": string }[]).map((row) => row["QUERY PLAN"]).join("\n");
    };
    // The shape every subtree statement in s3-root.ts uses: the range bounds the index scan, the filter drops siblings.
    expect(await plan("path >= $2 AND path < $4 AND (path = $2 OR path > $3)")).toMatch(/Index Cond: .*path >= \$2.*path < \$4/);
    expect(await plan("path > $3 AND path < $4")).toMatch(/Index Cond: .*path > \$3.*path < \$4/);
    // Neither a pattern nor an OR around the range bounds it: both read every entry of the root.
    expect(await plan("path LIKE $2")).not.toMatch(/Index Cond: .*path/);
    expect(await plan("(path = $2 OR (path > $3 AND path < $4))")).not.toMatch(/Index Cond: .*path/);
  });

  test("removal takes exactly the subtree; objects go only after the delay and only when unreferenced", async () => {
    await root.mkdir("tree");
    await root.mkdir("tree/inner");
    await root.mkdir("tree_x");
    await root.mkdir("tree x");
    await root.put("tree/inner/deep.txt", blob("deep"));
    await root.put("tree_x/keep.txt", blob("keep"));
    await root.put("tree x/keep.txt", blob("keep"));
    expect(await failure(root.remove("tree"))).toEqual({ status: 409, code: "not_empty" });
    const [gone] = await sql<{ object_key: string }[]>`
      SELECT r.object_key FROM filesv2.s3_revisions r JOIN filesv2.s3_entries e ON e.id = r.entry_id
      WHERE e.root = ${root.name} AND e.path = 'tree/inner/deep.txt'`;
    await root.remove("tree", true);
    expect(await failure(root.stat("tree/inner/deep.txt"))).toEqual({ status: 404, code: "not_found" });
    expect((await root.list("", { limit: 10 })).items.map((item) => item.path)).toEqual(["tree x", "tree_x"]);
    expect(await failure(root.remove("tree"))).toEqual({ status: 404, code: "not_found" });

    const object = storage.file(gone!.object_key);
    const [queued] = await sql<{ days: number }[]>`
      SELECT round(extract(epoch FROM due_at - now()) / 86400)::int AS days FROM filesv2.s3_object_deletions
      WHERE object_key = ${gone!.object_key}`;
    expect(queued?.days).toBe(30);
    const signal = new AbortController().signal;
    await sweepObjectDeletions({ signal });
    expect(await object.exists()).toBe(true);

    // A restored database names the object again: the sweep keeps it.
    const kept = (await objectKeys(root.name))[0]!;
    await sql`INSERT INTO filesv2.s3_object_deletions (object_key, due_at) VALUES (${kept}, now() - interval '1 second')`;
    await sql`UPDATE filesv2.s3_object_deletions SET due_at = now() - interval '1 second' WHERE object_key = ${gone!.object_key}`;
    const swept = await sweepObjectDeletions({ signal });
    expect(swept.deleted).toBeGreaterThanOrEqual(1);
    expect(swept.kept).toBeGreaterThanOrEqual(1);
    expect(await object.exists()).toBe(false);
    expect(await storage.file(kept).exists()).toBe(true);
    // The swept rows are gone; each object still has the row its upload queued, due in 30 days and then kept or deleted.
    expect(
      await sql`SELECT 1 FROM filesv2.s3_object_deletions WHERE object_key IN (${kept}, ${gone!.object_key}) AND due_at <= now()`,
    ).toHaveLength(0);
  });

  test("an object that lost several references waits for the deadline of the last one", async () => {
    await root.put("first.txt", blob("shared bytes"));
    await root.transfer("first.txt", root.name, "second.txt");
    const [key] = await objectKeys(root.name);
    const object = storage.file(key!);
    const makeDue = () => sql`UPDATE filesv2.s3_object_deletions SET due_at = now() - interval '1 second' WHERE object_key = ${key!}`;
    const queued = async () => (await sql`SELECT 1 FROM filesv2.s3_object_deletions WHERE object_key = ${key!}`).length;
    const sweep = () => sweepObjectDeletions({ signal: new AbortController().signal });
    // The first reference goes; its delay ends just after the second one went.
    await root.remove("first.txt");
    await makeDue();
    await root.remove("second.txt");
    expect(await queued()).toBe(2);
    await sweep();
    // A backup from before the second removal still names the object, so it stays for that removal's full delay.
    expect(await object.exists()).toBe(true);
    expect(await queued()).toBe(1);
    await makeDue();
    await sweep();
    expect(await object.exists()).toBe(false);
    expect(await queued()).toBe(0);
  });

  test("a folder removed while a file below it is published takes that file along: no entry outlives its parent", async () => {
    await root.mkdir("projects");
    await root.mkdir("projects/2026");
    const until = async (probe: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await probe()) return;
        await Bun.sleep(25);
      }
      throw new Error("The expected lock wait did not happen.");
    };
    let publish: Promise<unknown> | undefined;
    let remove: Promise<unknown> | undefined;
    // A second connection holds the revision table: the publish stops after it locked its folders and wrote its entry.
    await sql.begin(async (tx) => {
      const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`LOCK TABLE filesv2.s3_revisions IN EXCLUSIVE MODE`;
      publish = root.publish("projects/2026/report.pdf", {
        revisionId: crypto.randomUUID(),
        objectKey: `objects/${crypto.randomUUID()}`,
        size: 1,
        sha256: "sha256:00",
      });
      let writer = 0;
      await until(async () => {
        const [row] = await sql<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity WHERE ${holder!.pid}::int = ANY(pg_blocking_pids(pid))`;
        writer = row?.pid ?? 0;
        return writer !== 0;
      });
      remove = root.remove("projects", true);
      // The removal waits too, for the writer's folder locks or for the table.
      await until(async () => {
        const [row] = await sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE pid <> ${writer}::int AND pg_blocking_pids(pid) && ARRAY[${writer}::int, ${holder!.pid}::int]`;
        return row!.n > 0;
      });
    });
    await Promise.all([publish, remove]);
    const orphans = await sql<{ path: string }[]>`
      SELECT e.path FROM filesv2.s3_entries e WHERE e.root = ${root.name} AND e.parent <> ''
        AND NOT EXISTS (SELECT 1 FROM filesv2.s3_entries p WHERE p.root = e.root AND p.path = e.parent)`;
    expect(orphans).toEqual([]);
    expect((await root.list("")).items).toEqual([]);
  });

  test("a folder removed while a folder deep below it is created takes that folder along", async () => {
    await root.mkdir("deep");
    await root.mkdir("deep/a");
    await root.mkdir("deep/a/b");
    const until = async (probe: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await probe()) return;
        await Bun.sleep(25);
      }
      throw new Error("The expected lock wait did not happen.");
    };
    const waitingOn = async (pid: number) =>
      (await sql<{ pid: number }[]>`SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`).map((row) => row.pid);
    let create: Promise<unknown> | undefined;
    let remove: Promise<unknown> | undefined;
    // A second connection inserts the same name and keeps it open: the mkdir has locked its folders and waits at its insert.
    await sql
      .begin(async (tx) => {
        const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx`INSERT INTO filesv2.s3_entries (root, path, parent, directory) VALUES (${root.name}, 'deep/a/b/c', 'deep/a/b', true)`;
        create = root.mkdir("deep/a/b/c");
        let writer = 0;
        await until(async () => {
          writer = (await waitingOn(holder!.pid))[0] ?? 0;
          return writer !== 0;
        });
        remove = root.remove("deep", true);
        await until(async () => (await waitingOn(writer)).length > 0);
        throw new Error("release");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.message === "release")) throw error;
      });
    await Promise.all([create, remove]);
    const orphans = await sql<{ path: string }[]>`
      SELECT e.path FROM filesv2.s3_entries e WHERE e.root = ${root.name} AND e.parent <> ''
        AND NOT EXISTS (SELECT 1 FROM filesv2.s3_entries p WHERE p.root = e.root AND p.path = e.parent)`;
    expect(orphans).toEqual([]);
    expect((await root.list("")).items).toEqual([]);
  });

  test("a failed delete stays queued with its error and a later retry", async () => {
    await sql`INSERT INTO filesv2.s3_object_deletions (object_key, due_at) VALUES ('objects/unreachable', now() - interval '1 second')`;
    const result = await sweepObjectDeletions(
      { signal: new AbortController().signal },
      {
        file: () => ({ delete: () => Promise.reject(new Error("store down")) }),
      },
    );
    expect(result.failed).toBe(1);
    const [row] = await sql<{ attempts: number; last_error: string; later: boolean }[]>`
      SELECT attempts, last_error, due_at > now() AS later FROM filesv2.s3_object_deletions WHERE object_key = 'objects/unreachable'`;
    expect(row).toEqual({ attempts: 1, last_error: "Error", later: true });
    await sql`DELETE FROM filesv2.s3_object_deletions WHERE object_key = 'objects/unreachable'`;
  });

  test("an aborted sweep stops between deletes and leaves the rest queued as it was", async () => {
    const keys = Array.from({ length: 20 }, (_, index) => `objects/aborted-${crypto.randomUUID()}-${index}`);
    await sql`INSERT INTO filesv2.s3_object_deletions (object_key, due_at)
      SELECT key, now() - interval '1 second' FROM unnest(${sql.array(keys, "text")}::text[]) AS key`;
    const controller = new AbortController();
    const deleted: string[] = [];
    let beats = 0;
    const result = await sweepObjectDeletions(
      {
        signal: controller.signal,
        heartbeat: async () => {
          beats++;
        },
      },
      {
        file: (key: string) => ({
          delete: async () => {
            deleted.push(key);
            controller.abort();
          },
        }),
      },
    );
    expect(beats).toBe(1);
    // One group of eight ran before the abort was seen; the other twelve stay due, untouched.
    expect(result).toMatchObject({ deleted: 8, failed: 0 });
    const left = await sql<{ object_key: string; attempts: number }[]>`
      SELECT object_key, attempts FROM filesv2.s3_object_deletions WHERE object_key = ANY(${sql.array(keys, "text")}::text[])`;
    expect(left).toHaveLength(12);
    expect(left.every((row) => row.attempts === 0 && !deleted.includes(row.object_key))).toBe(true);
    await sql`DELETE FROM filesv2.s3_object_deletions WHERE object_key = ANY(${sql.array(keys, "text")}::text[])`;
  });
});
