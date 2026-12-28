import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { markOf } from "../../test/pdf/collection";
import { ODD } from "../../test/pdf/odd";
import { FORMS, fileFor, placesOf } from "../../test/pdf/table";
import { compareObjects } from "../../test/pdf/walk";
import { pdf } from ".";
import { ALL } from "./grammar";

setDefaultTimeout(120_000);

/**
 * The error class: something in the file has another form than the standard asks for, the code does not see it, and a result has
 * something of a page that is left out, or lacks something without a word.
 */

const contents = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  let all = text;
  for (const { index } of text.matchAll(/stream\r?\n/g)) {
    try {
      all += inflateSync(bytes.subarray(text.indexOf("\n", index) + 1)).toString("latin1");
    } catch {
      // not packed
    }
  }
  return all;
};

describe("a file that writes something in an unusual way", () => {
  for (const [kind, make] of Object.entries(ODD))
    test(kind, async () => {
      const { bytes, pages, expected, has = [], lacks = [] } = make();
      const result = await pdf.extractPages(bytes, pages);
      if (expected === "UNSUPPORTED") expect(result).toMatchObject({ ok: false, error: { code: "UNSUPPORTED", status: 422 } });
      else {
        if (!result.ok) throw new Error(result.error.message);
        expect(result.data.notices).toEqual([...expected] as typeof result.data.notices);
        const written = contents(result.data.bytes);
        for (const text of has) expect(written).toContain(text);
        for (const text of lacks) expect(written).not.toContain(text);
        const picks = pages.map((page) => page - 1);
        expect(await compareObjects(bytes, result.data.bytes, picks, result.data.notices)).toEqual([]);
      }
      // With all its pages, nothing can belong to another file, so nobody has to refuse it.
      const info = await pdf.inspect(bytes);
      if (!info.ok || info.data.protection === "password") throw new Error("The file does not open.");
      const order = info.data.pages.map(({ number }) => number).reverse();
      for (const [all, picks] of [
        [await pdf.reorderPages(bytes, order), order.map((page) => page - 1)],
        [await pdf.rotatePages(bytes, { degrees: 90 }), order.toReversed().map((page) => page - 1)],
      ] as const) {
        // A result with all pages has the tree as well, so there it must be one.
        if (!all.ok && kind.endsWith("in the place of the tree")) continue;
        if (!all.ok) throw new Error(all.error.message);
        // Such an object has two numbers, so the result has it twice.
        if (kind.includes("two references")) continue;
        expect(await compareObjects(bytes, all.data.bytes, picks, all.data.notices)).toEqual([]);
      }
    });
});

/** Without another entry beside them, these make no sense, so the file is refused. */
const ALONE = ["outlines.Last", "bookmark.Last", "bookmark.Prev", "stream.F", "pattern.F"];

describe("every entry that leads to an object is kept, named or refused, whatever form its value has", () => {
  const places = placesOf(ALL);
  test("the table is long", () => expect(places.length).toBeGreaterThan(250));
  for (const form of FORMS)
    test(form, async () => {
      const wrong: string[] = [];
      let kept = 0;
      for (const place of places) {
        const bytes = fileFor(ALL, place, form);
        const label = `${place.role}.${place.key}`;
        const result = await pdf.extractPages(bytes, [1]);
        if (!result.ok) {
          if ((form === "usual" && !ALONE.includes(label)) || !["DAMAGED", "UNSUPPORTED"].includes(result.error.code))
            wrong.push(`${label}: ${result.error.message}`);
          continue;
        }
        const { bytes: written, notices } = result.data;
        const text = contents(written);
        if (text.includes(markOf(2)) || text.includes("20260702")) wrong.push(`${label}: has something of page 2`);
        const stays = text.includes(markOf(1)) || text.includes("20260701");
        if (stays) kept++;
        // The end of a list without a beginning.
        else if (notices.length === 0 && !ALONE.includes(label)) wrong.push(`${label}: is gone without a notice`);
        for (const problem of await compareObjects(bytes, written, [0], notices)) wrong.push(`${label}: ${problem}`);
      }
      expect(wrong).toEqual([]);
      if (form === "usual") expect(kept).toBeGreaterThan(200);
    });
});
