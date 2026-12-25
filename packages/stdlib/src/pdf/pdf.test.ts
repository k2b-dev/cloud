import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { invoice as invoiceInput } from "../../examples/einvoice";
import {
  ACTION_PLACES,
  ACTIONS,
  bomb,
  brokenTrailers,
  damaged,
  formDefaults,
  invoice,
  LONG_LISTS,
  large,
  longList,
  manyLinks,
  markOf,
  PASSWORD,
  protectedFiles,
  readable,
  repeating,
  withAction,
  withValue,
} from "../../test/pdf/collection";
import { appending, changes, expected } from "../../test/pdf/compare";
import { latin1, RawPdf } from "../../test/pdf/raw-pdf";
import { type ReadPdf, readPdfjs } from "../../test/pdf/readers";
import { einvoice } from "../finance";
import { type PdfError, type PdfResult, pdf } from ".";
import { Pace, Source } from "./source";

// Each test runs every function on one file and reads all results with pdf.js.
setDefaultTimeout(30_000);

const data = <T>(result: PdfResult<T>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const refused = (result: PdfResult<unknown>): PdfError => {
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
};
const files = new Map(readable().map((sample) => [sample.name, sample.bytes]));
const file = (name: string) => files.get(name)!;

/** How many parts of each kind the file holds, whether a reader finds them or not. */
const frameOf = async (bytes: Uint8Array) => {
  const { source } = Source.read(bytes);
  if (!source) throw new Error("the result is protected");
  await source.load(new Pace());
  const kinds: string[] = [...source.frame.values()].map((kind) => kind.decodeText());
  for (const kind of ["Outlines", "StructTreeRoot", "DPartRoot"]) expect(kinds.filter((other) => other === kind).length).toBeLessThan(2);
  const count = (kind: string) => kinds.filter((other) => other === kind).length;
  return { Catalog: count("Catalog"), Page: count("Page") };
};

describe("every function on every file of the collection", async () => {
  const reads = new Map<string, ReadPdf>();
  for (const [name, bytes] of files) reads.set(name, await readPdfjs(bytes));
  const entry = (name: string) => ({ bytes: file(name), read: reads.get(name)! });
  for (const name of files.keys())
    for (const other of ["attachments", "form", "bookmarks-same-names", "layers"])
      test(`${name} with ${other}`, async () => {
        const before = file(name).slice();
        // The other file only matters for appending.
        const list = changes(entry(name), entry(other)).slice(0, other === "attachments" ? undefined : 2);
        for (const change of list) {
          const { bytes, notices } = await change.run();
          expect({ change: change.name, ...(await frameOf(bytes)) }).toEqual({
            change: change.name,
            Catalog: 1,
            Page: change.picks.length,
          });
          const read = await readPdfjs(bytes);
          expect({ change: change.name, ...read }).toEqual({
            change: change.name,
            ...expected(change, notices, read),
          });
        }
        expect(file(name)).toEqual(before);
      });
});

describe("forms with different values for all their fields", async () => {
  /** What a viewer needs to draw each field: from the field itself, from the levels above it, or from the form. */
  const styles = async (bytes: Uint8Array) => {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const form = document.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    const fonts = form?.lookupMaybe(PDFName.of("DR"), PDFDict)?.lookupMaybe(PDFName.of("Font"), PDFDict);
    return document.getPages().flatMap(({ node }) => {
      const field = node.lookup(PDFName.of("Annots"), PDFArray).lookup(0, PDFDict);
      const value = (key: string) => String(field.lookup(PDFName.of(key)) ?? form?.lookup(PDFName.of(key)) ?? "none");
      const [, font = "", rest] = /^\(\/(\S+)(.*)\)$/.exec(value("DA")) ?? [];
      return {
        align: value("Q").replace("none", "0"),
        rest,
        font: String(font && fonts?.lookupMaybe(PDFName.of(font), PDFDict)?.lookup(PDFName.of("BaseFont"))),
        redraws: String(form?.lookup(PDFName.of("NeedAppearances"))) === "true",
        note: !field.has(PDFName.of("FT")),
      };
    });
  };
  const forms = await Promise.all(
    formDefaults().map(async ({ name, bytes }) => ({ name, bytes, read: await readPdfjs(bytes), style: (await styles(bytes))[0]! })),
  );
  for (const one of forms)
    test(`${one.name}, with each of the others`, async () => {
      for (const two of forms) {
        const change = appending(`${one.name} + ${two.name}`, one, two);
        const { bytes, notices } = await change.run();
        const read = await readPdfjs(bytes);
        expect({ change: change.name, ...read }).toEqual({ change: change.name, ...expected(change, notices, read) });
        for (const [document, after] of (await styles(bytes)).entries()) {
          const { redraws, ...before } = [one, two][document]!.style;
          expect({ change: change.name, document, ...after }).toEqual({ change: change.name, document, ...before, redraws: after.redraws });
          const said = notices.some((notice) => notice.code === "form_look_changed" && notice.document === document);
          expect({ change: change.name, document, said }).toEqual({
            change: change.name,
            document,
            said: !after.note && after.redraws !== redraws,
          });
        }
      }
    });
  test("viewers draw all fields anew only when a field has no other look", async () => {
    const find = (name: string) => forms.find((form) => form.name === name)!.bytes;
    const run = async (...names: string[]) => {
      const { bytes, notices } = data(await pdf.append(names.map(find)));
      return {
        redraws: (await styles(bytes))[0]!.redraws,
        files: notices.flatMap(({ code, document }) => (code === "form_look_changed" ? [document] : [])),
      };
    };
    expect(await run("own values", "drawn anew")).toEqual({ redraws: false, files: [1] });
    expect(await run("own values", "drawn anew without a look")).toEqual({ redraws: true, files: [0] });
    expect(await run("drawn anew without a look", "drawn anew", "own values")).toEqual({ redraws: true, files: [2] });
    expect(await run("drawn anew", "drawn anew")).toEqual({ redraws: true, files: [] });
  });
});

describe("damaged and protected files", () => {
  const all = (bytes: Uint8Array, order = [1, 2, 3, 4, 5]) => [
    pdf.append([file("plain"), bytes]),
    pdf.append([bytes]),
    pdf.reorderPages(bytes, order),
    pdf.rotatePages(bytes, { degrees: 90 }),
  ];
  for (const { name, bytes } of damaged())
    test(name, async () => {
      const before = bytes.slice();
      const code = ["xfa-dynamic", "unknown-packing", "certificate"].includes(name) ? "UNSUPPORTED" : "DAMAGED";
      const info = await pdf.inspect(bytes);
      const order = info.ok && info.data.protection === "none" ? info.data.pages.map((page) => page.number) : undefined;
      const errors = (await Promise.all(all(bytes, order ?? (name.startsWith("older") ? [2, 1] : undefined)))).map(refused);
      expect(errors.map((error) => error.code)).toEqual(errors.map(() => code));
      expect(errors[0]!.document).toBe(1);
      if (name === "xfa-dynamic") expect(data(info)).toMatchObject({ dynamicForm: true });
      // `inspect` reads no bookmarks, page numbers, layers and pictures.
      else if (/^(bookmark|label|layer|box of)/.test(name)) expect(info.ok).toBe(true);
      else expect(refused(info).code).toBe(code);
      expect(bytes).toEqual(before);
    });
  for (const { name, bytes } of brokenTrailers())
    test(name, async () => {
      expect((await pdf.inspect(bytes)).ok).toBe(true);
      for (const result of await Promise.all(all(bytes).slice(1)))
        expect(refused(result)).toMatchObject({ code: "DAMAGED", status: 422, document: 0 });
      // The ID of an appended file is not used.
      const appended = await pdf.append([file("plain"), bytes]);
      if (name === "bad-id") expect(appended.ok).toBe(true);
      else expect(refused(appended)).toMatchObject({ code: "DAMAGED", document: 1 });
    });
  test("numbers, references and words must end where they should", async () => {
    const wrong =
      "R56|[556 500 R56]|[1 0 RR]|1 0 R5|[12-34]|1.2.3|0.-5|--5|5x|5e3|truex|nul|True|1 0 r|1.5 0 R|1 0.5 R|[1 0 Rx]|/A /B|(a) b".split(
        "|",
      );
    for (const value of wrong) expect(`${value}: ${refused(await pdf.append([withValue(value)])).code}`).toBe(`${value}: DAMAGED`);
    const right = "+5|-.5|4.|007|[1 2 3]|[3 0 R/A 3 0 R]|[true false null]|<</A 3 0 R>>|3 % 0 R\n|[1 0 2 0 3 0 R]|9007199254740993".split(
      "|",
    );
    for (const value of right) expect(`${value}: ${(await pdf.append([withValue(value)])).ok}`).toBe(`${value}: true`);
    expect(contents(data(await pdf.append([withValue("[+5 -.5 4. 007 1 0 3 0 R/A]")])).bytes)).toMatch(
      /\/Extra \[ \+5 -\.5 4\. 007 1 0 \d+ 0 R \/A \]/,
    );
  });
  test("a changed letter in the words around an object is never a silent loss", async () => {
    const accepted: string[] = [];
    const bytes = file("form-odd-again");
    const words = [
      ...Buffer.from(bytes)
        .toString("latin1")
        .matchAll(/\b(?:obj|stream|endstream|endobj)\n/g),
    ];
    expect(words.length).toBeGreaterThan(90);
    for (const { 0: word, index } of words)
      for (const [place, letter] of [
        [0, "8"],
        [0, "x"],
        [0, "/"],
        [word.length - 2, "8"],
      ] as const) {
        const changed = bytes.slice();
        changed[index + place] = letter.charCodeAt(0);
        const result = await pdf.append([changed]);
        if (result.ok) accepted.push(`${word.trim()} at ${index}: ${letter} at ${place}`);
        else expect(result.error.code).toBe("DAMAGED");
      }
    expect(accepted).toEqual([]);
  });
  test("wrong bytes give a result or a named error", async () => {
    // The same places in every run: a row of numbers that looks random.
    let seed = 1;
    const next = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const codes = new Set<string>();
    for (const name of ["form", "attachments", "bookmarks", "tagged", "signed", "plain-compressed", "notes-and-scripts"])
      for (let round = 0; round < 60; round++) {
        const bytes = file(name).slice();
        for (let i = 0; i <= round % 3; i++) bytes[next(bytes.length)] = " ()/<>[]09x\0".charCodeAt(next(12));
        for (const result of [
          await pdf.inspect(bytes),
          await pdf.append([bytes, file("plain")]),
          await pdf.rotatePages(bytes, { degrees: 90 }),
        ])
          codes.add(result.ok ? "ok" : result.error.code);
      }
    expect([...codes].filter((code) => !["ok", "DAMAGED", "UNSUPPORTED", "PASSWORD_REQUIRED"].includes(code))).toEqual([]);
    expect(codes).toContain("DAMAGED");
  });
  for (const { name, bytes, protection, pages } of protectedFiles())
    test(name, async () => {
      // pdf.js opens the file, so the protection made for the collection is a real one.
      expect((await readPdfjs(bytes, protection === "open" ? PASSWORD : undefined)).pages).toHaveLength(pages);
      const errors = (await Promise.all(all(bytes))).map(refused);
      expect(new Set(errors.map((error) => error.code))).toEqual(new Set([protection === "open" ? "PASSWORD_REQUIRED" : "RESTRICTED"]));
      const info = data(await pdf.inspect(bytes));
      if (protection === "open") expect(info).toEqual({ protection: "password" });
      else {
        expect(info).toMatchObject({ protection: "restricted", dynamicForm: false });
        if (info.protection === "password") throw new Error("unreachable");
        expect(info.pages).toHaveLength(pages);
        expect(info.attachments.map(({ name }) => name).sort()).toEqual([
          "inner.pdf",
          "list.csv",
          "memo.txt",
          "Übersicht 2026 – Größe.txt",
        ]);
      }
    });
});

describe("inspect", () => {
  test("gives the size of a page as a person sees it", async () => {
    for (const name of ["mixed-sizes", "rotated", "page-boxes", "inherited", "revised"]) {
      const info = data(await pdf.inspect(file(name)));
      if (info.protection === "password") throw new Error("unreachable");
      const read = await readPdfjs(file(name));
      expect(
        info.pages.map(({ width, height, rotation }) => ({
          width: Math.round(width * 100),
          height: Math.round(height * 100),
          rotation: Number(rotation),
        })),
      ).toEqual(
        read.pages.map(({ width, height, rotation }) => ({ width: Math.round(width * 100), height: Math.round(height * 100), rotation })),
      );
      expect(info.pages.map(({ number }) => number)).toEqual(info.pages.map((_, index) => index + 1));
    }
  });
  test("lists fields, signatures and attached files", async () => {
    expect(data(await pdf.inspect(file("form")))).toMatchObject({
      protection: "none",
      signatures: [],
      fields: [
        { name: "customer", kind: "text" },
        { name: "address.city", kind: "text" },
        { name: "address.note", kind: "text" },
        { name: "agreed", kind: "button" },
        { name: "delivery", kind: "button" },
        { name: "country", kind: "choice" },
      ],
    });
    expect(data(await pdf.inspect(file("signed")))).toMatchObject({
      signatures: ["Signature1"],
      fields: [{ name: "Signature1", kind: "signature" }],
    });
    expect(data(await pdf.inspect(file("attachments")))).toMatchObject({
      attachments: [{ name: "inner.pdf" }, { name: "list.csv" }, { name: "Übersicht 2026 – Größe.txt" }, { name: "memo.txt", page: 2 }],
    });
  });
});

describe("what the result cannot keep", () => {
  const notices = async (result: ReturnType<typeof pdf.append>) => data(await result).notices;
  test("nothing to report for plain files", async () => {
    expect(await notices(pdf.append([file("plain"), file("plain-compressed"), file("attachments")]))).toEqual([]);
    expect(await notices(pdf.rotatePages(file("attachments"), { degrees: 90 }))).toEqual([]);
  });
  test("signatures, in every function", async () => {
    const signed = file("signed");
    const notice = { code: "signature_invalidated", document: 0, field: "Signature1" } as const;
    expect(await notices(pdf.append([signed, file("plain")]))).toEqual([notice]);
    expect(await notices(pdf.append([file("plain"), signed]))).toEqual([{ ...notice, document: 1 }]);
    expect(await notices(pdf.rotatePages(signed, { degrees: 90 }))).toEqual([notice]);
    expect(await notices(pdf.reorderPages(signed, [2, 1]))).toEqual([notice]);
    expect(await notices(pdf.rotatePages(file("certified"), { degrees: 90 }))).toEqual([
      notice,
      { code: "document_entry_removed", document: 0, entry: "Perms" },
    ]);
  });
  test("fields with the same name keep both values under two names", async () => {
    const result = data(await pdf.append([file("form"), file("form-same-names"), file("form")]));
    expect(result.notices.filter((notice) => notice.document === 1)).toEqual(
      ["customer", "address", "agreed", "delivery", "country"].map((field) => ({
        code: "form_field_renamed",
        document: 1,
        field,
        renamedTo: `${field}_2`,
      })),
    );
    expect((await readPdfjs(result.bytes)).fields).toMatchObject({
      customer: ["Ada", "Ada"],
      customer_2: ["Grace", "Grace"],
      customer_3: ["Ada", "Ada"],
      "address_2.city": ["Grace city"],
    });
    // Both files call another font "Helv". The second one gets a new name wherever a field looks it up.
    const text = contents(result.bytes).replace(/\s+/g, " ");
    expect(text).toMatch(
      /\/T <[0-9A-F]+> \/V \(Austria\)[^/]*\/Opt \[[^\]]*\] \/DA \(\/Helv_2 10 Tf 0 g\) \/DR << \/Font << \/Helv_2 \d+ 0 R >>/,
    );
  });
  for (const type of ["/Type /Page", ""])
    test(`bookmarks, links and places of a page that was taken out before${type ? "" : " and does not say what it is"}`, async () => {
      const draft = new RawPdf();
      const [catalog, tree, outlines, one, two] = [1, 2, 3, 4, 5].map(() => draft.reserve()) as [number, number, number, number, number];
      const old = draft.add(`<< ${type} /Parent ${tree} 0 R /MediaBox [0 0 9 9] /Contents ${draft.stream("", `(${markOf(9)}) Tj`)} 0 R >>`);
      const links = [old, two].map((page) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [${page} 0 R /Fit] >>`);
      draft.set(one, `<< /Type /Page /Parent ${tree} 0 R /Annots [${links.join(" ")}] >>`);
      draft.set(two, `<< /Type /Page /Parent ${tree} 0 R >>`);
      const [first, second] = [draft.reserve(), draft.reserve()];
      draft.set(first, `<< /Title (old) /Parent ${outlines} 0 R /Dest (old) /Next ${second} 0 R >>`);
      draft.set(second, `<< /Title (two) /Parent ${outlines} 0 R /Dest (two) /Prev ${first} 0 R >>`);
      draft.set(outlines, `<< /Type /Outlines /First ${first} 0 R /Last ${second} 0 R /Count 2 >>`);
      draft.set(tree, `<< /Type /Pages /Count 2 /Kids [${one} 0 R ${two} 0 R] /MediaBox [0 0 99 99] >>`);
      draft.set(
        catalog,
        `<< /Type /Catalog /Pages ${tree} 0 R /Outlines ${outlines} 0 R /Names << /Dests << /Names [(old) [${old} 0 R /Fit] (two) [${two} 0 R /Fit]] >> >> >>`,
      );
      const { bytes, notices } = data(await pdf.rotatePages(draft.build(catalog), { degrees: 90 }));
      expect(notices).toEqual([
        { code: "bookmarks_removed", document: 0, count: 1 },
        { code: "destinations_removed", document: 0, count: 1 },
        { code: "links_removed", document: 0, count: 1 },
      ]);
      const read = await readPdfjs(bytes);
      expect(read.bookmarks).toEqual(["0 two -> 2"]);
      expect(read.pages[0]!.annotations.map(({ target }) => target)).toEqual([undefined, 2]);
      expect(contents(bytes)).not.toContain(markOf(9));
    });
  test("a file of several pages", async () => {
    expect(data(await pdf.inspect(file("page-files")))).toMatchObject({
      attachments: [
        { name: "shared.txt", page: 1 },
        { name: "shared.txt", page: 2 },
        { name: "alone.txt", page: 3 },
      ],
    });
  });
  test("a file that a comment shows belongs to its page, although the document lists it", async () => {
    const listed = file("page-files-listed");
    const marks = [1, 2, 3].map((page) => `${markOf(page)}.txt`);
    expect(data(await pdf.inspect(listed))).toMatchObject({
      attachments: [
        { name: "document.txt" },
        { name: marks[0], page: 1 },
        { name: "two pages.txt", page: 1 },
        { name: marks[1], page: 2 },
        { name: marks[2], page: 3 },
        { name: "two pages.txt", page: 3 },
      ],
    });
    expect(await notices(pdf.append([file("plain"), listed]))).toEqual([
      { code: "tags_removed", document: 1 },
      { code: "metadata_removed", document: 1 },
    ]);
  });
  for (const [kind, action] of Object.entries(ACTIONS))
    test(`an action and its target: ${kind}`, async () => {
      // Tags, articles and mailings of an appended file go, and with them what names one. So does what could find a movie
      // of another file by its title, and what nobody knows. Everything else stays.
      const lost = ["GoTo with a tag", "Thread", "GoToDp", "Movie with a title", "a kind that nobody knows"].includes(kind);
      for (const place of ACTION_PLACES) {
        const bytes = withAction(action, place);
        const appended = data(await pdf.append([file("plain"), bytes]));
        const said = appended.notices.filter(({ code }) => code === "links_removed" || code === "bookmarks_removed");
        // The events and the start of an appended document go with a notice of their own.
        const events = place === "events of the document" || place === "start of the document";
        expect({ place, said }).toEqual({
          place,
          said: lost && !events ? [{ code: place === "bookmark" ? "bookmarks_removed" : "links_removed", document: 1, count: 1 }] : [],
        });
        // What comes before the action still works.
        if (place.startsWith("next")) expect(contents(appended.bytes)).toContain("https://example.com");
        expect({ place, notices: data(await pdf.rotatePages(bytes, { degrees: 90 })).notices }).toEqual({ place, notices: [] });
      }
    });
  test("an action with several targets keeps those that are left", async () => {
    const run = async (action: Parameters<typeof withAction>[0]) => {
      const { bytes, notices } = data(await pdf.append([file("plain"), withAction(action, "link")]));
      return { text: contents(bytes), count: notices.flatMap((notice) => (notice.code === "links_removed" ? [notice.count] : []))[0] ?? 0 };
    };
    const both = await run(({ tag, comment }) => `/S /Rendition /What [${tag} 0 R ${comment} 0 R]`);
    expect(both.count).toBe(1);
    expect(both.text).toMatch(/\/S \/Rendition\s*\/What \[ \d+ 0 R \]/);
    // What a lost action starts afterwards still runs.
    const chain = await run(({ tag }) => `/S /GoTo /SD [${tag} 0 R /Fit] /Next << /S /URI /URI (https://example.org) >>`);
    expect(chain.count).toBe(1);
    expect(chain.text).toContain("https://example.org");
    expect(chain.text).not.toContain("/SD");
  });
  test("a name that leads nowhere does not find a place in another file", async () => {
    const { bytes, notices } = data(await pdf.append([file("bookmarks"), file("page-files")]));
    expect(notices).toEqual([{ code: "metadata_removed", document: 1 }]);
    const read = await readPdfjs(bytes);
    expect(read.bookmarks.at(-1)).toBe("0 leads nowhere -> undefined");
    expect(read.pages[4]!.annotations[0]!.target).toBeUndefined();
    expect(contents(bytes)).toContain("/Tabs /R");
  });
  test("one new name for a name that a file uses twice, also for a field that the form does not list", async () => {
    const { bytes, notices } = data(await pdf.append([file("form-odd"), file("form-odd-again")]));
    expect(notices).toEqual(
      ["same", "hour", "shared", "choice", "both", "base", "twin", "loose"].map((field) => ({
        code: "form_field_renamed",
        document: 1,
        field,
        renamedTo: `${field}_2`,
      })),
    );
    const read = await readPdfjs(bytes);
    expect(read.pages.map((page) => page.annotations.map((annotation) => annotation.field))).toEqual([
      ["same", "", "shared", "loose", "choice", "base"],
      ["same", "hour.00", "shared", "choice", "both.same", "base.below", "twin.twin"],
      ["same_2", "", "shared_2", "loose_2", "choice_2", "base_2"],
      ["same_2", "hour_2.00", "shared_2", "choice_2", "both_2.same", "base_2.below", "twin_2.twin"],
    ]);
  });
  test("one full name that two files build in different ways", async () => {
    const [dot, level] = [file("field-with-dot"), file("field-with-level")];
    const notice = { code: "form_field_renamed", document: 1, field: "address", renamedTo: "address_2" } as const;
    for (const [list, values] of [
      [[dot, level], { "address.city": "Flat", "address_2.city": "Nested" }],
      [[level, dot], { "address.city": "Nested", "address_2.city": "Flat" }],
    ] as const) {
      const { bytes, notices } = data(await pdf.append(list));
      expect(notices).toEqual([notice]);
      const { fields, pages } = await readPdfjs(bytes);
      expect(Object.fromEntries(Object.entries(fields).map(([name, [first]]) => [name, String(first)]))).toEqual(values);
      expect(pages.map((page) => page.annotations.find(({ field }) => field)?.field)).toEqual([
        "address.city",
        undefined,
        "address_2.city",
        undefined,
      ]);
      // The buttons of the second file still mean its own field.
      for (const key of ["/Fields \\[ ", "/T "]) expect(contents(bytes)).toMatch(new RegExp(`${key}${hexText("address_2.city")}`));
    }
  });
  test("a field that only a page shows", async () => {
    const [listed, unlisted] = [file("form"), file("field-unlisted")];
    const notice = { code: "form_field_renamed", document: 1, field: "customer", renamedTo: "customer_2" } as const;
    expect(await notices(pdf.append([listed, unlisted]))).toEqual([notice]);
    expect(await notices(pdf.append([unlisted, unlisted]))).toEqual([notice]);
    expect(data(await pdf.inspect(unlisted))).toMatchObject({ fields: [{ name: "customer", kind: "text" }] });
    const signature = { code: "signature_invalidated", document: 0, field: "Signature1" } as const;
    expect(data(await pdf.inspect(file("signed-unlisted")))).toMatchObject({ signatures: ["Signature1"] });
    expect(await notices(pdf.rotatePages(file("signed-unlisted"), { degrees: 90 }))).toEqual([signature]);
  });
  test("the author of a comment is no field name", async () => {
    const comments = file("notes-and-scripts");
    const { bytes, notices } = data(await pdf.append([comments, comments]));
    expect(notices.map(({ code }) => code)).not.toContain("form_field_renamed");
    expect(contents(bytes).match(/\/T \(Example Author\)/g)).toHaveLength(2);
    expect(data(await pdf.inspect(comments))).toMatchObject({ fields: [] });
  });
  test("links into attached files find the file of their own document", async () => {
    const [one, two] = [file("file-links"), file("file-links-same-names")];
    const both = data(await pdf.append([one, two]));
    expect(both.notices).toEqual([]);
    const targets = (result: Uint8Array) =>
      [...contents(result).matchAll(/\/R \/C\s*\/[NP] (\([^)]*\)|<[^>]*>|\d+)/g)].map((match) => match[1]!).sort();
    expect(targets(both.bytes)).toEqual(["(data.csv)", "1", "3", hexText("data.csv (2)")].sort());
    expect((await readPdfjs(both.bytes)).attachments).toHaveLength(2);
    expect(targets(data(await pdf.reorderPages(one, [2, 1])).bytes)).toEqual(["(data.csv)", "0"]);
  });
  test("one name in different encodings", async () => {
    const [utf8, utf16, language] = [file("names-utf8"), file("names-utf16"), file("names-with-language")];
    for (const bytes of [utf8, utf16, language]) {
      const info = data(await pdf.inspect(bytes));
      expect(info).toMatchObject({ fields: [{ name: "Größe", kind: "text" }], attachments: [{ name: "Übersicht.txt" }] });
      const read = await readPdfjs(bytes);
      expect(Object.keys(read.fields)).toEqual(["Größe"]);
      // pdf.js leaves the mark of the language in the name of a file.
      expect(read.attachments[0]).toContain("Übersicht.txt: ");
    }
    const { bytes, notices } = data(await pdf.append([utf8, utf16, language]));
    expect(notices).toEqual([
      ...[1, 2].map((document) => ({
        code: "form_field_renamed" as const,
        document,
        field: "Größe",
        renamedTo: `Größe_${document + 1}`,
      })),
      ...[1, 2].map((document) => ({ code: "destinations_removed" as const, document, count: 1 })),
    ]);
    const read = await readPdfjs(bytes);
    expect(Object.entries(read.fields).map(([name, [value]]) => [name, value])).toEqual([
      ["Größe", "eins"],
      ["Größe_2", "zwei"],
      ["Größe_3", "drei"],
    ]);
    expect(read.bookmarks).toEqual(["0 Maße -> 1", "0 Maße -> 2", "0 Maße -> 3"]);
    expect(read.attachments).toHaveLength(3);
  });
  test("files and fields that hang on something of a page", async () => {
    const mark = (page: number, kinds: readonly string[], end = "") => kinds.map((kind) => `${markOf(page)}${kind}${end}`);
    const kinds = ["page", "picture", "comment", "media", "tag"];
    const info = data(await pdf.inspect(file("marked")));
    if (info.protection === "password") throw new Error("unreachable");
    expect(info.attachments.map(({ name, page }) => `${name} ${page}`).sort()).toEqual(
      [1, 2, 3].flatMap((page) => kinds.map((kind) => `${markOf(page)}-${kind}.txt ${page}`)).sort(),
    );
    expect(info.fields.map(({ name }) => name)).toEqual([1, 2, 3].flatMap((page) => mark(page, [" field", " signature"])));
    expect(info.signatures).toEqual([1, 2, 3].map((page) => `${markOf(page)} signature`));
    // The tags of an appended file go, and the file that hangs on one goes with them.
    // In the second file a signature names the catalog, so everything is within reach.
    for (const name of ["marked", "tangled"])
      expect(await notices(pdf.append([file("plain"), file(name)]))).toContainEqual({
        code: "attachments_removed",
        document: 1,
        files: [1, 2, 3].map((page) => `${markOf(page)}-tag.txt`),
      });
  });
  test("tags, scripts and data about an appended file", async () => {
    expect(await notices(pdf.append([file("plain"), file("tagged")]))).toEqual([
      { code: "tags_removed", document: 1 },
      { code: "document_entry_removed", document: 1, entry: "Lang" },
      { code: "document_entry_removed", document: 1, entry: "ViewerPreferences" },
    ]);
    expect(await notices(pdf.append([file("plain"), file("notes-and-scripts")]))).toEqual([
      { code: "metadata_removed", document: 1 },
      { code: "document_entry_removed", document: 1, entry: "OpenAction" },
      { code: "document_entry_removed", document: 1, entry: "AA" },
      { code: "document_entry_removed", document: 1, entry: "Names.JavaScript" },
      // The page has a script of its own.
      { code: "document_entry_shared", document: 1, entry: "JavaScript" },
    ]);
    expect(await notices(pdf.reorderPages(file("tagged"), [3, 1, 2]))).toEqual([{ code: "reading_order_unchanged", document: 0 }]);
    expect(await notices(pdf.rotatePages(file("xfa-static"), { degrees: 90 }))).toEqual([{ code: "xfa_removed", document: 0 }]);
  });
  test("electronic invoices", async () => {
    const one = invoice("invoice", "<a/>");
    expect(await notices(pdf.append([one, file("plain")]))).toEqual([{ code: "standard_unverified", document: 0, standard: "PDF/A-3B" }]);
    const both = data(await pdf.append([file("plain"), one, one]));
    expect(both.notices).toContainEqual({ code: "multiple_invoices", document: 1, files: ["factur-x.xml", "factur-x.xml"] });
    expect((await readPdfjs(both.bytes)).attachments).toHaveLength(2);
    expect(await notices(pdf.append([file("page-files"), file("plain")]))).toEqual([
      { code: "standard_unverified", document: 0, standard: "PDF/UA-1" },
    ]);
  });
});

test("an electronic invoice stays readable for programs after every function", async () => {
  const xml = einvoice.serialize(invoiceInput, { format: "zugferd-2.5-en16931" });
  if (!xml.ok) throw new Error("the example invoice is not valid");
  const bytes = invoice("invoice", xml.data.xml);
  const results = [
    data(await pdf.append([bytes, file("attachments")])),
    data(await pdf.append([file("form"), bytes])),
    data(await pdf.reorderPages(bytes, [2, 1])),
    data(await pdf.rotatePages(bytes, { degrees: 90 })),
  ];
  for (const result of results) {
    const parsed = await einvoice.parsePdf(result.bytes);
    expect(parsed.ok && parsed.data.invoice.number).toBe(invoiceInput.number);
  }
});

const hexText = (text: string) => `<FEFF${Buffer.from(text, "utf16le").swap16().toString("hex").toUpperCase()}>`;
/** Everything that the file holds, unpacked. */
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
test("an object that names the whole document brings no second one", async () => {
  const { bytes, notices } = data(await pdf.rotatePages(file("tangled"), { degrees: 90 }));
  // Only what the private entries say about single parts of the old bookmarks and lists of names has no counterpart.
  expect(notices.filter(({ code }) => code !== "signature_invalidated")).toEqual([
    { code: "document_entry_removed", document: 0, entry: "Outlines" },
    { code: "document_entry_removed", document: 0, entry: "Names" },
  ]);
  const text = contents(bytes);
  for (const kept of ["/Unlisted", "/ParentTree", "var kept = 1;", "/Threads", "/DPartRoot", ...[1, 2, 3].map(markOf)])
    expect(text).toContain(kept);
  // This page was taken out of the file before.
  expect(text).not.toContain(markOf(9));
});
test("a list of pictures that all pages share stays whole", async () => {
  const text = contents(data(await pdf.rotatePages(file("shared-list"), { degrees: 90 })).bytes);
  for (let picture = 1; picture <= 9; picture++) expect(text).toContain(markOf(picture));
});

test("the same call gives the same bytes", async () => {
  const [one, two] = [await pdf.append([file("form"), file("bookmarks")]), await pdf.append([file("form"), file("bookmarks")])];
  expect(data(one).bytes).toEqual(data(two).bytes);
});

describe("limits, page numbers and cancelling", () => {
  test("limits", async () => {
    const plain = file("plain");
    expect(refused(await pdf.append([plain, plain], { maxBytes: plain.length * 2 - 1 })).code).toBe("TOO_LARGE");
    expect((await pdf.append([plain, plain], { maxBytes: plain.length * 2 })).ok).toBe(true);
    expect(refused(await pdf.append([plain, plain], { maxPages: 9 }))).toMatchObject({ code: "TOO_MANY_PAGES", document: 1 });
    expect((await pdf.append([plain, plain], { maxPages: 10 })).ok).toBe(true);
    expect(refused(await pdf.inspect(plain, { maxPages: 4 })).code).toBe("TOO_MANY_PAGES");
    expect(refused(await pdf.inspect(plain, { maxPages: 0 })).code).toBe("INVALID_INPUT");
  });
  test("a small file that unpacks to 140 MB", async () => {
    for (const protect of [false, true]) {
      const bytes = bomb(protect);
      expect(bytes.length).toBeLessThan(1024 * 1024);
      expect(refused(await pdf.inspect(bytes)).code).toBe("TOO_LARGE");
    }
  });
  test("90,000 packed objects", async () => {
    // Every step must grow with the number of objects. When one grew with its square, this took minutes.
    const result = data(await pdf.rotatePages(manyLinks(90_000), { degrees: 90 }));
    expect(result.notices).toEqual([]);
    expect(contents(result.bytes).split("https://example.com/")).toHaveLength(90_001);
  });
  for (const kind of LONG_LISTS)
    test(`many ${kind}: the time grows with their number, and the work can be cancelled`, async () => {
      const work = async (count: number) => {
        const bytes = longList(kind, count);
        const start = performance.now();
        const info = data(await pdf.inspect(bytes));
        const { notices } = data(await pdf.append([bytes, bytes]));
        return { bytes, time: performance.now() - start, info, notices };
      };
      const small = await work(2000);
      const large = await work(8000);
      // Four times as many. With the square of the number it would be sixteen times as long.
      expect(large.time).toBeLessThan(small.time * 8 + 1500);
      const control = new AbortController();
      const cancelled = pdf.append([large.bytes, large.bytes], { signal: control.signal });
      setTimeout(() => control.abort(), large.time / 20);
      expect(refused(await cancelled).code).toBe("ABORTED");
    });
  test("a field below 15,000 levels", async () => {
    expect(refused(await pdf.inspect(longList("levels", 1000, 15_000)))).toMatchObject({ code: "DAMAGED" });
  });
  for (const { name, bytes } of repeating())
    test(name, async () => {
      expect(bytes.length).toBeLessThan(400_000);
      expect(refused(await pdf.inspect(bytes))).toMatchObject({ code: "TOO_LARGE" });
      expect(refused(await pdf.rotatePages(bytes, { degrees: 90 }))).toMatchObject({ code: "TOO_LARGE", document: 0 });
    });
  test("impossible calls", async () => {
    const plain = file("plain");
    const calls = [
      pdf.append([]),
      ...[[], [0, 1, 2, 3, 4], [2, 3, 4, 5, 6], [1.5, 2, 3, 4, 5], [1, 1, 2, 3, 4], [1, 2, 3, 4]].flatMap((pages) => [
        pdf.reorderPages(plain, pages),
        ...(pages.length === 4 ? [] : [pdf.rotatePages(plain, { degrees: 90, pages })]),
      ]),
      pdf.rotatePages(plain, { degrees: 45 as 90 }),
    ];
    for (const call of calls) expect(refused(await call).code).toBe("INVALID_INPUT");
  });
  test("cancelling before and during the work", async () => {
    const { bytes } = large();
    expect(refused(await pdf.inspect(bytes, { signal: AbortSignal.abort() })).code).toBe("ABORTED");
    const control = new AbortController();
    const work = pdf.append([bytes, bytes], { signal: control.signal });
    setTimeout(() => control.abort(), 5);
    expect(refused(await work).code).toBe("ABORTED");
  });
  test("500 pages", async () => {
    const { bytes } = large();
    const result = data(await pdf.append([bytes, file("bookmarks")]));
    const read = await readPdfjs(result.bytes);
    expect(read.pages).toHaveLength(504);
    expect(read.pages[499]!.text).toBe("large page 500");
    expect(read.bookmarks[0]).toBe("0 book one -> 501");
  });
});

test("reads bytes in front of the header and a Node buffer", async () => {
  const moved = new Uint8Array([...latin1("junk in front\n"), ...file("plain")]);
  expect((await readPdfjs(data(await pdf.reorderPages(moved, [2, 1, 3, 4, 5])).bytes)).pages[0]!.text).toBe("plain page 2");
  const form = Buffer.from(file("form"));
  expect((await readPdfjs(data(await pdf.reorderPages(form, [2, 1, 3])).bytes)).pages[0]!.text).toBe("form page 2");
});
