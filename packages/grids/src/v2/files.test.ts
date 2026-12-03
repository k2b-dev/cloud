import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
import { checkFileRefs, cleanFileName, FILE_CHUNK, fileOfRecord, readUpload, storeFile } from "./files";

// Files of Grids v2 in the base, on the engine in process (SQLite, the same SQL as rsql): stored in blocks once per
// content, named by the record's reference, read back as a stream; only a file field takes one.

const schema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "belege",
      label: "Belege",
      fields: [
        { name: "titel", type: "text" },
        { name: "scan", type: "file" },
      ],
      rules: {},
    },
  ],
};
const anna = { id: "account:anna" };
const open = () => GridsBase.create(new MemoryHost(), "belege", schema, () => "2026-12-03T10:00:00.000Z");
/** Bytes that differ from block to block, so a block in the wrong place shows. */
const bytesOf = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 7 + Math.floor(index / FILE_CHUNK)) % 251);
const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

describe("Grids v2 files", () => {
  test("a file of several blocks comes back byte for byte through its record", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK * 2 + 17);
    const file = must(
      await storeFile(base, { table: "belege", field: "scan", name: "Beleg 12.pdf", type: "application/pdf", bytes }, anna.id),
    );
    expect(file).toMatchObject({ name: "Beleg 12.pdf", type: "application/pdf", size: bytes.byteLength });
    expect(file.ref).toMatch(/^file:[0-9a-f]{64}:Beleg 12\.pdf$/);
    const id = await base.insert(anna, "belege", { titel: "Taxi", scan: file.ref });
    const read = must(await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" }));
    expect([read.name, read.type, read.size]).toEqual(["Beleg 12.pdf", "application/pdf", bytes.byteLength]);
    expect(new Uint8Array(await new Response(read.stream()).arrayBuffer())).toEqual(bytes);
    const [blocks] = await base.store.query("SELECT count(*) AS n FROM grids_file_chunks");
    expect(blocks?.n).toBe(3);
  });

  test("the same bytes under another name are one stored file; an empty file is one empty block", async () => {
    const base = await open();
    const bytes = bytesOf(1000);
    const first = must(await storeFile(base, { table: "belege", field: "scan", name: "a.txt", type: "text/plain", bytes }, anna.id));
    const second = must(await storeFile(base, { table: "belege", field: "scan", name: "b.txt", type: "text/plain", bytes }, anna.id));
    expect(first.ref.split(":")[1]).toBe(second.ref.split(":")[1]!);
    const [files] = await base.store.query("SELECT count(*) AS n FROM grids_files");
    expect(files?.n).toBe(1);
    const empty = must(await storeFile(base, { table: "belege", field: "scan", name: "leer", type: "", bytes: new Uint8Array() }, anna.id));
    expect(empty.type).toBe("application/octet-stream");
    const id = await base.insert(anna, "belege", { scan: empty.ref });
    const read = must(await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" }));
    expect((await new Response(read.stream()).arrayBuffer()).byteLength).toBe(0);
  });

  test("only a file field takes a file; a record without one, or naming a file the base lacks, has none", async () => {
    const base = await open();
    const text = await storeFile(base, { table: "belege", field: "titel", name: "x", type: "text/plain", bytes: bytesOf(3) }, anna.id);
    expect(text.ok ? 200 : text.error.status).toBe(404);
    const without = await base.insert(anna, "belege", { titel: "ohne" });
    const none = await fileOfRecord(base, { table: "belege", record: String(without), field: "scan" });
    expect(none.ok ? 200 : none.error.status).toBe(404);
    const foreign = await base.insert(anna, "belege", { scan: `file:${"0".repeat(64)}:fremd.pdf` });
    const missing = await fileOfRecord(base, { table: "belege", record: String(foreign), field: "scan" });
    expect(missing.ok ? 200 : missing.error.status).toBe(404);
  });

  test("a record write sets only a reference to a file of its base", async () => {
    const base = await open();
    const table = base.schema.tables[0]!;
    const file = must(await storeFile(base, { table: "belege", field: "scan", name: "a.pdf", type: "application/pdf", bytes: bytesOf(10) }, anna.id));
    expect((await checkFileRefs(base, table, { titel: "x" })).ok).toBe(true);
    expect((await checkFileRefs(base, table, { scan: file.ref })).ok).toBe(true);
    expect((await checkFileRefs(base, table, { scan: `file:${file.ref.split(":")[1]}:anders.pdf` })).ok).toBe(true);
    const missing = await checkFileRefs(base, table, { scan: `file:${"0".repeat(64)}:fremd.pdf` });
    expect(missing.ok ? "ok" : [missing.error.status, missing.error.code]).toEqual([400, "FILE_MISSING"]);
    for (const value of ["rechnung.pdf", "file:abc:x", 42, `file:${"0".repeat(64)}:../x`]) {
      const wrong = await checkFileRefs(base, table, { scan: value });
      expect(wrong.ok ? "ok" : [wrong.error.status, wrong.error.code]).toEqual([400, "FILE"]);
    }
  });

  test("blocks of an upload cut off are no file; the same bytes complete them", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK + 5);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await base.stageFileChunk(anna, { sha256, n: 0, bytes: bytes.subarray(0, FILE_CHUNK) });
    const id = await base.insert(anna, "belege", {});
    const none = await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" });
    expect(none.ok ? 200 : none.error.status).toBe(404);
    expect((await checkFileRefs(base, base.schema.tables[0]!, { scan: `file:${sha256}:x.bin` })).ok).toBe(false);
    const file = must(await storeFile(base, { table: "belege", field: "scan", name: "x.bin", type: "", bytes }, anna.id));
    expect(file.size).toBe(bytes.byteLength);
  });

  test("an upload's body is read as it arrives and cancelled past the limit", async () => {
    let cancelled = false;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1000));
      },
      cancel() {
        cancelled = true;
      },
    });
    const read = await readUpload(body, 2500);
    expect(read.ok ? 200 : [read.error.status, read.error.code]).toEqual([413, "FILE_TOO_LARGE"]);
    expect([cancelled, pulled <= 4]).toEqual([true, true]);
    const small = must(await readUpload(new Response(bytesOf(3000)).body, 3000));
    expect(small.bytes).toEqual(bytesOf(3000));
    expect(small.sha256).toBe(new Bun.CryptoHasher("sha256").update(bytesOf(3000)).digest("hex"));
  });

  test("a file's name keeps no path and no control characters", () => {
    expect(cleanFileName("C:\\Belege\\2026\\Taxi.pdf")).toBe("Taxi.pdf");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("Rech\u0000nung\u202E.pdf")).toBe("Rechnung.pdf");
    expect(cleanFileName("a".repeat(300))).toHaveLength(200);
    expect(cleanFileName("  /  ")).toBe("");
  });
});
