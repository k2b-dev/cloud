import { beforeAll, expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CODE_FILE_PIECES_OPERATION,
  CODE_FILE_STREAM_CHUNKS,
  CODE_REQUEST_LIMITS,
  type CodeFilePieces,
  CodeFilePiecesSchema,
  generateCodeSdk,
} from "@k2b/cloud/code";
import { z } from "zod";
import { csvDecimal, generatedFileQueries, renderCsv } from "./capabilities";
import { filePiecesMessages } from "./pieces-messages";

// The generated SDK of a script against a store in memory: what leaves the sandbox, in which order, and what stays there.
const sdk = generateCodeSdk([compileCapabilityManifest("core", { protocolVersion: 2, queries: generatedFileQueries })], {
  mode: "personal",
});
const ref = { id: "opaque", name: "file", mediaType: "text/plain", size: 1 };
const sandboxTexts = (language: string) => {
  const { source, piece, row, column, columns } = filePiecesMessages.resolve([language]).t;
  return { source, piece, row, column, columns };
};
const StreamSchema = z.object({ op: z.literal("stream"), id: z.uuid(), piece: z.number() }).strict();
type Row = Record<string, string | number | boolean | null | undefined>;

let steps: CodeFilePieces[] = [];
let calls: { operation: string; input: unknown }[] = [];
let answer: (step: CodeFilePieces) => Promise<void> | void = () => {};
let locale = "de";
let files: Map<string, Uint8Array[]>;
let core: {
  file: {
    text: { fromPieces: { v1: (input: object) => Promise<unknown> } };
    sheet: { rowsToCsv: { v1: (input: object) => Promise<unknown> } };
  };
};
beforeAll(async () => {
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  core = runtime.core;
  runtime.__codeSdk.bind({
    call: async (operation: string, input: unknown, body?: ReadableStream<Uint8Array>) => {
      if (operation !== CODE_FILE_PIECES_OPERATION) {
        calls.push({ operation, input });
        return ref;
      }
      if (body) {
        const { id, piece } = StreamSchema.parse(input);
        let pieces = piece;
        const content = Buffer.from(await new Response(body).arrayBuffer());
        for (let start = 0; start < content.length; start += CODE_REQUEST_LIMITS.fileChunkBytes)
          await take({
            op: "append",
            id,
            piece: pieces++,
            chunk: content.toString("base64", start, start + CODE_REQUEST_LIMITS.fileChunkBytes),
          });
        return { pieces };
      }
      return take(CodeFilePiecesSchema.parse(input));
    },
  });
  // The runner cuts the content of a file into these steps.
  const take = async (step: CodeFilePieces) => {
    steps.push(step);
    await answer(step);
    if (step.op === "open") {
      const id = crypto.randomUUID();
      files.set(id, []);
      return { id, decimal: csvDecimal(locale), messages: sandboxTexts(locale) };
    }
    if (step.op === "append") {
      const file = files.get(step.id)!;
      expect(step.piece).toBe(file.length);
      file.push(new Uint8Array(Buffer.from(step.chunk, "base64")));
    }
    if (step.op === "abort") files.delete(step.id);
    return step.op === "finish" ? { ticket: `owner.${step.id}` } : null;
  };
});
function reset(options: { locale?: string; answer?: typeof answer } = {}) {
  steps = [];
  calls = [];
  files = new Map();
  locale = options.locale ?? "de";
  answer = options.answer ?? (() => {});
}
const written = () => Buffer.concat([...files.values()].flat());
const text = (pieces: unknown) => core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces });
const csv = (rows: unknown, options: object = {}) => core.file.sheet.rowsToCsv.v1({ name: "a.csv", rows, ...options });
const small = (rows: Row[], options: { delimiter?: ";" | "," | "\t"; bom?: boolean } = {}) =>
  // The small form reaches Core as JSON.
  Buffer.from(renderCsv({ name: "a.csv", rows: JSON.parse(JSON.stringify(rows)), ...options }, locale));

test("text from a generator, an async generator and a list has exactly the bytes of its pieces", async () => {
  const pieces = ["Grüße ", "😀".slice(0, 1), "😀".slice(1), "", "€".repeat(30_000), "\r\n", "ende"];
  for (const source of [
    () => pieces,
    () =>
      (function* () {
        yield* pieces;
      })(),
    () =>
      (async function* () {
        yield* pieces;
      })(),
  ]) {
    reset();
    expect(await text(source())).toEqual(ref);
    expect(written().equals(Buffer.from(pieces.join("")))).toBe(true);
    expect(steps.map((step) => step.op)).toEqual(["open", "append", "append", "finish"]);
    // One ordinary call with a ticket; no piece is part of it.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.operation).toBe("core.file.text.from-pieces.v1");
    expect(JSON.stringify(calls[0]!.input).length).toBeLessThan(400);
  }
});

test("a surrogate pair and a multi-byte character survive every border between pieces and chunks", async () => {
  // 65,533 bytes before it put each of the four bytes of the character on a chunk border once.
  for (let lead = 65_532; lead <= 65_537; lead++) {
    reset();
    await text(["x".repeat(lead), "\uD83D", "\uDE00", "é"]);
    expect(written().equals(Buffer.from(`${"x".repeat(lead)}😀é`))).toBe(true);
  }
  // Half a character with no other half is replaced, as in the small form.
  reset();
  await text(["a\uD83D", "b", "\uD83D"]);
  expect(written().equals(Buffer.from("a\uFFFDb\uFFFD"))).toBe(true);
});

const rows: Row[] = [
  { name: "=1+1", note: "sagt „ja“; heute", amount: 1.5, ok: true, empty: null },
  { name: "+49 731", note: 'Zeile 1\r\nZeile "2"', amount: -2, ok: false, empty: undefined },
  { name: "\t@cmd", note: "😀 é €", amount: Number.NaN, ok: true, late: "new column" },
  { name: " \uFEFF-x", note: "", amount: 1e21, constructor: "own" },
];
test.each([
  ["de", {}],
  ["en", {}],
  ["de", { delimiter: "," }],
  ["de-CH", { delimiter: "\t", bom: false }],
] as const)("rows one by one and rows at once give the same CSV bytes (%s, %j)", async (language, options) => {
  reset({ locale: language });
  await csv(rows, options);
  expect(written().equals(small(rows, options))).toBe(true);
  const columns = [...new Set(rows.flatMap((row) => Object.keys(JSON.parse(JSON.stringify(row)))))];
  reset({ locale: language });
  await csv(
    (async function* () {
      yield* rows;
    })(),
    { ...options, columns },
  );
  expect(written().equals(small(rows, options))).toBe(true);
});
test("a quoted line end on a chunk border does not change the CSV", async () => {
  for (let lead = 65_500; lead < 65_536; lead += 3) {
    const list: Row[] = [
      { a: "x".repeat(lead), b: "one\r\ntwo 😀" },
      { a: "=x", b: "é" },
    ];
    reset();
    await csv(
      (function* () {
        yield* list;
      })(),
    );
    expect(written().equals(small(list))).toBe(true);
  }
});
test("no rows give the same file both ways", async () => {
  reset();
  await csv(
    (function* () {
      // Nothing to export today.
    })(),
  );
  expect(written().equals(small([]))).toBe(true);
});

test("the generator waits for the store and never runs ahead of it", async () => {
  let produced = 0;
  let stored = 0;
  let ahead = 0;
  reset({
    answer: async (step) => {
      if (step.op !== "append") return;
      await Bun.sleep(1);
      stored += Buffer.from(step.chunk, "base64").length;
      ahead = Math.max(ahead, produced - stored);
    },
  });
  await text(
    (function* () {
      for (let index = 0; index < 400; index++) {
        produced += 10_000;
        yield "x".repeat(10_000);
      }
    })(),
  );
  expect(stored).toBe(4_000_000);
  expect(ahead).toBeLessThanOrEqual(CODE_FILE_STREAM_CHUNKS * 65_536 + 10_000);
});

test("a file can be written while the source of another one runs", async () => {
  reset();
  await text(
    (async function* () {
      yield "a".repeat(70_000);
      await text(["b".repeat(70_000)]);
      yield "a".repeat(70_000);
    })(),
  );
  expect([...files.values()].map((chunks) => Buffer.concat(chunks).toString())).toEqual(["a".repeat(140_000), "b".repeat(70_000)]);
});

test("files written at the same time send one step at a time and stay apart", async () => {
  let underWay = 0;
  reset({
    answer: async () => {
      expect(++underWay).toBe(1);
      await Bun.sleep(1);
      underWay--;
    },
  });
  await Promise.all(["a", "b", "c"].map((letter) => text([letter.repeat(100_000), letter.repeat(100_000)])));
  expect([...files.values()].map((chunks) => Buffer.concat(chunks).toString())).toEqual(["a", "b", "c"].map((l) => l.repeat(200_000)));
});

test.each([
  [
    "a generator that throws",
    () =>
      text(
        (function* () {
          yield "x".repeat(70_000);
          throw new Error("source failed");
        })(),
      ),
    "source failed",
  ],
  ["bytes in text", () => text(["ok", new Uint8Array([1])]), "Piece 2 is not text. Yield text only."],
  ["a generator function", () => text(() => ["x"]), "Call the generator function"],
  ["nothing", () => csv(undefined), "must be a list or a generator"],
  ["a cell that is an object", () => csv([{ a: 1 }, { a: { secret: "content" } }]), "Row 2 is not a row of plain cells"],
  ["a row that is a list", () => csv([["content"]]), "Row 1 is not a row"],
  [
    "a late column",
    () =>
      csv(
        (function* () {
          yield { a: 1 };
          yield { a: 1, secret: 2 };
        })(),
      ),
    "Row 2 has a column that is missing in the header",
  ],
  ["columns that are not names", () => csv([], { columns: "a" }), "columns must be a list of column names"],
])("%s ends the call, removes the pieces and makes no reference", async (_name, run, message) => {
  reset({ locale: "en" });
  const failure = String(await run().catch((error: unknown) => error));
  expect(failure).toContain(message);
  expect(failure).not.toContain("secret");
  expect(failure).not.toContain("content");
  expect(steps.at(-1)?.op).toBe("abort");
  expect(files.size).toBe(0);
  expect(calls).toEqual([]);
});
test("a refused piece stops the generator, runs its cleanup and reports the refusal", async () => {
  let closed = false;
  let produced = 0;
  reset({
    answer: (step) => {
      if (step.op === "append" && step.piece === 1)
        throw Object.assign(new Error("Die Datei ist zu groß."), { code: "code_file_size_limit", status: 413 });
    },
  });
  const failure = await text(
    (function* () {
      try {
        while (true) {
          produced++;
          yield "x".repeat(65_536);
        }
      } finally {
        closed = true;
      }
    })(),
  ).catch((error: unknown) => error);
  expect(failure).toMatchObject({ name: "CodeError", code: "code_file_size_limit", status: 413, message: "Die Datei ist zu groß." });
  expect(closed).toBe(true);
  // Whole parts leave together, and nothing more is asked for after the refusal.
  expect(produced).toBe(CODE_FILE_STREAM_CHUNKS);
  expect(steps.at(-1)?.op).toBe("abort");
});
test("writing in pieces is not offered as an AI tool", () => {
  // A model cannot hold a generator: only the small forms are tools.
  const type = (method: string) => sdk.declarations.split(`"${method}"`)[1]!.split("Promise<FileRef>")[1]!.slice(0, 20);
  expect(type("toCsv")).toContain("CodeAiTool");
  expect(type("rowsToCsv")).not.toContain("CodeAiTool");
  expect(type("fromPieces")).not.toContain("CodeAiTool");
});
