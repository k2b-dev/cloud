import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { PDFParser } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { HEAD, LONG_VALUES, naming, objects, packed, REREAD, states, tableEnd } from "../../test/pdf/harmful";
import { concat, latin1 } from "../../test/pdf/raw-pdf";
import { pdf } from ".";

setDefaultTimeout(120_000);

/**
 * A small file can make a reader go over the same bytes again and again. Each case here has a size. With four times the size,
 * the reader may take about four times the steps, or the call ends with `TOO_LARGE`. The tests count the bytes that a parser
 * takes, also inside the library, and do not read the clock.
 */
const SIZE = 1000;
/** More than any refused file needs here. */
const MOST = 12_000_000;

let steps = 0;
let restore = () => {};
beforeAll(() => {
  const stream: unknown = Reflect.get(PDFParser.forBytesWithOptions(new Uint8Array(1)), "bytes");
  const prototype = stream && typeof stream === "object" ? Object.getPrototypeOf(stream) : undefined;
  const original: unknown = prototype && Reflect.get(prototype, "next");
  if (typeof original !== "function") throw new Error("The library reads bytes in another way.");
  Reflect.set(prototype, "next", function (this: unknown): unknown {
    steps++;
    return original.call(this);
  });
  restore = () => void Reflect.set(prototype, "next", original);
});
afterAll(() => restore());

const inspect = async (bytes: Uint8Array) => {
  steps = 0;
  const result = await pdf.inspect(bytes);
  return { code: result.ok ? "ok" : result.error.code, steps };
};

describe("the reader does not go over the same bytes again and again", () => {
  for (const [kind, make] of Object.entries(REREAD))
    test(kind, async () => {
      const [small, large] = [await inspect(make(SIZE)), await inspect(make(SIZE * 4))];
      for (const { code, steps } of [small, large])
        expect({ code, few: steps < MOST }).toEqual({ code: expect.stringMatching(/^(ok|DAMAGED|TOO_LARGE)$/), few: true });
      if (large.code !== "TOO_LARGE") expect(large.steps).toBeLessThan(small.steps * 6);
    });
  test("the same objects and old states on lines of their own are fine", async () => {
    for (const bytes of [
      states(SIZE * 4, "\n"),
      objects(SIZE * 4, (number) => `${number} 0 obj % one\n0 % two\nendobj % three\n`),
      packed(SIZE * 4, "1 %\n".repeat(SIZE * 4), 4),
    ])
      expect((await inspect(bytes)).code).toBe("ok");
  });
  test("many old states that name one table through a long row of spaces", async () => {
    const spaces = " ".repeat(300_000);
    const file = states(SIZE * 4, "\n", (index) => `/XRefStm ${String(HEAD.length + index).padStart(9, "0")}`, spaces);
    expect((await inspect(file)).code).toMatch(/^(DAMAGED|TOO_LARGE)$/);
  });
});

describe("one long value in a small file", () => {
  const plain = naming("0");
  // All functions read the file in the same way, so they take turns.
  const calls = [
    (file: Uint8Array) => pdf.inspect(file),
    (file: Uint8Array) => pdf.rotatePages(file, { degrees: 90 }),
    (file: Uint8Array) => pdf.append([plain, file]),
  ];
  for (const [index, [kind, write]] of Object.entries(LONG_VALUES).entries())
    test(kind, async () => {
      const long = naming(write(12_000_000));
      expect(long.length).toBeLessThan(4_000_000);
      expect(await calls[index % calls.length]!(long)).toMatchObject({ ok: false, error: { code: "TOO_LARGE" } });
      // Such a value is far longer than in a real document, but it is no reason to refuse the file.
      const { code } = await inspect(naming(write(300_000)));
      expect(code).toBe("ok");
    });
  test("many values that are not too long", async () => {
    const draft = new Draft("many");
    draft.page();
    for (let index = 0; index < 40; index++) draft.pdf.add(`[${"0 ".repeat(100_000)}]`);
    expect((await inspect(draft.build("", { compressed: true }))).code).toBe("TOO_LARGE");
  });
  test("a table with many rows and no objects", async () => {
    const rows = 8_000_000;
    const file = HEAD;
    const data = deflateSync(new Uint8Array(rows));
    const bytes = concat([
      latin1(
        `${file}4 0 obj\n<< /Type /XRef /W [1 0 0] /Size ${rows} /Root 1 0 R /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
      ),
      data,
      latin1(`\nendstream\nendobj${tableEnd(file.length)}`),
    ]);
    expect(bytes.length).toBeLessThan(20_000);
    expect((await inspect(bytes)).code).toBe("TOO_LARGE");
  });
  test("many old states can be cancelled", async () => {
    const control = new AbortController();
    const work = pdf.inspect(states(20_000, "\n"), { signal: control.signal });
    setTimeout(() => control.abort(), 20);
    expect(await work).toMatchObject({ ok: false, error: { code: "ABORTED" } });
  });
});
