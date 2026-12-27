import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { PDFArray, PDFContext, PDFDict } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import type { Result } from "../result";
import { type PdfAppendError, pdf } from ".";

setDefaultTimeout(60_000);

/**
 * Thousands of places in a small file can share one long list or dictionary. Going through it again for each place would keep
 * the thread busy for minutes. Each case here has 4,000 places and a shared object with 50,000 parts, so 200 million looks.
 * The test counts the looks and does not read the clock.
 */
const [PLACES, PARTS] = [4000, 50_000];
/** `source.ts` allows 20 million looks for reading, as many for writing, and 32 million values in the result. */
const MOST = 80_000_000;

let looks = 0;
const restore: (() => void)[] = [];
beforeAll(() => {
  const watch = <T extends object>(kind: { prototype: T }, methods: readonly string[], size: (target: T) => number) => {
    for (const method of methods) {
      const original: unknown = Reflect.get(kind.prototype, method);
      if (typeof original !== "function") throw new Error(`The library has no ${method}.`);
      Reflect.set(kind.prototype, method, function (this: T, ...rest: unknown[]): unknown {
        looks += size(this);
        return original.apply(this, rest);
      });
      restore.push(() => Reflect.set(kind.prototype, method, original));
    }
  };
  watch(PDFDict, ["entries", "values", "keys", "toString"], (dict: PDFDict) => {
    const inside: unknown = Reflect.get(dict, "dict");
    if (!(inside instanceof Map)) throw new Error("The library keeps the entries elsewhere.");
    return inside.size;
  });
  watch(PDFArray, ["asArray", "toString"], (list: PDFArray) => list.size());
});
afterAll(() => {
  for (const undo of restore) undo();
});

const times = (count: number, write: (index: number) => string) => Array.from({ length: count }, (_, index) => write(index)).join(" ");
const keys = () => times(PARTS, (index) => `/k${index} 0`);
const link = (action: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${action} >>`;
const links = (draft: Draft, write: (index: number) => string) =>
  draft.page({ annotations: Array.from({ length: PLACES }, (_, index) => link(write(index))) });
const attached = (draft: Draft, entries: string) => {
  draft.page();
  return `/Names << /EmbeddedFiles << /Names [${times(PLACES, (index) => `(${index}) ${draft.pdf.add(`<< /Type /Filespec /F (${index}) ${entries} >>`)} 0 R`)}] >> >>`;
};
const pages = (draft: Draft, entries: string) => {
  for (let page = 0; page < PLACES; page++) draft.page({ entries });
};

/** Builds the pages and gives the entries of the catalog. */
const CASES: Record<string, (draft: Draft) => string> = {
  "an action of links": (draft) => {
    const action = draft.pdf.add(`<< /S /URI /URI (https://example.com/) ${keys()} >>`);
    links(draft, () => `/A ${action} 0 R`);
    return "";
  },
  "an action of links with a relative address": (draft) => {
    const action = draft.pdf.add(`<< /S /URI /URI (page) ${keys()} >>`);
    links(draft, () => `/A ${action} 0 R`);
    return "/URI << /Base (https://example.com/) >>";
  },
  "the actions that follow": (draft) => {
    const next = draft.pdf.add(`[${"<< /S /Named /N /NextPage >> ".repeat(PARTS)}]`);
    links(draft, () => `/A << /S /URI /URI (https://example.com/) /Next ${next} 0 R >>`);
    return "";
  },
  "the targets of actions": (draft) => {
    const targets = draft.pdf.add(`[${"(name) ".repeat(PARTS)}]`);
    links(draft, () => `/A << /S /Hide /T ${targets} 0 R >>`);
    return "";
  },
  "a dictionary inside actions": (draft) => {
    const window = draft.pdf.add(`<< ${keys()} >>`);
    links(draft, (index) => `/A << /S /Launch /F (${index}) /Win ${window} 0 R /List [${window} 0 R] >>`);
    return "";
  },
  "the target of jumps into a file": (draft) => {
    const target = draft.pdf.add(`<< /R /C /N (0) ${keys()} >>`);
    links(draft, (index) => `/A << /S /GoToE /D [${index} /Fit] /T ${target} 0 R >>`);
    return `/Names << /EmbeddedFiles << /Names [(0) ${draft.file("0", "0")} 0 R] >> >>`;
  },
  "the view of links": (draft) => {
    const page = draft.page();
    const view = draft.pdf.add(`[${page} 0 R /XYZ ${"0 ".repeat(PARTS)}]`);
    links(draft, () => `/Dest ${view} 0 R`);
    return "";
  },
  "the versions of attached files": (draft) => {
    const stream = draft.pdf.stream("/Type /EmbeddedFile", "x");
    return attached(draft, `/EF ${draft.pdf.add(`<< /F ${stream} 0 R ${keys()} >>`)} 0 R`);
  },
  "the related parts of attached files": (draft) => {
    const stream = draft.pdf.stream("/Type /EmbeddedFile", "x");
    const related = draft.pdf.add(`[${`(x) ${stream} 0 R `.repeat(PARTS / 2)}]`);
    return attached(draft, `/EF << /F ${stream} 0 R >> /RF << /F ${related} 0 R >>`);
  },
  "the content of pages": (draft) => {
    const list = draft.pdf.add(`[${`${draft.pdf.stream("", " ")} 0 R `.repeat(PARTS)}]`);
    for (let page = 0; page < PLACES; page++) draft.page();
    for (const object of draft.pdf.objects.values())
      if (object?.body.startsWith("<< /Type /Page ")) object.body = object.body.replace(/\/Contents \d+ 0 R/, `/Contents ${list} 0 R`);
    return "";
  },
  "the pictures of pages": (draft) => {
    const group = draft.pdf.add(`<< ${keys()} >>`);
    pages(draft, "");
    for (const object of draft.pdf.objects.values())
      if (object?.body.startsWith("<< /Type /Page "))
        object.body = object.body.replace("/Resources <<", `/Resources << /XObject ${group} 0 R`);
    return "";
  },
  "private data of pages": (draft) => {
    pages(draft, `/PieceInfo ${draft.pdf.add(`<< ${keys()} >>`)} 0 R /VP ${draft.pdf.add(`[${"0 ".repeat(PARTS)}]`)} 0 R`);
    return "";
  },
  "the events of pages": (draft) => {
    pages(draft, `/AA ${draft.pdf.add(`<< /O << /S /Named /N /NextPage >> ${keys()} >>`)} 0 R`);
    return "";
  },
  "the text in front of page numbers": (draft) => {
    const lists = [0, 1].map(() => draft.pdf.add(`[${"0 ".repeat(PARTS)}]`));
    pages(draft, "");
    return `/PageLabels << /Nums [${times(PLACES, (page) => `${page} << /S /D /St ${page + 1} /P ${lists[page % 2]} 0 R >>`)}] >>`;
  },
  "the places of form fields": (draft) => {
    draft.page();
    const kids = draft.pdf.add(`[${"null ".repeat(PARTS)}]`);
    return `/AcroForm << /Fields [${times(PLACES, (index) => `${draft.pdf.add(`<< /FT /Tx /T (${index}) /Kids ${kids} 0 R >>`)} 0 R`)}] >>`;
  },
  "the content of tags": (draft) => {
    draft.page();
    const root = draft.pdf.reserve();
    const kids = draft.pdf.add(`[${"0 ".repeat(PARTS)}]`);
    const file = draft.file("tag.txt", "tag");
    const tags = times(
      PLACES,
      () => `${draft.pdf.add(`<< /Type /StructElem /S /P /P ${root} 0 R /K ${kids} 0 R /AF [${file} 0 R] >>`)} 0 R`,
    );
    draft.pdf.set(root, `<< /Type /StructTreeRoot /K [${tags}] >>`);
    return `/StructTreeRoot ${root} 0 R`;
  },
};

/** Ends with a result or a named refusal after a number of looks that has a limit. */
const run = async (label: string, work: () => Promise<Result<unknown, PdfAppendError>>) => {
  looks = 0;
  const result = await work();
  const code = result.ok ? "ok" : result.error.code;
  expect({ label, code, few: looks < MOST }).toEqual({ label, code: expect.stringMatching(/^(ok|TOO_LARGE|DAMAGED)$/), few: true });
};
const other = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();
/** The result has no form and no tags of an appended file. */
const LEFT_OUT = ["the places of form fields", "the content of tags"];
for (const [kind, build] of Object.entries(CASES))
  test(`${kind}: one long object in many places`, async () => {
    const draft = new Draft("shared");
    const bytes = draft.build(build(draft), { compressed: true });
    expect(bytes.length).toBeLessThan(1_000_000);
    await run("inspect", () => pdf.inspect(bytes));
    // Everything else goes through the same copy in all functions, and an appended file needs more steps of its own.
    if (LEFT_OUT.includes(kind)) await run("rotate", () => pdf.rotatePages(bytes, { degrees: 90 }));
    else await run("append", () => pdf.append([other, bytes]));
  });
test("a place that many links lead to is compared once", async () => {
  const long = "0 ".repeat(PARTS);
  for (const [named, holder] of [
    [true, ""],
    [true, keys()],
    [false, ""],
    [false, keys()],
  ] as const) {
    const draft = new Draft("place");
    const page = draft.page();
    const view = `[${page} 0 R /XYZ ${holder ? "" : long}]`;
    const place = `${draft.pdf.add(holder ? `<< /D ${view} ${holder} >>` : view)} 0 R`;
    links(draft, () => (named ? "/Dest (here)" : `/Dest ${place}`));
    const file = draft.build(named ? `/Names << /Dests << /Names [(here) ${place}] >> >>` : "", { compressed: true });
    looks = 0;
    const result = await pdf.rotatePages(file, { degrees: 90 });
    expect({ named, code: result.ok ? "ok" : result.error.code }).toEqual({ named, code: "ok" });
    expect(looks).toBeLessThan(PARTS * 40);
  }
});
test("the test sees each look", () => {
  const context = PDFContext.create();
  looks = 0;
  context.obj({ a: 1, b: 2 }).entries();
  context.obj([1, 2, 3]).asArray();
  expect(looks).toBe(5);
});
