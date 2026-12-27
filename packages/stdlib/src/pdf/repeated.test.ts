import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { pdf } from ".";

setDefaultTimeout(120_000);

/**
 * A small file can hold one long value and use it in thousands of places. Each function must then end with a small result or
 * with `TOO_LARGE`. The tests count the letters that are decoded and the size of the result, and do not read the clock.
 */
const [PLACES, LONG] = [1000, 50_000];
/** Each long value is decoded a few times, whatever the number of its places is. */
const MOST_LETTERS = 5_000_000;
/** The limit is 32 MiB and twice the size of the file with what it unpacks to. */
const MOST_BYTES = 40_000_000;

let letters = 0;
const restore: (() => void)[] = [];
beforeAll(() => {
  for (const { prototype } of [PDFName, PDFString, PDFHexString])
    for (const method of ["asBytes", "decodeText"]) {
      const original: unknown = Reflect.get(prototype, method);
      if (typeof original !== "function") throw new Error(`The library has no ${method}.`);
      Reflect.set(prototype, method, function (this: PDFName | PDFString | PDFHexString): unknown {
        letters += this.asString().length;
        return original.call(this);
      });
      restore.push(() => Reflect.set(prototype, method, original));
    }
});
afterAll(() => {
  for (const undo of restore) undo();
});

const times = (count: number, write: (index: number) => string) => Array.from({ length: count }, (_, index) => write(index)).join(" ");
const long = "a".repeat(LONG);
const VALUES: Record<string, (draft: Draft) => string> = {
  "a name": () => `/${long}`,
  "a text": () => `(${long})`,
  "a text in hexadecimal": () => `<${"61".repeat(LONG)}>`,
  "a number": () => `0.${"0".repeat(LONG)}1`,
  "a list": () => `[${"0 ".repeat(LONG)}]`,
  "a list of references": (draft) => `[${`${draft.font} 0 R `.repeat(LONG / 4)}]`,
  "a list of empty lists": () => `[${"[]".repeat(LONG / 2)}]`,
  "a dictionary": () => `<< ${times(LONG / 10, (index) => `/k${index} 0`)} >>`,
  "a long key": () => `<< /${long} 0 >>`,
  "packed data": (draft) => `${draft.pdf.stream("", " ".repeat(LONG), true)} 0 R`,
  "a list of attached files": (draft) => `[${times(LONG / 25, (index) => `${draft.file(`${index}`, "x")} 0 R`)}]`,
  "an attached file with a long name": (draft) => `[${draft.file(long, "x")} 0 R]`,
};

/** Puts the value in many places and gives the entries of the catalog. `value` is written out, `shared` refers to it. */
type Places = (draft: Draft, value: string, shared: string) => string;
const links = (draft: Draft, write: (index: number) => string) =>
  draft.page({
    annotations: Array.from({ length: PLACES }, (_, index) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${write(index)} >>`),
  });
/** One page that the page tree names many times. */
const samePage =
  (count: number, entries: (value: string) => string): Places =>
  (draft, value) => {
    const page = draft.page({ entries: entries(value) });
    while (draft.pages.length < count) draft.pages.push(page);
    return "";
  };
const PLACE_KINDS: Record<string, Places> = {
  "a page that stands in many places": samePage(PLACES, (value) => `/AF ${value}`),
  "an entry that nobody knows, on such a page": samePage(PLACES, (value) => `/Unknown ${value}`),
  // The most that a file may have.
  "a page that stands in 100 places": samePage(100, (value) => `/AF ${value}`),
  "many pages": (draft, _, shared) => {
    for (let page = 0; page < PLACES; page++) draft.page({ entries: `/AF ${shared} /PieceInfo ${shared} /Unknown ${shared}` });
    return "";
  },
  "links to one place": (draft, value) => {
    const page = draft.pdf.reserve();
    links(draft, () => "/Dest (here)");
    draft.page({}, page);
    return `/Names << /Dests << /Names [(here) [${page} 0 R /XYZ 0 ${value} 0]] >> >>`;
  },
  "links to one place of the old list": (draft, value) => {
    const page = draft.pdf.reserve();
    links(draft, () => "/A << /S /GoTo /D /here >>");
    draft.page({}, page);
    return `/Dests << /here << /D [${page} 0 R /XYZ 0 ${value} 0] >> >>`;
  },
  "bookmarks to one place": (draft, value, shared) => {
    const page = draft.page();
    const root = draft.pdf.reserve();
    const items = Array.from({ length: PLACES }, () => draft.pdf.reserve());
    for (const [index, item] of items.entries()) {
      const [before, after] = [items[index - 1], items[index + 1]];
      const chain = `${before ? `/Prev ${before} 0 R` : ""} ${after ? `/Next ${after} 0 R` : ""}`;
      draft.pdf.set(item, `<< /Title (${index}) /Parent ${root} 0 R /Dest (here) /C ${shared} ${chain} >>`);
    }
    draft.pdf.set(root, `<< /First ${items[0]} 0 R /Last ${items.at(-1)} 0 R /Count ${PLACES} >>`);
    return `/Outlines ${root} 0 R /Names << /Dests << /Names [(here) [${page} 0 R /XYZ 0 ${value} 0]] >> >>`;
  },
  comments: (draft, _, shared) => {
    links(draft, () => `/Contents ${shared} /NM ${shared} /AF ${shared}`);
    return "";
  },
  "one comment in many places": (draft, value) => {
    const comment = draft.pdf.add(`<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /Contents ${value} /AF ${value} >>`);
    draft.page({ annotations: Array.from({ length: PLACES }, () => `${comment} 0 R`) });
    return "";
  },
  "attached files": (draft, _, shared) => {
    draft.page();
    const stream = draft.pdf.stream("/Type /EmbeddedFile", "x");
    const file = (index: number) =>
      draft.pdf.add(`<< /Type /Filespec /F (${index}) /UF ${shared} /Desc ${shared} /AF ${shared} /EF << /F ${stream} 0 R >> >>`);
    return `/Names << /EmbeddedFiles << /Names [${times(PLACES, (index) => `(${index}) ${file(index)} 0 R`)}] >> >>`;
  },
  "page labels": (draft, _, shared) => {
    for (let page = 0; page < PLACES; page++) draft.page();
    return `/PageLabels << /Nums [${times(PLACES, (page) => `${page} << /S /${page % 2 ? "D" : "r"} /P ${shared} /St 5 >>`)}] >>`;
  },
};

const other = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();

for (const [row, [places, put]] of Object.entries(PLACE_KINDS).entries())
  describe(places, () => {
    for (const [column, [kind, write]] of Object.entries(VALUES).entries())
      test(kind, async () => {
        const draft = new Draft("repeated");
        const value = write(draft);
        const bytes = draft.build(put(draft, value, `${draft.pdf.add(value.endsWith(" 0 R") ? `[${value}]` : value)} 0 R`), {
          compressed: true,
        });
        expect(bytes.length).toBeLessThan(1_000_000);
        const count = draft.pages.length;
        const order = Array.from({ length: count }, (_, index) => count - index);
        // They take turns like the colors of a chessboard, so each place and each value meets all of them.
        const calls = {
          inspect: () => pdf.inspect(bytes),
          ...((row + column) % 2
            ? { rotatePages: () => pdf.rotatePages(bytes, { degrees: 90 }), "append in front": () => pdf.append([bytes, other]) }
            : { reorderPages: () => pdf.reorderPages(bytes, order), "append behind": () => pdf.append([other, bytes]) }),
        };
        const wrong: Record<string, string> = {};
        for (const [call, run] of Object.entries(calls)) {
          letters = 0;
          const result = await run();
          const code = result.ok ? "ok" : result.error.code;
          // A value that cannot stand in a place may be damage.
          if (!["ok", "TOO_LARGE", "DAMAGED"].includes(code)) wrong[call] = code;
          if (letters > MOST_LETTERS) wrong[call] = `${code}, ${letters} letters decoded`;
          if (!result.ok) continue;
          let size = 0;
          // The texts of the answer count as well, as often as they stand in it.
          const add = (part: unknown) => {
            if (part instanceof Uint8Array || typeof part === "string") size += part.length;
            else if (part && typeof part === "object") for (const inside of Object.values(part)) add(inside);
            size += 8;
          };
          add(result.data);
          if (size > MOST_BYTES) wrong[call] = `a result of ${size}`;
        }
        expect(wrong).toEqual({});
      });
  });
