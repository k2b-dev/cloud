import { describe, expect, spyOn, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
import { retire } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { claimOf, memoryClaims } from "../frontend/v2/_fixtures/werkstatt-engine";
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
/** The installation's file limit in these tests: 10 MiB, as the admin setting's default. */
const LIMIT = 10 * 1024 * 1024;
const open = () => GridsBase.create(new MemoryHost(), "belege", schema, () => "2026-12-03T10:00:00.000Z");
/** Bytes that differ from block to block, so a block in the wrong place shows. */
const bytesOf = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 7 + Math.floor(index / FILE_CHUNK)) % 251);
const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

describe("Grids v2 files", () => {
  test("cancelling between stored chunks stops the upload before its header is published", async () => {
    const base = await open();
    const controller = new AbortController();
    const stage = base.stageFileChunk.bind(base);
    const calls = spyOn(base, "stageFileChunk").mockImplementation(async (actor, input) => {
      await stage(actor, input);
      controller.abort();
    });
    try {
      await expect(
        storeFile(
          base,
          {
            table: "belege",
            field: "scan",
            name: "cancelled",
            type: "application/octet-stream",
            bytes: bytesOf(FILE_CHUNK + 1),
            maxBytes: LIMIT,
            signal: controller.signal,
          },
          anna.id,
        ),
      ).rejects.toThrow();
      expect(calls).toHaveBeenCalledTimes(1);
      expect(await base.store.query("SELECT sha256 FROM grids_files")).toEqual([]);
    } finally {
      calls.mockRestore();
    }
  });
  test("a file of several blocks comes back byte for byte through its record", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK * 2 + 17);
    const file = must(
      await storeFile(
        base,
        { maxBytes: LIMIT, table: "belege", field: "scan", name: "Beleg 12.pdf", type: "application/pdf", bytes },
        anna.id,
      ),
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
    const first = must(
      await storeFile(base, { maxBytes: LIMIT, table: "belege", field: "scan", name: "a.txt", type: "text/plain", bytes }, anna.id),
    );
    const second = must(
      await storeFile(base, { maxBytes: LIMIT, table: "belege", field: "scan", name: "b.txt", type: "text/plain", bytes }, anna.id),
    );
    expect(first.ref.split(":")[1]).toBe(second.ref.split(":")[1]!);
    const [files] = await base.store.query("SELECT count(*) AS n FROM grids_files");
    expect(files?.n).toBe(1);
    const empty = must(
      await storeFile(base, { maxBytes: LIMIT, table: "belege", field: "scan", name: "leer", type: "", bytes: new Uint8Array() }, anna.id),
    );
    expect(empty.type).toBe("application/octet-stream");
    const id = await base.insert(anna, "belege", { scan: empty.ref });
    const read = must(await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" }));
    expect((await new Response(read.stream()).arrayBuffer()).byteLength).toBe(0);
  });

  test("only a file field takes a file; a record without one has none, and one naming a file the base lacks is refused", async () => {
    const base = await open();
    const text = await storeFile(
      base,
      { maxBytes: LIMIT, table: "belege", field: "titel", name: "x", type: "text/plain", bytes: bytesOf(3) },
      anna.id,
    );
    expect(text.ok ? 200 : text.error.status).toBe(404);
    const without = await base.insert(anna, "belege", { titel: "ohne" });
    const none = await fileOfRecord(base, { table: "belege", record: String(without), field: "scan" });
    expect(none.ok ? 200 : none.error.status).toBe(404);
    // the engine refuses a record that names a file the base lacks
    await expect(base.insert(anna, "belege", { scan: `file:${"0".repeat(64)}:fremd.pdf` })).rejects.toMatchObject({
      code: "file_missing",
    });
  });

  test("a record write sets a file only with its origin bound: an upload for this person and field, or the reference it had", async () => {
    const base = await open();
    const table = base.schema.tables[0]!;
    const claims = memoryClaims();
    const ctx = { baseId: "werkstatt", actor: anna.id, claims };
    const file = must(
      await storeFile(
        base,
        { maxBytes: LIMIT, table: "belege", field: "scan", name: "a.pdf", type: "application/pdf", bytes: bytesOf(10) },
        anna.id,
      ),
    );
    const sha256 = file.ref.split(":")[1]!;
    expect(must(await checkFileRefs(base, table, { titel: "x" }, ctx))).toEqual([]);
    // a known hash alone, as from a deleted record's history, sets no file
    const unclaimed = await checkFileRefs(base, table, { scan: file.ref }, ctx);
    expect(unclaimed.ok ? "ok" : [unclaimed.error.status, unclaimed.error.code]).toEqual([403, "FILE_UNCLAIMED"]);
    // the upload's claim for this person, table and field sets it, also under another name
    await claims.grant(claimOf("belege", "scan", sha256), 60);
    expect(must(await checkFileRefs(base, table, { scan: `file:${sha256}:anders.pdf` }, ctx))).toEqual([claimOf("belege", "scan", sha256)]);
    // another person's claim does not
    const other = await checkFileRefs(base, table, { scan: file.ref }, { ...ctx, actor: "account:ben" });
    expect(other.ok ? "ok" : other.error.code).toBe("FILE_UNCLAIMED");
    // a reference that stays where it stood needs no claim
    const id = await base.insert(anna, "belege", { scan: file.ref });
    await claims.redeem([claimOf("belege", "scan", sha256)]);
    expect(must(await checkFileRefs(base, table, { scan: file.ref }, { ...ctx, current: () => base.get("belege", id) }))).toEqual([]);
    // a hash the base does not have, and anything that is no reference
    const missing = await checkFileRefs(base, table, { scan: `file:${"0".repeat(64)}:fremd.pdf` }, ctx);
    expect(missing.ok ? "ok" : [missing.error.status, missing.error.code]).toEqual([400, "FILE_MISSING"]);
    for (const value of ["rechnung.pdf", "file:abc:x", 42, `file:${"0".repeat(64)}:../x`]) {
      const wrong = await checkFileRefs(base, table, { scan: value }, ctx);
      expect(wrong.ok ? "ok" : [wrong.error.status, wrong.error.code]).toEqual([400, "FILE"]);
    }
  });

  test("a file that several sign-ins of a person uploaded: each record uses up one of the uploads, its own first", async () => {
    const base = await open();
    const table = base.schema.tables[0]!;
    const input = { maxBytes: LIMIT, table: "belege", field: "scan", name: "a.pdf", type: "application/pdf", bytes: bytesOf(10) };
    const file = must(await storeFile(base, input, anna.id));
    const sha256 = file.ref.split(":")[1]!;
    const [first, second] = ["service_account:first", "service_account:second"] as const;
    const own = async () => [anna.id, first, second];
    const claim = (actor: string) => claimOf("belege", "scan", sha256, actor);
    for (const [uploaded, saves, uses] of [
      [
        [first, second],
        [anna.id, first],
        [first, second],
      ],
      [
        [first, second],
        [anna.id, second],
        [first, second],
      ],
      [
        [first, second],
        [second, anna.id],
        [second, first],
      ],
      [
        [anna.id, first],
        [second, anna.id],
        [anna.id, first],
      ],
      [
        [anna.id, first],
        [anna.id, anna.id],
        [anna.id, first],
      ],
    ] as const) {
      const claims = memoryClaims();
      for (const actor of uploaded) await claims.grant(claim(actor), 60);
      for (const [index, actor] of saves.entries()) {
        const used = must(await checkFileRefs(base, table, { scan: file.ref }, { baseId: "werkstatt", actor, own, claims }));
        expect(used).toEqual([claim(uses[index]!)]);
        await claims.redeem(used);
      }
      const third = await checkFileRefs(base, table, { scan: file.ref }, { baseId: "werkstatt", actor: anna.id, own, claims });
      expect(third.ok ? "ok" : third.error.code).toBe("FILE_UNCLAIMED");
    }
  });

  test("a restore between two blocks: the upload ends refused and the base has no file", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK * 2);
    const stage = base.stageFileChunk.bind(base);
    let staged = 0;
    // the restore retires this generation after the first block
    base.stageFileChunk = async (actor, input) => {
      await stage(actor, input);
      if (++staged === 1) await retire(base.store, "restore-1");
    };
    const stored = await storeFile(base, { maxBytes: LIMIT, table: "belege", field: "scan", name: "x.bin", type: "", bytes }, anna.id);
    expect(stored.ok).toBe(false);
    const [files] = await base.store.query("SELECT count(*) AS n FROM grids_files");
    expect(files?.n).toBe(0);
  });

  test("blocks of an upload cut off are no file; the same bytes complete them", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK + 5);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await base.stageFileChunk(anna, { sha256, n: 0, bytes: bytes.subarray(0, FILE_CHUNK), maxBytes: LIMIT });
    const id = await base.insert(anna, "belege", {});
    const none = await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" });
    expect(none.ok ? 200 : none.error.status).toBe(404);
    expect(
      (
        await checkFileRefs(
          base,
          base.schema.tables[0]!,
          { scan: `file:${sha256}:x.bin` },
          { baseId: "b", actor: anna.id, claims: memoryClaims() },
        )
      ).ok,
    ).toBe(false);
    const file = must(await storeFile(base, { maxBytes: LIMIT, table: "belege", field: "scan", name: "x.bin", type: "", bytes }, anna.id));
    expect(file.size).toBe(bytes.byteLength);
  });

  test("blocks someone staged before under the file's hash are not the file: refused, taken away, and the next upload stores it", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK + 5);
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    // other bytes of the same length, staged under the hash of the real file by someone who knows its hash
    const forged = bytesOf(FILE_CHUNK + 5).map((byte) => byte ^ 0xff);
    await base.stageFileChunk({ id: "account:ben" }, { sha256, n: 0, bytes: forged.subarray(0, FILE_CHUNK), maxBytes: LIMIT });
    const input = { table: "belege", field: "scan", name: "beleg.pdf", type: "application/pdf", bytes, maxBytes: LIMIT };
    const refused = await storeFile(base, input, anna.id);
    expect(refused.ok ? "ok" : [refused.error.status, refused.error.code]).toEqual([409, "FILE_CONFLICT"]);
    expect(await base.readFile(sha256)).toBeNull();
    expect(await base.store.query("SELECT n FROM grids_file_chunks WHERE sha256 = ?", [sha256])).toEqual([]);
    const stored = must(await storeFile(base, input, anna.id));
    const id = await base.insert(anna, "belege", { scan: stored.ref });
    const read = must(await fileOfRecord(base, { table: "belege", record: String(id), field: "scan" }));
    expect(new Uint8Array(await new Response(read.stream()).arrayBuffer())).toEqual(bytes);
  });

  test("the same bytes again are claimed, not stored again; a publish of changed blocks starts the upload again", async () => {
    const base = await open();
    const bytes = bytesOf(FILE_CHUNK + 9);
    const input = { table: "belege", field: "scan", name: "a.pdf", type: "application/pdf", bytes, maxBytes: LIMIT };
    const first = must(await storeFile(base, input, anna.id));
    // a second upload of the same bytes stages nothing: the file is claimed for its save window
    const stage = base.stageFileChunk.bind(base);
    let staged = 0;
    base.stageFileChunk = async (actor, block) => {
      staged++;
      return stage(actor, block);
    };
    expect(must(await storeFile(base, { ...input, name: "b.pdf" }, "account:ben")).ref).toBe(first.ref.replace("a.pdf", "b.pdf"));
    expect(staged).toBe(0);

    // other bytes: a cleanup between this upload's blocks and its publish changes the marker, and the upload starts again
    const other = { ...input, bytes: bytesOf(FILE_CHUNK + 10) };
    const read = base.readFileUpload.bind(base);
    let reads = 0;
    base.readFileUpload = async (sha256) => {
      const marker = await read(sha256);
      if (++reads === 1) {
        await base.discardFileChunks({ id: "account:ben" }, { sha256 });
        // the same bytes staged again by another upload: whole and right, under a new marker
        for (let n = 0; n < 2; n++)
          await stage(
            { id: "account:ben" },
            { sha256, n, bytes: other.bytes.subarray(n * FILE_CHUNK, (n + 1) * FILE_CHUNK), maxBytes: LIMIT },
          );
      }
      return marker;
    };
    const again = must(await storeFile(base, other, anna.id));
    expect([reads, (await base.readFile(again.ref.split(":")[1]!))?.size]).toEqual([2, other.bytes.byteLength]);
  });

  test("the same bytes published by another upload while these blocks are staged are the file, claimed", async () => {
    const base = await open();
    const input = {
      table: "belege",
      field: "scan",
      name: "d.pdf",
      type: "application/pdf",
      bytes: bytesOf(FILE_CHUNK + 3),
      maxBytes: LIMIT,
    };
    const stage = base.stageFileChunk.bind(base);
    let first = true;
    base.stageFileChunk = async (actor, block) => {
      if (first) {
        first = false;
        // another person's upload of the same bytes publishes them first
        base.stageFileChunk = stage;
        must(await storeFile(base, { ...input, name: "other.pdf" }, "account:ben"));
      }
      return stage(actor, block);
    };
    const file = must(await storeFile(base, input, anna.id));
    expect([file.name, file.size]).toEqual(["d.pdf", input.bytes.byteLength]);
  });

  test("a publish whose answer was lost finds its file: file_immutable is the file, claimed", async () => {
    const base = await open();
    const publish = base.publishFile.bind(base);
    base.publishFile = async (actor, file) => {
      await publish(actor, file);
      throw new GridsDbError("the file is published already", "file_immutable");
    };
    const input = { table: "belege", field: "scan", name: "c.pdf", type: "application/pdf", bytes: bytesOf(20), maxBytes: LIMIT };
    expect(must(await storeFile(base, input, anna.id)).size).toBe(20);
  });

  test("a file without a name is refused with its own code", async () => {
    const base = await open();
    const nameless = await storeFile(
      base,
      { maxBytes: LIMIT, table: "belege", field: "scan", name: "/", type: "", bytes: bytesOf(3) },
      anna.id,
    );
    expect(nameless.ok ? "ok" : [nameless.error.status, nameless.error.code]).toEqual([400, "FILE_NAME"]);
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
