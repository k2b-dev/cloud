import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, test } from "bun:test";
import { GridsBase, importBase } from "./base";
import { anna, ben, frozenClock } from "./engine.test-fixture";
import { FILE_CHUNK, FILE_REFERENCE_GROUP, FILE_STAGING_IDLE_MS, fileHashSql, fileTables, invalidFileNameSql, parseFileRef } from "./files";
import { MemoryHost } from "./memory-store";
import type { BaseSchema } from "./model";
import { TABLE_FIELDS_MAX } from "./schema";
import { applySchema, retire } from "./schema-change";
import { type BaseStore, GridsDbError, type Host } from "./store";

const schema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "document",
      label: "Documents",
      fields: [
        { name: "number", type: "sequence", prefix: "D-", width: 3 },
        { name: "scan", type: "file" },
      ],
      rules: { finalise: { sequenceField: "number", requires: ["scan"] } },
    },
  ],
};
const budget = { bytes: 64 * 1024 * 1024 };
const cleanup = { olderThan: "2026-12-01T00:00:00Z", maxBytes: budget.bytes };
const proof = async (base: GridsBase, hash: string) => (await base.readFileUpload(hash))?.uploadId ?? "0".repeat(32);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof GridsDbError ? e.code : Promise.reject(e)),
  );

export function filesSuite(host: Host) {
  describe(`engine-owned file storage on ${host.kind}`, () => {
    let n = 0;
    const fresh = () => GridsBase.create(host, `files${n++}`, schema, frozenClock());
    const upload = async (base: GridsBase, bytes = new TextEncoder().encode("a stable document"), name = "document.pdf") => {
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      const chunks = Math.max(1, Math.ceil(bytes.byteLength / FILE_CHUNK));
      for (let n = 0; n < chunks; n++)
        await base.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n, bytes: bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK) });
      await base.publishFile(anna, {
        uploadId: await proof(base, sha256),
        sha256,
        type: "application/pdf",
        size: bytes.byteLength,
        chunks,
      });
      return { sha256, ref: `file:${sha256}:${name}`, bytes };
    };
    // These are trusted adapter calls, deliberately bypassing the helpers to prove SQLite guards.
    const raw = async (base: GridsBase, sql: string, params: (string | number | null)[] = []) =>
      base.store.transaction([
        { sql: "UPDATE grids_context SET actor = ?, now = ? WHERE id = 1", params: [ben.id, "2026-12-03T10:00:00.000Z"] },
        { sql, params },
        { sql: "UPDATE grids_context SET actor = NULL, now = NULL WHERE id = 1" },
      ]);

    test("bootstrap respects rsql's 100-statement cap before publishing its schema marker", async () => {
      const larger: BaseSchema = {
        version: 1,
        tables: Array.from({ length: 12 }, (_, i) => ({
          name: `table_${i}`,
          label: `Table ${i}`,
          fields: [{ name: "value", type: "text" }],
          rules: {},
        })),
      };
      const base = await GridsBase.create(host, `files${n++}`, larger, frozenClock());
      expect((await GridsBase.open(base.store, frozenClock())).schema.tables).toHaveLength(12);
      expect(await base.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
    });

    test("bounded BLOB chunks publish once, with engine stamps, including an empty file", async () => {
      const base = await fresh();
      for (const size of [0, FILE_CHUNK + 17]) {
        const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
        const file = await upload(base, bytes);
        const [meta] = await base.store.query(
          "SELECT type, size, chunks, created_at, created_by, locked_at FROM grids_files WHERE sha256 = ?",
          [file.sha256],
        );
        expect(meta).toMatchObject({
          type: "application/pdf",
          size,
          chunks: Math.max(1, Math.ceil(size / FILE_CHUNK)),
          created_by: anna.id,
          locked_at: null,
        });
        expect(meta?.created_at).toMatch(/^2026-11-29T12:00:/);
        const blocks = await base.store.query("SELECT hex(data) AS data FROM grids_file_chunks WHERE sha256 = ? ORDER BY n", [file.sha256]);
        expect(Buffer.from(blocks.map((row) => String(row.data)).join(""), "hex").equals(bytes)).toBe(true);
        expect(await base.readFileChunk(file.sha256, 0)).toEqual(bytes.subarray(0, FILE_CHUNK));
        expect(
          await code(
            base.publishFile(ben, {
              uploadId: "0".repeat(32),
              sha256: file.sha256,
              type: "application/pdf",
              size,
              chunks: Math.max(1, Math.ceil(size / FILE_CHUNK)),
            }),
          ),
        ).toBe("file_immutable");
      }
    });

    test("file collection fits the store limits at the maximum file-field width and without file fields", async () => {
      // Valid table j and field value must not shadow the collector's outer JSON row.
      for (const width of [0, TABLE_FIELDS_MAX]) {
        const fixture = await GridsBase.create(
          new MemoryHost(),
          "wide_files",
          {
            version: 1,
            tables: [
              {
                name: "j",
                label: "Documents",
                rules: {},
                fields: width
                  ? Array.from({ length: width }, (_, i) => ({ name: i === 0 ? "value" : `scan_${i}`, type: "file" as const }))
                  : [{ name: "title", type: "text" }],
              },
            ],
          },
          frozenClock(),
        );
        const unused = await upload(fixture, new Uint8Array([1]));
        const live = [];
        for (let i = 0; i < Math.ceil(width / FILE_REFERENCE_GROUP); i++) live.push(await upload(fixture, new Uint8Array([i + 2])));
        if (live.length)
          await fixture.insert(
            anna,
            "j",
            Object.fromEntries(live.map((file, i) => [`scan_${Math.min(width - 1, (i + 1) * FILE_REFERENCE_GROUP - 1)}`, file.ref])),
          );
        // A current reference must protect the file even without retained audit references (an older file).
        const image = Database.deserialize(await fixture.store.exportFile());
        image.exec("DROP TRIGGER grids_file_audit_refs_no_delete");
        image.exec("DELETE FROM grids_file_audit_refs");
        image.exec(fileTables.find((sql) => sql.startsWith("CREATE TRIGGER grids_file_audit_refs_no_delete "))!);
        const file = new Uint8Array(image.serialize());
        image.close();
        const base = await GridsBase.open(await host.importFile(`files${n++}`, file), frozenClock());
        expect((await base.collectUnusedFiles(anna, cleanup)).removed).toBe(1);
        expect(await base.readFile(unused.sha256)).toBeNull();
        for (const file of live) expect(await base.readFile(file.sha256)).not.toBeNull();
        expect(await base.store.query("SELECT key FROM grids_meta WHERE key IN ('file_collection', 'file_maintenance')")).toEqual([]);
      }
    }, 60_000);

    test("file collection rolls back its scratch page and removals when storage refuses deletion", async () => {
      const base = await fresh();
      const file = await upload(base);
      await base.store.transaction([
        {
          sql: "CREATE TRIGGER collection_refusal BEFORE DELETE ON grids_files BEGIN SELECT RAISE(ABORT, 'grids:file_cleanup_test'); END",
        },
      ]);
      try {
        await expect(base.collectUnusedFiles(anna, cleanup)).rejects.toMatchObject({ code: "file_cleanup_test" });
        expect(await base.readFile(file.sha256)).not.toBeNull();
        expect(await base.store.query("SELECT key FROM grids_meta WHERE key IN ('file_collection', 'file_maintenance', 'expect')")).toEqual(
          [],
        );
        expect(await base.store.query("SELECT actor FROM grids_context WHERE id = 1")).toEqual([{ actor: null }]);
      } finally {
        await base.store.transaction([{ sql: "DROP TRIGGER collection_refusal" }]);
      }
      expect((await base.collectUnusedFiles(anna, cleanup)).removed).toBe(1);
    });

    test("stored block conflicts are refused while identical retries renew activity and preserve the upload marker", async () => {
      const base = await fresh();
      const sha256 = "a".repeat(64);
      const input = { sha256, n: 0, bytes: new Uint8Array([1]), maxBytes: 1 };
      await base.stageFileChunk(anna, input);
      const stamp = await base.store.query("SELECT * FROM grids_file_uploads");
      await base.stageFileChunk(ben, input);
      const resumed = await base.store.query("SELECT * FROM grids_file_uploads");
      expect(resumed[0]?.upload_id).toBe(stamp[0]?.upload_id);
      expect(String(resumed[0]?.started_at) > String(stamp[0]?.started_at)).toBe(true);
      expect(resumed[0]?.started_by).toBe(ben.id);
      expect(stamp[0]?.started_by).toBe(anna.id);
      await expect(base.stageFileChunk(ben, { ...input, bytes: new Uint8Array([2]) })).rejects.toMatchObject({ code: "file_conflict" });
      expect(await base.readStagedFileChunk(sha256, 0)).toEqual(input.bytes);
      expect(await base.readFileChunk(sha256, 0)).toBeNull();
      expect(await code(base.stageFileChunk(anna, { ...input, n: 1 }))).toBe("file");
      expect(await code(base.stageFileChunk(anna, { ...input, maxBytes: 0 }))).toBe("file");
    });

    test("a new block on an old upload renews the shared idle lifetime without replacing its marker", async () => {
      const began = Date.parse("2026-11-29T12:00:00.000Z");
      let at = new Date(began).toISOString();
      const base = await GridsBase.create(host, `files${n++}`, schema, () => at);
      const sha256 = "f".repeat(64);
      const maxBytes = FILE_CHUNK + 1;
      await base.stageFileChunk(anna, { sha256, n: 0, bytes: new Uint8Array(FILE_CHUNK), maxBytes });
      const marker = await base.readFileUpload(sha256);
      at = new Date(began + FILE_STAGING_IDLE_MS - 60_000).toISOString();
      await base.stageFileChunk(ben, { sha256, n: 1, bytes: new Uint8Array([1]), maxBytes });
      expect(await base.readFileUpload(sha256)).toEqual({ uploadId: marker!.uploadId, startedAt: at, startedBy: ben.id });
      expect(await base.sweepStagedFiles(anna, { olderThan: new Date(began + 60_000).toISOString(), maxBytes })).toBe(0);
      expect(await base.readStagedFileChunk(sha256, 1)).toEqual(new Uint8Array([1]));
      expect(await base.sweepStagedFiles(anna, { olderThan: new Date(Date.parse(at) + 1).toISOString(), maxBytes })).toBe(1);
    });

    test("filename decoding and generated SQL agree, and all writes reject invalid managed names", async () => {
      const base = await fresh();
      const file = await upload(base);
      const names = [
        "document.pdf",
        "😀".repeat(255),
        "",
        "x".repeat(256),
        "a/b",
        "a\\b",
        "a\nb",
        "a\u0000b",
        "a\u007fb",
        "a\u0080b",
        "a\u009fb",
        "a\u202eb",
        "a\u2066b",
      ];
      const values = [null, "file:legacy.pdf", "other", ...names.map((name) => `file:${file.sha256}:${name}`)];
      for (const value of values) {
        const [row] = await base.store.query(
          `SELECT (CASE WHEN (${invalidFileNameSql("v")}) THEN NULL ELSE (${fileHashSql("v")}) END) AS hash FROM (SELECT ? AS v)`,
          [value],
        );
        expect(row?.hash).toBe(parseFileRef(value)?.sha256 ?? null);
      }
      expect(
        (await base.store.query(`SELECT (${fileHashSql("v")}) AS hash FROM (SELECT ? AS v)`, [`file:${file.sha256}:old/name`]))[0]?.hash,
      ).toBe(file.sha256);
      for (const name of names.slice(2)) {
        await expect(base.insert(anna, "document", { scan: `file:${file.sha256}:${name}` })).rejects.toMatchObject({
          code: "file_name",
          details: { field: "scan" },
        });
      }
      const id = await base.insert(anna, "document", { scan: file.ref });
      await expect(
        base.tx(anna, [
          {
            sql: "UPDATE document SET scan = ?, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context) WHERE id = ?",
            params: [`file:${file.sha256}:a/b`, id],
          },
        ]),
      ).rejects.toMatchObject({ code: "file_name" });
    });

    test("publication and dedup claims preserve the interval before the first record save", async () => {
      const base = await fresh();
      const old = await upload(base, new Uint8Array([5]));
      const current = new GridsBase(base.store, base.schema, () => "2026-12-03T12:00:00.000Z");
      const recent = await upload(current, new Uint8Array([6]));
      expect(await current.claimFile(ben, old.sha256)).toBe(true);
      expect(await current.collectUnusedFiles(anna, cleanup)).toEqual({ after: null, removed: 0 });
      for (const file of [recent, old]) expect(await current.insert(ben, "document", { scan: file.ref })).toBeGreaterThan(0);
    });

    test("discard and sweep invalidate the upload proof before replacement blocks can publish", async () => {
      const base = await fresh();
      const bytes = new Uint8Array([1]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      for (const sweep of [false, true]) {
        await base.stageFileChunk(anna, { sha256, n: 0, bytes, maxBytes: 1 });
        const uploadId = await proof(base, sha256);
        expect(await base.readStagedFileChunk(sha256, 0)).toEqual(bytes);
        if (sweep) await base.sweepStagedFiles(ben, { ...cleanup, maxBytes: 1 });
        else await base.discardFileChunks(ben, { sha256 });
        expect(await base.readFileUpload(sha256)).toBeNull();
        await base.stageFileChunk(ben, { sha256, n: 0, bytes: new Uint8Array([2]), maxBytes: 1 });
        expect(await proof(base, sha256)).not.toBe(uploadId);
        await expect(base.publishFile(anna, { uploadId, sha256, size: 1, chunks: 1, type: "text/plain" })).rejects.toMatchObject({
          code: "file_changed",
        });
        expect(await base.readFile(sha256)).toBeNull();
        await base.discardFileChunks(ben, { sha256 });
      }
    });

    test("maintenance budgets count actual block bytes across hashes and report an oversized next file", async () => {
      const base = await fresh();
      for (const sha256 of ["a".repeat(64), "b".repeat(64)])
        await base.stageFileChunk(anna, { sha256, n: 0, bytes: new Uint8Array([1, 2]), maxBytes: 2 });
      await expect(base.sweepStagedFiles(anna, { ...cleanup, maxBytes: 1 })).rejects.toMatchObject({
        code: "file_budget",
        requiredBytes: 2,
        details: { bytes: 2 },
      });
      expect(await base.sweepStagedFiles(anna, { ...cleanup, maxBytes: 2 })).toBe(1);
      expect(await base.sweepStagedFiles(anna, { ...cleanup, maxBytes: 2 })).toBe(1);
      await upload(base, new Uint8Array([1, 2]));
      await upload(base, new Uint8Array([3, 4]));
      await expect(base.collectUnusedFiles(anna, { ...cleanup, maxBytes: 1 })).rejects.toMatchObject({
        code: "file_budget",
        requiredBytes: 2,
        details: { bytes: 2 },
      });
      const page = await base.collectUnusedFiles(anna, { ...cleanup, maxBytes: 2 });
      expect(page.removed).toBe(1);
      expect(page.after).not.toBeNull();
      expect(await base.collectUnusedFiles(anna, { ...cleanup, maxBytes: 2, after: page.after! })).toEqual({ after: null, removed: 1 });
    });

    test("partial discard invalidates publication while remaining blocks can resume or be swept", async () => {
      for (const resume of [false, true]) {
        const base = await fresh();
        const bytes = new Uint8Array(FILE_CHUNK + 1).fill(7);
        const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
        const stage = (n: number) =>
          base.stageFileChunk(anna, { sha256, n, bytes: bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK), maxBytes: bytes.length });
        await stage(0);
        await stage(1);
        const uploadId = await proof(base, sha256);
        const metadata = { sha256, type: "application/pdf", size: bytes.length, chunks: 2 };
        expect(await base.discardFileChunks(ben, { sha256, limit: 1 })).toBe(1);
        expect(await base.readFileUpload(sha256)).toBeNull();
        expect(await base.readStagedFileChunk(sha256, 0)).toBeNull();
        expect(await base.readStagedFileChunk(sha256, 1)).toEqual(bytes.subarray(FILE_CHUNK));
        await expect(base.publishFile(anna, { ...metadata, uploadId })).rejects.toMatchObject({ code: "file_changed" });
        if (resume) {
          await stage(0);
          const next = await proof(base, sha256);
          expect(next).not.toBe(uploadId);
          await expect(base.publishFile(anna, { ...metadata, uploadId })).rejects.toMatchObject({ code: "file_changed" });
          await base.publishFile(anna, { ...metadata, uploadId: next });
          expect(await base.readFileChunk(sha256, 1)).toEqual(bytes.subarray(FILE_CHUNK));
        } else {
          expect(await base.sweepStagedFiles(anna, cleanup)).toBe(1);
          expect(await base.readStagedFileChunk(sha256, 1)).toBeNull();
          expect(await base.store.query("SELECT sha256 FROM grids_file_uploads")).toEqual([]);
        }
      }
    });

    test("an extra block after verification refuses publication without exposing any bytes", async () => {
      const base = await fresh();
      const bytes = new Uint8Array([9]);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await base.stageFileChunk(anna, { sha256, n: 0, bytes, maxBytes: FILE_CHUNK + 1 });
      const uploadId = await proof(base, sha256);
      expect(await base.readStagedFileChunk(sha256, 0)).toEqual(bytes);
      await base.stageFileChunk(ben, { sha256, n: 1, bytes, maxBytes: FILE_CHUNK + 1 });
      expect(await proof(base, sha256)).toBe(uploadId);
      await expect(base.publishFile(anna, { sha256, uploadId, size: 1, chunks: 1, type: "application/pdf" })).rejects.toMatchObject({
        code: "file_incomplete",
      });
      expect(await base.readFile(sha256)).toBeNull();
      expect(await base.readFileChunk(sha256, 0)).toBeNull();
      expect(await base.discardFileChunks(anna, { sha256 })).toBe(2);
      expect((await upload(base, bytes)).sha256).toBe(sha256);
    });

    test("staged sweeps use age and bounded hash batches while published and recent uploads survive", async () => {
      const base = await fresh();
      const old = ["a".repeat(64), "b".repeat(64)];
      for (const sha256 of old) await base.stageFileChunk(anna, { sha256, n: 0, bytes: new Uint8Array([1]), maxBytes: 1 });
      const file = await upload(base);
      const recent = new GridsBase(base.store, base.schema, () => "2026-12-03T12:00:00.000Z");
      const current = "c".repeat(64);
      await recent.stageFileChunk(ben, { sha256: current, n: 0, bytes: new Uint8Array([2]), maxBytes: 1 });
      expect(await base.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z", limit: 1 })).toBe(1);
      expect(await base.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z", limit: 1 })).toBe(1);
      expect(await base.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z", limit: 1 })).toBe(0);
      for (const sha256 of old) expect(await base.readStagedFileChunk(sha256, 0)).toBeNull();
      expect(await base.readStagedFileChunk(current, 0)).toEqual(new Uint8Array([2]));
      expect(await base.readFileChunk(file.sha256, 0)).toEqual(file.bytes);
      expect(await code(base.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "invalid", limit: 1 }))).toBe("file");
      expect(await code(base.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z", limit: 1001 }))).toBe(
        "file",
      );
    });

    test("collection pages preserve live, historical and locked files and reclaim only unused bytes", async () => {
      const base = await fresh();
      await applySchema(
        base,
        anna,
        {
          ...base.schema,
          tables: [...base.schema.tables, { name: "draft", label: "Draft", rules: {}, fields: [{ name: "scan", type: "file" }] }],
        },
        { expectVersion: 1, backupName: "before_draft" },
      );
      const unused = await upload(base, new Uint8Array([1]));
      const history = await upload(base, new Uint8Array([2]));
      const live = await upload(base, new Uint8Array([3]));
      const locked = await upload(base, new Uint8Array([4]));
      const old = await base.insert(anna, "draft", { scan: history.ref });
      await base.update(anna, "draft", old, { scan: null });
      await base.insert(anna, "document", { scan: live.ref });
      // Exercise the live-reference check independently of its normally redundant audit reference.
      await expect(base.store.transaction([{ sql: "DELETE FROM grids_file_audit_refs" }])).rejects.toMatchObject({
        code: "audit_append_only",
      });
      for (const sql of [
        "UPDATE grids_file_audit_refs SET audit_id = audit_id",
        "INSERT OR REPLACE INTO grids_file_audit_refs SELECT * FROM grids_file_audit_refs",
      ])
        await expect(base.store.transaction([{ sql }])).rejects.toMatchObject({ code: "audit_append_only" });
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_file_audit_refs_no_delete" },
        { sql: "DELETE FROM grids_file_audit_refs WHERE sha256 = ?", params: [live.sha256] },
      ]);
      const final = await base.insert(anna, "document", { scan: locked.ref });
      await base.finalise(anna, "document", final);
      // The reference index survives removal of its table and fields.
      await applySchema(
        base,
        anna,
        { ...base.schema, tables: base.schema.tables.filter((t) => t.name !== "draft") },
        { expectVersion: 2, backupName: "before_files_remove" },
      );
      let after: string | undefined;
      let removed = 0;
      do {
        const page = await base.collectUnusedFiles(anna, { ...cleanup, after, limit: 1 });
        removed += page.removed;
        after = page.after ?? undefined;
      } while (after);
      expect(removed).toBe(1);
      expect(await base.readFile(unused.sha256)).toBeNull();
      expect(await base.readStagedFileChunk(unused.sha256, 0)).toBeNull();
      for (const file of [history, live, locked]) expect(await base.readFileChunk(file.sha256, 0)).toEqual(file.bytes);
      const [plan, livePlan] = await base.store.transaction([
        { sql: "EXPLAIN QUERY PLAN SELECT 1 FROM grids_file_audit_refs WHERE sha256 = ?", params: [history.sha256], mode: "query" },
        { sql: `EXPLAIN QUERY PLAN SELECT 1 FROM document WHERE (${fileHashSql('"scan"')}) = ?`, params: [live.sha256], mode: "query" },
      ]);
      expect(plan?.data?.map((row) => row.detail).join(" ")).toContain("PRIMARY KEY");
      expect(livePlan?.data?.map((row) => row.detail).join(" ")).toContain("grids_document_scan_file");
      // Import rebuilds this derived catalog from the retained images.
      await base.store.transaction([{ sql: "DELETE FROM grids_file_audit_refs" }]);
      const copy = await importBase(host, `files${n++}`, await base.store.exportFile(), frozenClock(), budget);
      expect(await copy.collectUnusedFiles(anna, cleanup)).toEqual({ after: null, removed: 0 });
      expect(await copy.readFileChunk(history.sha256, 0)).toEqual(history.bytes);
    });

    test("older preview installation reconstructs history references and discovers unstamped blocks", async () => {
      const base = await fresh();
      const file = await upload(base);
      await base.insert(anna, "document", { scan: file.ref });
      const sha256 = "e".repeat(64);
      await base.stageFileChunk(anna, { sha256, n: 0, bytes: new Uint8Array([9]), maxBytes: 1 });
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_file_audit_insert" },
        { sql: "DROP TRIGGER grids_files_cleanup" },
        { sql: "DROP TRIGGER grids_files_publish" },
        { sql: "DROP TRIGGER grids_files_insert" },
        { sql: "DROP TRIGGER grids_file_chunks_conflict" },
        { sql: "DROP TABLE grids_file_uploads" },
        { sql: "DROP TABLE grids_file_audit_refs" },
        { sql: "UPDATE grids_meta SET value = '1' WHERE key = 'files'" },
      ]);
      const opened = await GridsBase.open(base.store, frozenClock());
      expect(await opened.store.query("SELECT sha256 FROM grids_file_audit_refs")).toEqual([{ sha256: file.sha256 }]);
      expect(await opened.store.query("SELECT sha256, started_by FROM grids_file_uploads")).toEqual([
        { sha256, started_by: "system:preview-upgrade" },
      ]);
      expect(await opened.collectUnusedFiles(anna, cleanup)).toEqual({ after: null, removed: 0 });
      expect(await opened.readFileChunk(file.sha256, 0)).toEqual(file.bytes);
    });

    test("preview upgrades replace existing file guards and retain references with older names", async () => {
      const base = await GridsBase.create(
        host,
        `files${n++}`,
        {
          version: 1,
          tables: [{ name: "f", label: "Files", fields: [{ name: "scan", type: "file" }], rules: {} }],
        },
        frozenClock(),
      );
      const file = await upload(base);
      await base.store.transaction([
        { sql: "DROP TRIGGER grids_f_file_scan_name_insert" },
        { sql: "DROP TRIGGER grids_file_chunks_conflict" },
        { sql: "CREATE TRIGGER grids_file_chunks_conflict BEFORE INSERT ON grids_file_chunks BEGIN SELECT 1; END" },
      ]);
      const id = await base.insert(anna, "f", { scan: `file:${file.sha256}:old/name` });
      await base.store.transaction([{ sql: "DROP TRIGGER grids_file_audit_refs_no_delete" }, { sql: "DELETE FROM grids_file_audit_refs" }]);
      // The live guard remains independent of the audit catalog and a table named f cannot shadow its target.
      expect(await base.collectUnusedFiles(anna, cleanup)).toEqual({ after: null, removed: 0 });
      await base.store.transaction([{ sql: "UPDATE grids_meta SET value = '2' WHERE key = 'files'" }]);
      const opened = await GridsBase.open(base.store, frozenClock());
      expect(await opened.store.query("SELECT sha256 FROM grids_file_audit_refs")).toEqual([{ sha256: file.sha256 }]);
      await expect(opened.insert(anna, "f", { scan: `file:${file.sha256}:old/name` })).rejects.toMatchObject({ code: "file_name" });
      const input = { sha256: "a".repeat(64), n: 0, bytes: new Uint8Array([1]), maxBytes: 1 };
      await opened.stageFileChunk(anna, input);
      await expect(opened.stageFileChunk(ben, { ...input, bytes: new Uint8Array([2]) })).rejects.toMatchObject({ code: "file_conflict" });
      await opened.update(anna, "f", id, { scan: null });
      expect(await opened.collectUnusedFiles(anna, cleanup)).toEqual({ after: null, removed: 0 });
    });

    test("warm open is one read; staging and publishing each use one bounded write turn", async () => {
      const base = await fresh();
      let reads = 0,
        writes = 0;
      const store: BaseStore = {
        name: base.store.name,
        query: (sql, params) => {
          reads++;
          return base.store.query(sql, params);
        },
        transaction: (statements) => {
          expect(Buffer.byteLength(JSON.stringify({ statements }))).toBeLessThan(1024 * 1024);
          writes++;
          return base.store.transaction(statements);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
      };
      const opened = await GridsBase.open(store, frozenClock());
      expect([reads, writes]).toEqual([1, 0]);
      const bytes = new Uint8Array(FILE_CHUNK).fill(17);
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      await opened.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n: 0, bytes });
      expect([reads, writes]).toEqual([1, 1]);
      const uploadId = await proof(opened, sha256);
      expect([reads, writes]).toEqual([2, 1]);
      await opened.publishFile(anna, {
        uploadId,
        sha256,
        type: "text/plain",
        size: bytes.byteLength,
        chunks: 1,
      });
      expect([reads, writes]).toEqual([2, 2]);
      expect(await opened.readFile(sha256)).toMatchObject({ sha256, type: "text/plain", size: FILE_CHUNK, chunks: 1 });
      expect(await opened.readFileChunk(sha256, 0)).toEqual(bytes);
      expect([reads, writes]).toEqual([4, 2]);
      expect(await opened.readStagedFileChunk(sha256, 0)).toEqual(bytes);
      expect([reads, writes]).toEqual([5, 2]);
      expect(await opened.claimFile(anna, sha256)).toBe(true);
      expect([reads, writes]).toEqual([5, 3]);
      expect(await opened.discardFileChunks(anna, { sha256 })).toBe(0);
      expect([reads, writes]).toEqual([5, 4]);
      await opened.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z" });
      expect([reads, writes]).toEqual([5, 5]);
      await opened.collectUnusedFiles(anna, cleanup);
      expect([reads, writes]).toEqual([5, 6]);
    });

    test("an interrupted preview trigger upgrade fences existing handles until installation resumes", async () => {
      const base = await fresh();
      await base.store.transaction([{ sql: "UPDATE grids_meta SET value = '2' WHERE key = 'files'" }]);
      const interrupted: BaseStore = {
        name: base.store.name,
        query: (sql, params) => base.store.query(sql, params),
        transaction: (statements) => {
          if (statements.some((s) => s.sql.startsWith("CREATE TRIGGER grids_file_chunks_conflict")))
            return Promise.reject(new Error("interrupted installation"));
          return base.store.transaction(statements);
        },
        exportFile: () => base.store.exportFile(),
        duplicate: (target) => base.store.duplicate(target),
      };
      await expect(GridsBase.open(interrupted, frozenClock())).rejects.toThrow("interrupted installation");
      expect(await code(base.insert(anna, "document", {}))).toBe("unavailable");
      const opened = await GridsBase.open(base.store, frozenClock());
      expect(await opened.insert(anna, "document", {})).toBeGreaterThan(0);
      expect(await opened.store.query("SELECT value FROM grids_meta WHERE key = 'file_install'")).toEqual([]);
    });

    // A previous file preview, made once for the four modes below: an upload staged, then the claim and nonce columns
    // and the triggers that fill them taken away. Each mode imports its own copy, so each upgrade runs within its own
    // budget instead of four imports sharing one, and the making counts against none of them.
    describe("a previous file preview", () => {
      const previewUpload = { sha256: "a".repeat(64), n: 0, bytes: new Uint8Array([1]), maxBytes: 1 };
      let previewFile: Uint8Array;
      beforeAll(async () => {
        const base = await fresh();
        await base.stageFileChunk(anna, previewUpload);
        const db = Database.deserialize(await base.store.exportFile());
        try {
          db.run("DROP TRIGGER grids_files_insert");
          db.run("DROP TRIGGER grids_files_update");
          db.run("ALTER TABLE grids_files DROP COLUMN claimed_at");
          db.run("ALTER TABLE grids_file_uploads DROP COLUMN upload_id");
          db.run("UPDATE grids_meta SET value = '2' WHERE key = 'files'");
          previewFile = db.serialize();
        } finally {
          db.close();
        }
      });

      test.each(["ordinary", "concurrent", "unavailable", "invalid"] as const)(
        "gains claim and nonce columns before accepting uploads (%s)",
        async (mode) => {
          const { sha256 } = previewUpload;
          const store = await host.importFile(`files${n++}`, previewFile);
          let raced = 0;
          let writes = 0;
          const interleaved: BaseStore = {
            name: store.name,
            query: (sql, params) => store.query(sql, params),
            transaction: async (statements) => {
              writes++;
              if (statements.some((s) => /^ALTER TABLE grids_(files|file_uploads) ADD COLUMN/.test(s.sql))) {
                if (mode === "unavailable") throw new GridsDbError("upgrade storage unavailable", "unavailable");
                if (mode === "invalid") throw new GridsDbError("upgrade SQL refused", "sql");
                if (mode === "concurrent") {
                  // A competing opener wins between this opener's catalog read and its ALTER.
                  await store.transaction(statements);
                  raced++;
                }
              }
              return store.transaction(statements);
            },
            exportFile: () => store.exportFile(),
            duplicate: (target) => store.duplicate(target),
          };
          let opened: GridsBase;
          if (mode === "unavailable" || mode === "invalid") {
            await expect(GridsBase.open(interleaved, frozenClock())).rejects.toMatchObject({
              code: mode === "invalid" ? "sql" : "unavailable",
            });
            expect(await store.query("SELECT value FROM grids_meta WHERE key = 'file_install'")).toEqual([{ value: "1" }]);
            opened = await GridsBase.open(store, frozenClock());
          } else opened = await GridsBase.open(interleaved, frozenClock());
          // The fence, the tables, each column, the replaced triggers and indexes together, the staged blocks and the
          // version: each write is a round trip on rsql, one per trigger took about a second there (#5583).
          if (mode === "ordinary") expect(writes).toBe(7);
          expect(raced).toBe(mode === "concurrent" ? 2 : 0);
          expect(await opened.readFileUpload(sha256)).toBeNull();
          await opened.stageFileChunk(anna, previewUpload);
          expect((await opened.readFileUpload(sha256))?.uploadId).toMatch(/^[a-f0-9]{32}$/);
          expect(await opened.store.query("SELECT value FROM grids_meta WHERE key = 'files'")).toEqual([{ value: "3" }]);
          await upload(opened, new Uint8Array([2]));
        },
      );
    });

    test("unpublished chunks stay unreadable and cleanup is bounded, retryable and publication-safe", async () => {
      const base = await fresh();
      const orphan = "a".repeat(64);
      for (let n = 0; n < 3; n++)
        await base.stageFileChunk(anna, { maxBytes: budget.bytes, sha256: orphan, n, bytes: new Uint8Array([n]) });
      expect(await base.readFile(orphan)).toBeNull();
      expect(await base.readFileChunk(orphan, 0)).toBeNull();
      expect(await base.discardFileChunks(anna, { sha256: orphan, limit: 2 })).toBe(2);
      expect(await base.discardFileChunks(anna, { sha256: orphan, limit: 2 })).toBe(1);
      expect(await base.discardFileChunks(anna, { sha256: orphan })).toBe(0);
      const file = await upload(base);
      expect(await base.discardFileChunks(anna, { sha256: file.sha256 })).toBe(0);
      expect(await base.readFileChunk(file.sha256, 0)).toEqual(file.bytes);
      expect(await base.readFileChunk(file.sha256, 1)).toBeNull();
      expect(await code(base.discardFileChunks(anna, { sha256: orphan, limit: 1001 }))).toBe("file");
      expect(await base.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
    });

    test("drafts cannot reference unpublished files, including tables without finalisation and SQL writes", async () => {
      const base = await GridsBase.create(
        host,
        `files${n++}`,
        { version: 1, tables: [{ name: "draft", label: "Draft", rules: {}, fields: [{ name: "scan", type: "file" }] }] },
        frozenClock(),
      );
      const sha256 = "f".repeat(64);
      await base.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n: 0, bytes: new Uint8Array([1]) });
      const scan = `file:${sha256}:pending.pdf`;
      const refusal = { code: "file_missing", details: { field: "scan" } };
      await expect(base.insert(anna, "draft", { scan })).rejects.toMatchObject(refusal);
      const id = await base.insert(anna, "draft", {});
      await expect(base.update(anna, "draft", id, { scan })).rejects.toMatchObject(refusal);
      await expect(
        base.tx(anna, [
          {
            sql: "UPDATE draft SET scan = ?, revision = revision + 1, updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context) WHERE id = ?",
            params: [scan, id],
          },
        ]),
      ).rejects.toMatchObject(refusal);
      expect((await base.get("draft", id))?.scan).toBeNull();
      expect(await base.audit("draft", id)).toHaveLength(1);
    });

    test("upload and cleanup writes retain schema and retired-generation fences", async () => {
      const base = await fresh();
      const stale = await GridsBase.open(base.store, frozenClock());
      const sha256 = "a".repeat(64);
      await applySchema(
        base,
        anna,
        { ...base.schema, tables: base.schema.tables.map((table) => ({ ...table, label: "Renamed" })) },
        { expectVersion: base.schema.version, backupName: "before_files" },
      );
      const writes = (target: GridsBase) => [
        () => target.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n: 0, bytes: new Uint8Array() }),
        () => target.publishFile(anna, { uploadId: "0".repeat(32), sha256, type: "text/plain", size: 0, chunks: 1 }),
        () => target.discardFileChunks(anna, { sha256 }),
        () => target.sweepStagedFiles(anna, { maxBytes: budget.bytes, olderThan: "2026-12-01T00:00:00Z" }),
        () => target.collectUnusedFiles(anna, cleanup),
      ];
      for (const write of writes(stale)) expect(await code(write())).toBe("schema_changed");
      await retire(base.store, "files_restore");
      for (const write of writes(base)) expect(await code(write())).toBe("restoring");
      expect(await base.store.query("SELECT sha256 FROM grids_file_chunks")).toEqual([]);
      expect(await base.store.query("SELECT actor, now FROM grids_context")).toEqual([{ actor: null, now: null }]);
    });

    test("incomplete and oversized blocks cannot publish a file; rollback leaves no header", async () => {
      const base = await fresh();
      const sha256 = "a".repeat(64);
      await base.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n: 1, bytes: new Uint8Array([1]) });
      expect(
        await code(base.publishFile(anna, { uploadId: await proof(base, sha256), sha256, type: "text/plain", size: 1, chunks: 1 })),
      ).toBe("file_incomplete");
      expect(await code(base.stageFileChunk(anna, { maxBytes: budget.bytes, sha256, n: 0, bytes: new Uint8Array(FILE_CHUNK + 1) }))).toBe(
        "file",
      );
      expect(await base.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
      expect(await code(base.tx(anna, [{ sql: "DELETE FROM grids_files" }]))).toBe("statement");
    });

    test("finalising locks bytes and metadata atomically on raw SQL paths as well as helpers", async () => {
      const base = await fresh();
      const file = await upload(base);
      const id = await base.insert(anna, "document", { scan: file.ref });
      const second = await base.insert(anna, "document", { scan: file.ref.replace("document.pdf", "alias.pdf") });
      await base.finalise(ben, "document", id);
      const [meta] = await base.store.query("SELECT locked_at, locked_by FROM grids_files WHERE sha256 = ?", [file.sha256]);
      expect(meta?.locked_by).toBe(ben.id);
      expect(meta?.locked_at).toBe((await base.get("document", id))?.finalised_at);
      // The same content can be finalised a second time without altering its first lock.
      await base.finalise(anna, "document", second);
      for (const sql of [
        "UPDATE grids_files SET type = 'changed/type' WHERE sha256 = ?",
        "DELETE FROM grids_files WHERE sha256 = ?",
        "UPDATE grids_files SET locked_at = NULL, locked_by = NULL WHERE sha256 = ?",
        "DELETE FROM grids_file_chunks WHERE sha256 = ?",
      ])
        expect(await code(raw(base, sql, [file.sha256]))).toBe("file_locked");
      expect(await code(raw(base, "UPDATE grids_file_chunks SET data = unhex('00') WHERE sha256 = ?", [file.sha256]))).toBe(
        "file_immutable",
      );
      expect(
        await code(raw(base, "INSERT OR REPLACE INTO grids_file_chunks (sha256, n, data) VALUES (?, 0, unhex('00'))", [file.sha256])),
      ).toBe("file_immutable");
      const [again] = await base.store.query("SELECT locked_at, locked_by FROM grids_files WHERE sha256 = ?", [file.sha256]);
      expect(again).toEqual(meta);
    });

    test("raw SQL finalisation seals the same files, and forged stamps cannot publish headers", async () => {
      const base = await fresh();
      const file = await upload(base);
      const id = await base.insert(anna, "document", { scan: file.ref });
      await base.tx(ben, [
        {
          sql: "UPDATE document SET state = 'final', number = 'D-001', finalised_at = (SELECT now FROM grids_context), finalised_by = (SELECT actor FROM grids_context), updated_at = (SELECT now FROM grids_context), updated_by = (SELECT actor FROM grids_context), revision = revision + 1 WHERE id = ?",
          params: [id],
        },
      ]);
      const [meta] = await base.store.query("SELECT locked_by FROM grids_files WHERE sha256 = ?", [file.sha256]);
      expect(meta?.locked_by).toBe(ben.id);
      expect(
        await code(
          raw(
            base,
            "INSERT OR REPLACE INTO grids_files SELECT sha256, type, size, chunks, (SELECT now FROM grids_context), (SELECT actor FROM grids_context), (SELECT now FROM grids_context), NULL, NULL FROM grids_files",
          ),
        ),
      ).toBe("file_immutable");
      expect(
        await code(base.store.transaction([{ sql: "INSERT INTO grids_file_chunks VALUES (?, 0, unhex(''))", params: ["b".repeat(64)] }])),
      ).toBe("file_immutable");
    });

    test("a missing managed file refuses finalisation without consuming a number or audit", async () => {
      const base = await fresh();
      const file = await upload(base);
      const id = await base.insert(anna, "document", { scan: file.ref });
      // A damaged private file cannot be finalised even if a trusted adapter removed its header.
      await raw(base, "DELETE FROM grids_files WHERE sha256 = ?", [file.sha256]);
      expect(await code(base.finalise(ben, "document", id))).toBe("file_missing");
      expect(await base.nextNumber("document")).toBe("D-001");
      expect((await base.get("document", id))?.state).toBe("draft");
      expect((await base.audit("document", id)).length).toBe(1);
    });

    test("backups and verified imports keep BLOBs, metadata and permanent file locks", async () => {
      const base = await fresh();
      const file = await upload(
        base,
        Uint8Array.from({ length: FILE_CHUNK + 17 }, (_, i) => i % 251),
      );
      const id = await base.insert(anna, "document", { scan: file.ref });
      await base.finalise(ben, "document", id);
      const backup = await base.store.duplicate(`backup${n++}`);
      // Imports must discard scratch metadata rather than let it block the next collection turn.
      const image = Database.deserialize(await base.store.exportFile());
      let imported: Uint8Array;
      try {
        image.run("INSERT INTO grids_meta (key, value) VALUES ('file_collection', '[]')");
        imported = new Uint8Array(image.serialize());
      } finally {
        image.close();
      }
      const copy = await importBase(host, `files${n++}`, imported, frozenClock(), budget);
      expect(await copy.store.query("SELECT key FROM grids_meta WHERE key = 'file_collection'")).toEqual([]);
      expect((await copy.collectUnusedFiles(anna, cleanup)).removed).toBe(0);
      for (const store of [backup, copy.store]) {
        expect(await store.query("SELECT * FROM grids_files")).toEqual(await base.store.query("SELECT * FROM grids_files"));
        expect(await store.query("SELECT sha256, n, hex(data) AS data FROM grids_file_chunks ORDER BY sha256, n")).toEqual(
          await base.store.query("SELECT sha256, n, hex(data) AS data FROM grids_file_chunks ORDER BY sha256, n"),
        );
      }
      expect(await code(raw(copy, "DELETE FROM grids_files WHERE sha256 = ?", [file.sha256]))).toBe("file_locked");
    });

    test("import verifies content hashes and completeness and reconstructs omitted locks", async () => {
      const base = await fresh();
      const file = await upload(base);
      const id = await base.insert(anna, "document", { scan: file.ref });
      await base.finalise(ben, "document", id);
      const tamper = (bytes: Uint8Array, sql: string) => {
        const db = Database.deserialize(bytes);
        try {
          db.run("PRAGMA ignore_check_constraints = ON");
          for (const row of db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'trigger'").iterate())
            db.run(`DROP TRIGGER "${row.name.replaceAll('"', '""')}"`);
          db.run(sql);
          return new Uint8Array(db.serialize());
        } finally {
          db.close();
        }
      };
      const bytes = await base.store.exportFile();
      for (const sql of [
        "UPDATE grids_file_chunks SET data = zeroblob(length(data))",
        "DELETE FROM grids_file_chunks",
        `UPDATE grids_file_chunks SET data = zeroblob(${FILE_CHUNK + 1})`,
        "DELETE FROM grids_files",
      ])
        expect(await code(importBase(host, `files${n++}`, tamper(bytes, sql), frozenClock(), budget))).toBe("import");
      const unlocked = tamper(bytes, "UPDATE grids_files SET locked_at = NULL, locked_by = NULL");
      const restored = await importBase(host, `files${n++}`, unlocked, frozenClock(), budget);
      expect(await code(raw(restored, "DELETE FROM grids_files WHERE sha256 = ?", [file.sha256]))).toBe("file_locked");
    });
  });
}
