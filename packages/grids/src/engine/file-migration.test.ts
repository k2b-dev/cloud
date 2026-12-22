import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { GridsBase } from "./base";
import { embedFiles, externalizeFiles } from "./file-migration";
import { putVerified, verifiedBlocks } from "./file-objects";
import { FILE_CHUNK } from "./files";
import { MemoryHost } from "./memory-store";
import type { BaseStore, FileObjects } from "./store";

const stamp = () => "2026-12-01T10:00:00.000Z";
const actor = { id: "account:fixture" };
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const schema = { version: 1, tables: [{ name: "notes", label: "Notes", fields: [{ name: "file", type: "file" as const }], rules: {} }] };
const attach = async (base: GridsBase, bytes: Uint8Array) => {
  const sha256 = hash(bytes);
  await base.stageFile(actor, { sha256, bytes, maxBytes: Math.max(1, bytes.length) });
  const proof = await base.readFileUpload(sha256);
  await base.publishFile(actor, {
    sha256,
    uploadId: proof!.uploadId,
    size: bytes.length,
    type: "image/png",
    chunks: Math.max(1, Math.ceil(bytes.length / FILE_CHUNK)),
  });
  const row = await base.insert(actor, "notes", { file: `file:${sha256}:image.png` });
  return { sha256, row };
};

class FakeObjects implements FileObjects {
  rows = new Map<string, Uint8Array>();
  puts = 0;
  reads = 0;
  async available() {
    return 64 * 1024 * 1024;
  }
  async put(input: Uint8Array | ReadableStream<Uint8Array>) {
    const id = (++this.puts).toString(16).padStart(32, "0");
    this.rows.set(id, input instanceof Uint8Array ? input.slice() : new Uint8Array(await new Response(input).arrayBuffer()));
    return id;
  }
  stream(id: string) {
    this.reads++;
    const data = this.rows.get(id);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        if (!data) return controller.error(new Error("Missing test object"));
        for (let offset = 0; offset < data.length; offset += 23533) controller.enqueue(data.subarray(offset, offset + 23533));
        controller.close();
      },
    });
  }
}

const fresh = () => GridsBase.create(new MemoryHost(), "notes", schema, stamp);
const layout = async (store: BaseStore) =>
  store.query(`SELECT value,
  (SELECT count(*) FROM sqlite_schema WHERE name='grids_file_chunks') AS embedded FROM grids_meta WHERE key='files'`);

test.each(["fresh", "converted"])("an old opener cannot reinstall embedded blocks on a %s object base", async (kind) => {
  const objects = new FakeObjects();
  const base =
    kind === "fresh"
      ? await GridsBase.create(Object.assign(new MemoryHost(), { externalFiles: true as const }), "notes", schema, stamp)
      : await fresh();
  Object.assign(base.store, { objects });
  const live = await GridsBase.open(base.store, stamp);
  const bytes = new Uint8Array([5, 6, 9]);
  const { sha256 } = await attach(live, bytes);

  // The old engine uses this first transaction to start installing its own tables, even on a read.
  await expect(
    live.store.transaction([{ sql: "INSERT INTO grids_meta (key, value) VALUES ('file_install', '1') ON CONFLICT (key) DO NOTHING" }]),
  ).rejects.toMatchObject({ code: "unavailable" });
  expect(await live.store.query("SELECT value FROM grids_meta WHERE key='file_install'")).toEqual([]);
  expect(await layout(live.store)).toEqual([{ value: "4", embedded: 0 }]);
  const reopened = await GridsBase.open(live.store, stamp);
  expect(await reopened.readFileChunk(sha256, 0)).toEqual(bytes);
});

test("a resumed cutover verifies its checkpoint and retains files, references and audit images", async () => {
  const base = await fresh();
  const objects = new FakeObjects();
  const data = Uint8Array.from({ length: FILE_CHUNK + 23 }, (_, i) => i % 251);
  const a = await attach(base, data),
    b = await attach(base, new Uint8Array());
  const before = await base.store.query("SELECT * FROM grids_file_audit_refs");
  expect(before).toHaveLength(2);
  const abort = new AbortController();
  await expect(externalizeFiles(base.store, objects, abort.signal, async () => abort.abort())).rejects.toThrow();
  expect(objects.rows.size).toBe(1);
  expect(await layout(base.store)).toEqual([{ value: "3", embedded: 1 }]);
  expect(await base.readFileChunk(a.sha256, 1)).toEqual(data.subarray(FILE_CHUNK));
  // Restore from the authoritative old blocks if the checkpoint object has gone missing.
  objects.rows.clear();
  const live = await GridsBase.open(Object.assign(base.store, { objects }), stamp);
  expect(await layout(base.store)).toEqual([{ value: "4", embedded: 0 }]);
  expect(await live.store.query("SELECT * FROM grids_file_audit_refs")).toEqual(before);
  expect((await live.get("notes", a.row))?.file).toBe(`file:${a.sha256}:image.png`);
  expect(await live.readFileChunk(a.sha256, 1)).toEqual(data.subarray(FILE_CHUNK));
  expect(await live.readFileChunk(b.sha256, 0)).toEqual(new Uint8Array());
  expect(objects.rows.size).toBe(2);
  const compact = await live.store.exportFile();
  const copy = await new MemoryHost().importFile("on-another-server", compact);
  await expect(GridsBase.open(copy, stamp)).rejects.toMatchObject({ code: "unavailable" });
  const archived = Database.deserialize(compact);
  try {
    await embedFiles(archived, objects);
    expect(archived.query("SELECT name FROM sqlite_schema WHERE name='grids_file_objects'").get()).toBeNull();
    expect(archived.query("SELECT name FROM sqlite_schema WHERE name='grids_object_layout'").get()).toBeNull();
    const portable = await new MemoryHost().importFile("archive", archived.serialize());
    const opened = await GridsBase.open(portable, stamp);
    expect(await opened.readFileChunk(a.sha256, 1)).toEqual(data.subarray(FILE_CHUNK));
    expect(await opened.readFileChunk(b.sha256, 0)).toEqual(new Uint8Array());
  } finally {
    archived.close();
  }
});

test("a wrong read-back, even at the expected length, keeps every source byte and prevents publication", async () => {
  const base = await fresh();
  const bytes = new Uint8Array([5, 2, 7]);
  const { sha256 } = await attach(base, bytes);
  const objects = new FakeObjects();
  objects.stream = () => new Response(new Uint8Array([5, 2, 6])).body!;
  await expect(externalizeFiles(base.store, objects)).rejects.toMatchObject({ code: "file_incomplete" });
  expect(await layout(base.store)).toEqual([{ value: "3", embedded: 1 }]);
  expect(await base.readFileChunk(sha256, 0)).toEqual(bytes);
  expect(await base.store.query("SELECT * FROM grids_file_objects")).toEqual([]);
  const live = await GridsBase.open(Object.assign((await fresh()).store, { objects }), stamp);
  await expect(attach(live, bytes)).rejects.toMatchObject({ code: "file_incomplete" });
  expect(await live.readFileUpload(sha256)).toBeNull();
  expect(await live.readFile(sha256)).toBeNull();
});

test("a new file arriving at cutover cannot lose its bytes", async () => {
  const base = await fresh();
  await attach(base, new Uint8Array([2]));
  const objects = new FakeObjects();
  const smaller = new Uint8Array([1]);
  expect(hash(smaller) < hash(new Uint8Array([2]))).toBe(true);
  await expect(
    externalizeFiles(base.store, objects, undefined, async () => {
      await attach(base, smaller);
    }),
  ).rejects.toThrow();
  expect(await layout(base.store)).toEqual([{ value: "3", embedded: 1 }]);
  expect(await base.readFileChunk(hash(smaller), 0)).toEqual(smaller);
  await externalizeFiles(base.store, objects);
  expect(await layout(base.store)).toEqual([{ value: "4", embedded: 0 }]);
  expect(objects.rows.size).toBe(2);
});

test("an older opener that still has the file installation fence keeps the old payload until recovery", async () => {
  const base = await fresh();
  const data = new Uint8Array([5, 6, 9]);
  const { sha256 } = await attach(base, data);
  const objects = new FakeObjects();
  await expect(
    externalizeFiles(base.store, objects, undefined, async () => {
      await base.store.transaction([{ sql: "INSERT INTO grids_meta(key,value) VALUES ('file_install','1')" }]);
    }),
  ).rejects.toMatchObject({ code: "unavailable" });
  expect(await layout(base.store)).toEqual([{ value: "3", embedded: 1 }]);
  expect(await base.readFileChunk(sha256, 0)).toEqual(data);
  const recovered = await GridsBase.open(Object.assign(base.store, { objects }), stamp);
  expect(await layout(recovered.store)).toEqual([{ value: "4", embedded: 0 }]);
  expect(await recovered.readFileChunk(sha256, 0)).toEqual(data);
  expect(objects.puts).toBe(1);
});

test("a failed final statement rolls back the layout switch, and retry verifies and reuses the first object", async () => {
  const base = await fresh();
  const bytes = new Uint8Array([3, 5, 7]);
  const { sha256 } = await attach(base, bytes);
  const objects = new FakeObjects();
  await base.store.transaction([
    { sql: "CREATE TRIGGER stop_cutover BEFORE UPDATE ON grids_meta WHEN NEW.key='files' BEGIN SELECT RAISE(ABORT,'interrupted'); END" },
  ]);
  await expect(externalizeFiles(base.store, objects)).rejects.toThrow();
  expect(await base.readFileChunk(sha256, 0)).toEqual(bytes);
  await base.store.transaction([{ sql: "DROP TRIGGER stop_cutover" }]);
  await externalizeFiles(base.store, objects);
  expect(objects.puts).toBe(1);
  expect(objects.reads).toBe(2);
});

test("a published digest cannot be overwritten, and a delayed uploader cannot publish a replacement marker", async () => {
  const objects = new FakeObjects();
  const live = await GridsBase.open(Object.assign((await fresh()).store, { objects }), stamp);
  const bytes = new Uint8Array([1, 2, 3]),
    sha256 = hash(bytes);
  const stage = () => live.stageFile(actor, { sha256, bytes, maxBytes: 3 });
  await stage();
  const first = (await live.readFileUpload(sha256))!.uploadId;
  await stage();
  const last = (await live.readFileUpload(sha256))!.uploadId;
  expect(first).not.toBe(last);
  const publish = (uploadId: string) => live.publishFile(actor, { uploadId, sha256, size: 3, chunks: 1, type: "text/plain" });
  await expect(publish(first)).rejects.toMatchObject({ code: "file_changed" });
  await publish(last);
  await expect(stage()).rejects.toMatchObject({ code: "file_immutable" });
  await expect(live.store.transaction([{ sql: "DELETE FROM grids_file_objects" }])).rejects.toThrow();
  expect((await live.readFile(sha256))?.objectId).toBe(last);
  await expect(live.stageFileChunk(actor, { sha256, n: 0, bytes, maxBytes: 3 })).rejects.toThrow();
});

test("reads withhold the last block on truncation or same-size damage and reject overlong objects", async () => {
  const objects = new FakeObjects();
  const data = new Uint8Array(FILE_CHUNK + 1);
  const file = { sha256: hash(data), size: data.length };
  const id = await putVerified(objects, file, data);
  for (const corrupt of [data.slice(1), new Uint8Array(data.length).fill(1), new Uint8Array(data.length + 1)]) {
    objects.rows.set(id, corrupt);
    const delivered: Uint8Array[] = [];
    const drain = async () => {
      for await (const part of verifiedBlocks(objects, id, file)) delivered.push(part);
    };
    await expect(drain()).rejects.toMatchObject({ code: "file_incomplete" });
    expect(delivered.length).toBeLessThan(2);
  }
  const abort = new AbortController();
  abort.abort();
  await expect(putVerified(objects, file, data, abort.signal)).rejects.toThrow();
  expect(objects.puts).toBe(1);
});
