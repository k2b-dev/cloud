import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { deflateSync, inflateSync } from "node:zlib";
import { invoice as invoiceInput } from "../../examples/einvoice";
import {
  ACTION_PLACES,
  ACTIONS,
  bomb,
  brokenTrailers,
  comments,
  Draft,
  damaged,
  encodedNames,
  invoice,
  invoiceXmp,
  LONG_LISTS,
  large,
  longList,
  manyLinks,
  markOf,
  PARTNERS,
  PASSWORD,
  protectedFiles,
  readable,
  repeating,
  revisedHybrid,
  withAction,
  withValue,
} from "../../test/pdf/collection";
import { appending, changes, expected } from "../../test/pdf/compare";
import { concat, latin1, RawPdf } from "../../test/pdf/raw-pdf";
import { type ReadPdf, readPdfjs } from "../../test/pdf/readers";
import { einvoice } from "../finance";
import type { Result } from "../result";
import { type PdfAppendError, pdf } from ".";
import { Pace, Source } from "./source";

// Each test runs every function on one file and reads all results with pdf.js.
setDefaultTimeout(30_000);

const data = <T>(result: Result<T, PdfAppendError>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const refused = (result: Result<unknown, PdfAppendError>): PdfAppendError => {
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
};
const files = new Map(readable().map((sample) => [sample.name, sample.bytes]));
const file = (name: string) => files.get(name)!;

/** How many parts of each kind the file holds, whether a reader finds them or not. */
const frameOf = async (bytes: Uint8Array) => {
  const { source } = await Source.read(bytes, new Pace());
  if (!source) throw new Error("the result is protected");
  await source.load(new Pace());
  const kinds: string[] = [...source.roles.frame.values()].map((kind) => kind.decodeText());
  for (const kind of ["Outlines", "StructTreeRoot", "DPartRoot"]) expect(kinds.filter((other) => other === kind).length).toBeLessThan(2);
  const count = (kind: string) => kinds.filter((other) => other === kind).length;
  return { Catalog: count("Catalog"), Page: count("Page") };
};

/** Every file is joined with the first of these and with one of the others. `scripts/pdf-collection.ts` joins it with all. */
describe("every function on every file of the collection", async () => {
  const reads = new Map<string, ReadPdf>();
  for (const [name, bytes] of files) reads.set(name, await readPdfjs(bytes));
  const entry = (name: string) => ({ bytes: file(name), read: reads.get(name)! });
  for (const [index, name] of [...files.keys()].entries())
    for (const other of [PARTNERS[0], PARTNERS[1 + (index % (PARTNERS.length - 1))]!])
      test(`${name} with ${other}`, async () => {
        const before = file(name).slice();
        // The other file only matters for appending.
        const list = changes(entry(name), entry(other)).slice(0, other === PARTNERS[0] ? undefined : 2);
        for (const change of list) {
          if (change.refusal) {
            expect(refused(await pdf.append(change.files))).toMatchObject({ code: change.refusal, document: 1 });
            continue;
          }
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

describe("text comments that viewers draw with a font of the form", async () => {
  const all = await Promise.all(comments().map(async (sample) => ({ ...sample, read: await readPdfjs(sample.bytes) })));
  for (const two of all.slice(1))
    test(two.name, async () => {
      for (const one of all) {
        const change = appending(`${one.name} + ${two.name}`, one, two);
        const { bytes, notices } = await change.run();
        // Without a form there is no font to look for, before and after.
        const said = two.open && (one.form || two.form);
        expect({ change: change.name, notices }).toEqual({
          change: change.name,
          notices: [
            ...(two.form ? [{ code: "document_entry_removed", document: 1, entry: "AcroForm.DR" } as const] : []),
            ...(said ? [{ code: "comment_look_changed", document: 1 } as const] : []),
          ],
        });
        const read = await readPdfjs(bytes);
        expect({ change: change.name, ...read }).toEqual({ change: change.name, ...expected(change, notices, read) });
      }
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
      const code = ["xfa-dynamic", "unknown-packing", "unknown-prediction", "certificate"].includes(name) ? "UNSUPPORTED" : "DAMAGED";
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
      const [, alone, ...others] = (await Promise.all(all(bytes))).map((result) => (result.ok ? undefined : result.error));
      expect(alone).toMatchObject({ code: "DAMAGED", status: 422, document: 0 });
      for (const error of others) {
        expect(error).toMatchObject({ code: "DAMAGED", status: 422 });
        expect(error).not.toHaveProperty("document");
      }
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
    const bytes = file("form-odd");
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
  const notices = async <T>(result: Promise<Result<{ notices: T }, PdfAppendError>>) => data(await result).notices;
  test("nothing to report for plain files", async () => {
    expect(await notices(pdf.append([file("plain"), file("plain-compressed"), file("attachments")]))).toEqual([]);
    expect(await notices(pdf.rotatePages(file("attachments"), { degrees: 90 }))).toEqual([]);
  });
  test("signatures, in every function", async () => {
    const signed = file("signed");
    const notice = { code: "signature_invalidated", field: "Signature1" } as const;
    expect(await notices(pdf.append([signed, file("plain")]))).toEqual([{ ...notice, document: 0 }]);
    expect(await notices(pdf.rotatePages(signed, { degrees: 90 }))).toEqual([notice]);
    expect(await notices(pdf.reorderPages(signed, [2, 1]))).toEqual([notice]);
    expect(await notices(pdf.rotatePages(file("certified"), { degrees: 90 }))).toEqual([
      notice,
      { code: "document_entry_removed", entry: "Perms" },
    ]);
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
        { code: "bookmarks_removed", count: 1 },
        { code: "destinations_removed", count: 1 },
        { code: "links_removed", count: 1 },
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
      // Tags, articles and mailings of an appended file go, and with them what names one. So does what acts on the form, what
      // could find a movie of another file by its title, and what nobody knows. Everything else stays.
      const lost = /^(GoTo with a tag|Thread|GoToDp|Movie with a title|a kind|Hide with a (name|list)|ResetForm|SubmitForm)/.test(kind);
      for (const place of ACTION_PLACES) {
        const bytes = withAction(action, place);
        const appended = data(await pdf.append([file("plain"), withAction(action, place, false)]));
        const said = appended.notices.filter(({ code }) => code === "links_removed" || code === "bookmarks_removed");
        // The events and the start of an appended document go with a notice of their own.
        const events = place === "events of the document" || place === "start of the document";
        // The action with a list keeps the comment of its own file, so its bookmark stays.
        const code = place === "bookmark" && kind !== "Hide with a list" ? "bookmarks_removed" : "links_removed";
        expect({ place, said }).toEqual({
          place,
          said: lost && !events ? [{ code, document: 1, count: 1 }] : [],
        });
        // What comes before the action still works.
        if (place.startsWith("next")) expect(contents(appended.bytes)).toContain("https://example.com");
        expect({ place, notices: data(await pdf.rotatePages(bytes, { degrees: 90 })).notices }).toEqual({ place, notices: [] });
      }
    });
  test("an action with several targets keeps those that are left", async () => {
    const run = async (action: Parameters<typeof withAction>[0]) => {
      const { bytes, notices } = data(await pdf.append([file("plain"), withAction(action, "link", false)]));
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
    // One link and one bookmark.
    expect(notices).toEqual([
      { code: "links_removed", document: 1, count: 2 },
      { code: "metadata_removed", document: 1 },
    ]);
    const read = await readPdfjs(bytes);
    expect(read.bookmarks.at(-1)).toBe("0 leads nowhere -> undefined");
    expect(read.pages[4]!.annotations[0]!.target).toBeUndefined();
    expect(contents(bytes)).toContain("/Tabs /R");
  });
  test("a field that only a page shows", async () => {
    expect(data(await pdf.inspect(file("field-unlisted")))).toMatchObject({ fields: [{ name: "customer", kind: "text" }] });
    const signature = { code: "signature_invalidated", field: "Signature1" } as const;
    expect(data(await pdf.inspect(file("signed-unlisted")))).toMatchObject({ signatures: ["Signature1"] });
    expect(await notices(pdf.rotatePages(file("signed-unlisted"), { degrees: 90 }))).toEqual([signature]);
  });
  test("the author of a comment is no field name", async () => {
    const comments = file("notes-and-scripts");
    const { bytes } = data(await pdf.append([comments, comments]));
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
    for (const { bytes } of encodedNames(true)) {
      const info = data(await pdf.inspect(bytes));
      expect(info).toMatchObject({ fields: [{ name: "Größe", kind: "text" }], attachments: [{ name: "Übersicht.txt" }] });
      const read = await readPdfjs(bytes);
      expect(Object.keys(read.fields)).toEqual(["Größe"]);
      // pdf.js leaves the mark of the language in the name of a file.
      expect(read.attachments[0]).toContain("Übersicht.txt: ");
    }
    const { bytes, notices } = data(await pdf.append(encodedNames(false).map(({ bytes }) => bytes)));
    expect(notices).toEqual([1, 2].map((document) => ({ code: "destinations_removed" as const, document, count: 1 })));
    const read = await readPdfjs(bytes);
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
    for (const name of ["marked-without-fields", "tangled-without-fields"])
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
    expect(await notices(pdf.reorderPages(file("tagged"), [3, 1, 2]))).toEqual([{ code: "reading_order_unchanged" }]);
    expect(await notices(pdf.rotatePages(file("xfa-static"), { degrees: 90 }))).toEqual([{ code: "xfa_removed" }]);
  });
  test("electronic invoices", async () => {
    const one = invoice("invoice", "<a/>");
    expect(await notices(pdf.append([one, file("plain")]))).toEqual([{ code: "standard_unverified", document: 0, standard: "PDF/A-3B" }]);
    const both = data(await pdf.append([file("plain"), one, one]));
    expect(both.notices).toContainEqual({ code: "multiple_invoices", document: 1, files: ["factur-x.xml", "factur-x.xml"] });
    expect((await readPdfjs(both.bytes)).attachments).toHaveLength(2);
    expect(await notices(pdf.append([file("page-files"), file("plain")]))).toEqual([
      { code: "links_removed", document: 0, count: 2 },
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
  // What the private entries say about the page that was taken out, and about single parts of the old bookmarks and lists of
  // names, has no counterpart. The lists that are written anew have no such entries.
  expect(notices.filter(({ code }) => code !== "signature_invalidated")).toEqual(
    ["Private", "Outlines", "Names", "PageLabels.Unknown", "Names.Dests.Unknown"].map((entry) => ({
      code: "document_entry_removed",
      entry,
    })),
  );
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
  /** Zeros in one single packed block. With `damaged`, a second block follows that nobody can read. */
  const oneBlock = (size: number, damaged = false) => {
    const copies = Math.ceil(size / 258);
    const out = new Uint8Array(16 + Math.ceil((copies * 13) / 8));
    out.set([0x78, 0x9c]);
    let at = 16;
    const put = (bits: string) => {
      for (const bit of bits) {
        if (bit === "1") out[at >> 3]! |= 1 << (at & 7);
        at++;
      }
    };
    put(damaged ? "010" : "110");
    put("00110000");
    // The 258 bytes that stand one byte before.
    for (let copy = 0; copy < copies; copy++) put("1100010100000");
    put(damaged ? "0000000011" : "0000000");
    return out;
  };
  const MB = 1024 * 1024;
  test("metadata that unpack to 140 MB", async () => {
    const withMetadata = (filters: string, content: Uint8Array) => {
      const draft = new Draft("metadata");
      draft.page();
      return draft.build(`/Metadata ${draft.pdf.stream(`/Type /Metadata /Subtype /XML /Filter ${filters}`, content)} 0 R`);
    };
    const [xmp, block] = [new Uint8Array(deflateSync(latin1(invoiceXmp))), oneBlock(140 * MB)];
    const [once, twice] = ["/FlateDecode", "[/FlateDecode /FlateDecode]"];
    for (const bytes of [withMetadata(once, xmp), withMetadata(twice, new Uint8Array(deflateSync(xmp)))])
      expect(data(await pdf.append([bytes, file("plain")])).notices).toEqual([
        { code: "standard_unverified", document: 0, standard: "PDF/A-3B" },
      ]);
    const small = withMetadata(twice, new Uint8Array(deflateSync(block)));
    expect(small.length).toBeLessThan(20_000);
    for (const bytes of [withMetadata(once, block), small])
      expect(refused(await pdf.append([bytes, file("plain")]))).toMatchObject({ code: "TOO_LARGE", document: 0 });
  });
  test("packed objects: each step of unpacking counts, and also what comes out before an error", async () => {
    /** Each pack stands for one object that nothing uses. */
    const withPacks = (filters: string, pack: Uint8Array, count: number) => {
      const parts: Uint8Array[] = [];
      const [starts, first] = [[] as number[], 100];
      let length = 0;
      const write = (part: string | Uint8Array) => {
        const bytes = typeof part === "string" ? latin1(part) : part;
        parts.push(bytes);
        length += bytes.length;
      };
      const object = (dictionary: string, content?: Uint8Array) => {
        starts.push(length);
        write(`${starts.length} 0 obj\n<< ${dictionary} ${content ? `/Length ${content.length} ` : ""}>>`);
        if (content) for (const part of ["\nstream\n", content, "\nendstream"]) write(part);
        write("\nendobj\n");
      };
      write("%PDF-1.7\n");
      object("/Type /Catalog /Pages 2 0 R");
      object("/Type /Pages /Count 1 /Kids [3 0 R]");
      object("/Type /Page /Parent 2 0 R /MediaBox [0 0 9 9]");
      for (let index = 0; index < count; index++) object(`/Type /ObjStm /N 0 /First 0 /Filter ${filters}`, pack);
      const table = length;
      const row = (kind: number, value: number) => {
        const bytes = Buffer.alloc(6);
        bytes.writeUInt8(kind);
        bytes.writeUInt32BE(value, 1);
        return bytes;
      };
      const plain = [row(0, 0), ...[...starts, table].map((start) => row(1, start))];
      const packed = Array.from({ length: count }, (_, index) => row(2, 4 + index));
      const index = `[0 ${plain.length} ${first} ${count}]`;
      object(`/Type /XRef /Root 1 0 R /Size ${first + count} /W [1 4 1] /Index ${index}`, concat([...plain, ...packed]));
      write(`startxref\n${table}\n%%EOF\n`);
      return concat(parts);
    };
    const inside = concat([deflateSync(latin1(" ")), new Uint8Array(12 * MB)]);
    const cases = [
      ["[/FlateDecode /FlateDecode]", new Uint8Array(deflateSync(inside))],
      ["/FlateDecode", oneBlock(12 * MB, true)],
    ] as const;
    for (const [filters, pack] of cases) {
      expect(data(await pdf.inspect(withPacks(filters, pack, 1)))).toMatchObject({ pages: [{ width: 9 }] });
      expect(refused(await pdf.inspect(withPacks(filters, pack, 2))).code).toBe("TOO_LARGE");
    }
  });
  test("only one place unpacks", async () => {
    // The library has no limit. `decode` in `source.ts` adds one, so everything that a file packs is read with it.
    const places: string[] = [];
    for (const path of new Bun.Glob("*.ts").scanSync(import.meta.dir)) {
      if (path.endsWith(".test.ts")) continue;
      const code = await Bun.file(`${import.meta.dir}/${path}`).text();
      for (const [use] of code.matchAll(/\bdecodePDFRawStream\(|\.getBytes\(|\bunzlibSync\(|\binflate\w*\(|\bDecompressionStream\b/g))
        places.push(`${path} ${use}`);
    }
    expect([...new Set(places)].sort()).toEqual(["source.ts .getBytes(", "source.ts decodePDFRawStream("]);
  });
  test("45,000 packed objects", async () => {
    // Every step must grow with the number of objects. When one grew with its square, this took far longer than the limit of a test.
    const result = data(await pdf.rotatePages(manyLinks(45_000), { degrees: 90 }));
    expect(result.notices).toEqual([]);
    expect(contents(result.bytes).split("https://example.com/")).toHaveLength(45_001);
  });
  for (const kind of LONG_LISTS)
    test(`many ${kind}: the time grows with their number, and the work can be cancelled`, async () => {
      // Only the first file can have fields.
      const both = (bytes: Uint8Array) => [bytes, ["fields", "levels"].includes(kind) ? file("plain") : bytes];
      const work = async (count: number) => {
        const bytes = longList(kind, count);
        const start = performance.now();
        data(await pdf.inspect(bytes));
        data(await pdf.append(both(bytes)));
        return { bytes, time: performance.now() - start };
      };
      const small = await work(2000);
      const large = await work(8000);
      // Four times as many. With the square of the number it would be sixteen times as long.
      expect(large.time).toBeLessThan(small.time * 8 + 1500);
      const control = new AbortController();
      const cancelled = pdf.append(both(large.bytes), { signal: control.signal });
      setTimeout(() => control.abort(), large.time / 20);
      expect(refused(await cancelled).code).toBe("ABORTED");
    });
  test("a field below 15,000 levels", async () => {
    expect(refused(await pdf.inspect(longList("levels", 1000, 15_000)))).toMatchObject({ code: "DAMAGED" });
  });
  /** The regular expressions with a repeat, each with a start, a letter for the repeat and an end that cost it much time. */
  const PATTERNS: [pattern: RegExp, start: string, repeat: string, end: string][] = [
    [/^([a-z][a-z\d+.-]*:|www\..*\.)/i, "www.", "a", "x"],
    [/\x1b[^\x1b]*(?:\x1b|$)/g, "\x1b", "a", ""],
    [/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/, "", "1", "x"],
    [/^\d+$/, "", "1", "x"],
    [/^[0-9a-f\s\0]*$/i, "", "0", "x"],
    [/startxref\s+(\d+)/g, "startxref", " ", "x"],
    [/\d\s+obj\b/, "1", " ", "x"],
  ];
  /** Runs the work for a text and for one of twice the length. With the square of the length it would take four times as long. */
  const grows = async (label: string, work: (count: number) => unknown) => {
    const time = async (count: number) => {
      const from = performance.now();
      await work(count);
      return performance.now() - from;
    };
    const [half, full] = [await time(100_000), await time(200_000)];
    expect({ label, quick: full < half * 3 + 300 }).toEqual({ label, quick: true });
  };
  test("each regular expression needs time that grows with the text", async () => {
    const found = new Set<string>();
    for (const path of new Bun.Glob("*.ts").scanSync(import.meta.dir)) {
      if (path.endsWith(".test.ts")) continue;
      const code = await Bun.file(`${import.meta.dir}/${path}`).text();
      const literals = /(?<=[(=:,&|!] ?|return )\/(?![/*\s])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*(?=\s*[.,;)])/g;
      for (const [literal] of code.matchAll(literals))
        if (/[*+]|\{\d+,\}/.test(literal.replace(/\\./g, "x").replace(/\[[^\]]*\]/g, "x"))) found.add(literal);
    }
    expect([...found].sort()).toEqual(PATTERNS.map(([pattern]) => String(pattern)).sort());
    for (const [pattern, start, repeat, end] of PATTERNS)
      await grows(String(pattern), (count) => (start + repeat.repeat(count) + end).replace(pattern, ""));
  });
  describe("a long row of one letter: the time grows with its length, and the work can be cancelled", () => {
    const withRow = (row: string, object: string, catalog = "") => {
      const draft = new Draft("rows");
      const stream = draft.pdf.stream("", row, false);
      draft.page({ annotations: [object] });
      return draft.build(catalog.replace("ROW", `${stream} 0 R`));
    };
    const link = (address: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (${address}) >> >>`;
    const cases: Record<string, (row: string) => Uint8Array> = {
      // The page names an object that the file does not have, so everything is searched for it.
      "in a stream": (row) => withRow(row, "999 0 R"),
      "in a stream, behind an object": (row) => withRow(`9 0 obj${row}`, "999 0 R"),
      "in a word": (row) => withRow("", `<< /Number ${row}x >>`),
      "in a text": (row) => withRow("", `<< /Contents (${row.replaceAll("(", "\\(")}x) >>`),
      "in an address": (row) => withRow("", link(`www.${row.replaceAll("(", "\\(")}`), "/URI << /Base (https://example.com/) >>"),
      "in the metadata": (row) => withRow(`pdfaid:part${row} pdfaid:part=${row} pdfaid:part>${row}`, "null", "/Metadata ROW"),
    };
    for (const [place, make] of Object.entries(cases))
      test(place, async () => {
        for (const letters of ["0", "1", "0 ", "0 0 ", " ", "(", "<", "[", "obj", "0 0 obj "]) {
          const run = async (count: number, signal?: AbortSignal) => {
            const result = await pdf.append([make(letters.repeat(count / letters.length)), file("plain")], { signal });
            // Some rows are damage. No other error may come out.
            return result.ok ? "ok" : result.error.code;
          };
          await grows(`${place}: ${letters}`, async (count) => expect(["ok", "DAMAGED"]).toContain(await run(count)));
          const control = new AbortController();
          setTimeout(() => control.abort());
          expect(`${letters}: ${await run(200_000, control.signal)}`).toBe(`${letters}: ABORTED`);
        }
      });
  });
  describe("small files whose parts would make the result very large", () => {
    const long = "a".repeat(100_000);
    const pages = (count: number, write: (draft: Draft, index: number) => string, catalog: (draft: Draft) => string) => {
      const draft = new Draft("grow");
      draft.page({ annotations: Array.from({ length: count }, (_, index) => write(draft, index)) });
      return draft.build(catalog(draft), { compressed: true });
    };
    const link = (action: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S ${action} >> >>`;
    const cases: Record<string, (count: number, text: string) => Uint8Array> = {
      "the start of relative links": (count, text) =>
        pages(
          count,
          () => link("/URI /URI (page)"),
          () => `/URI << /Base (https://example.com/${text}/) >>`,
        ),
      "a place with a name": (count, text) => {
        const draft = new Draft("grow");
        const page = draft.pdf.reserve();
        draft.page({ annotations: Array.from({ length: count }, () => link("/GoTo /D (place)")) }, page);
        return draft.build(`/Names << /Dests << /Names [(place) [${page} 0 R /Fit (${text})]] >> >>`, { compressed: true });
      },
    };
    for (const [kind, make] of Object.entries(cases))
      test(kind, async () => {
        const other = file("form");
        expect(refused(await pdf.append([other, make(5000, long)]))).toMatchObject({ code: "TOO_LARGE", document: 1 });
        // Many links with a text of a usual length are fine.
        expect((await pdf.append([other, make(5000, "a".repeat(100))])).ok).toBe(true);
      });
    test("keys of attached files", async () => {
      const keys = (count: number, text: string) => {
        const draft = new Draft("keys");
        draft.page();
        const [key, found] = [draft.pdf.add(`(${text})`), draft.file("a.txt", "a")];
        return draft.build(`/Names << /EmbeddedFiles << /Names [${`${key} 0 R ${found} 0 R `.repeat(count)}] >> >>`, { compressed: true });
      };
      expect(refused(await pdf.append([file("form"), keys(1000, long)]))).toMatchObject({ code: "TOO_LARGE", document: 1 });
      expect((await pdf.append([file("form"), keys(1000, "a.txt")])).ok).toBe(true);
    });
    test("a page label for each page", async () => {
      const labels = (text: string) => {
        const draft = new Draft("labels");
        for (let page = 0; page < 1000; page++) draft.page();
        return draft.build(`/PageLabels << /Nums [0 << /P (${text}) /S /D >>] >>`, { compressed: true });
      };
      const order = Array.from({ length: 1000 }, (_, index) => 1000 - index);
      expect(refused(await pdf.reorderPages(labels(long), order))).toMatchObject({ code: "TOO_LARGE" });
      expect((await pdf.reorderPages(labels("Appendix "), order)).ok).toBe(true);
    });
  });
  // The library took 40 seconds in one block for such a file, because it read the text again for each place.
  describe("small files that use one long text in many places without writing it again", () => {
    const COUNT = 2000;
    const link = (entry: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${entry} >>`;
    const links = (entry: (long: number) => string, long: string, catalog = "") => {
      const draft = new Draft("long");
      const number = draft.pdf.add(long);
      draft.page({ annotations: Array.from({ length: COUNT }, () => link(entry(number))) });
      return draft.build(catalog, { compressed: true });
    };
    const cases: Record<string, (text: string) => Uint8Array> = {
      "the start of links that begin at the root": (text) =>
        links(() => "/A << /S /URI /URI (/page) >>", "null", `/URI << /Base (https://example.com/${text}/) >>`),
      "the name of a place": (text) => links((long) => `/A << /S /GoTo /D ${long} 0 R >>`, `/${text}`),
      "the kind of an action": (text) => links((long) => `/A << /S ${long} 0 R >>`, `/${text}`),
      "the text in front of page numbers": (text) => {
        const draft = new Draft("long");
        const long = [0, 1].map(() => draft.pdf.add(`(${text})`));
        const labels = Array.from({ length: COUNT }, (_, page) => {
          draft.page();
          return `${page} << /S /D /St ${page + 1} /P ${long[page % 2]} 0 R >>`;
        });
        return draft.build(`/PageLabels << /Nums [${labels.join(" ")}] >>`, { compressed: true });
      },
    };
    for (const [kind, make] of Object.entries(cases))
      test(kind, async () => {
        const bytes = make("a".repeat(250_000));
        expect(bytes.length).toBeLessThan(400_000);
        const start = performance.now();
        expect(refused(await pdf.append([file("form"), bytes]))).toMatchObject({ code: "TOO_LARGE", document: 1 });
        expect(performance.now() - start).toBeLessThan(5000);
        expect((await pdf.append([file("form"), make("a".repeat(100))])).ok).toBe(true);
      });
  });
  for (const { name, bytes } of repeating())
    test(name, async () => {
      expect(bytes.length).toBeLessThan(400_000);
      expect(refused(await pdf.inspect(bytes))).toMatchObject({ code: "TOO_LARGE" });
      expect(refused(await pdf.rotatePages(bytes, { degrees: 90 }))).toMatchObject({ code: "TOO_LARGE" });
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

describe("the newest state of a file counts", () => {
  test("a table for old programs comes before the hidden table that its trailer names", async () => {
    // A deleted object stays deleted, also if the page still names it and the hidden table still has it.
    for (const bytes of [file("hybrid-revised"), revisedHybrid(true)]) {
      for (const result of [
        data(await pdf.rotatePages(bytes, { degrees: 180 })),
        data(await pdf.reorderPages(bytes, [1, 2])),
        data(await pdf.append([bytes, file("plain")])),
      ]) {
        const [page] = (await readPdfjs(result.bytes)).pages;
        expect(page).toMatchObject({ text: "Amount 900 new", width: 500, height: 600 });
        expect(page!.annotations.map(({ target }) => target)).toEqual(["https://example.com/new"]);
      }
      expect(data(await pdf.inspect(bytes))).toMatchObject({ pages: [{ width: 500, height: 600 }, {}] });
    }
  });
});

describe("a packed object ends where the next one starts", () => {
  /** `next` stands behind the size of the page. */
  const packed = (size: string, next: string, options: { tight?: boolean; moved?: number }) => {
    const draft = new Draft("packed");
    const [box, other] = [draft.pdf.add(size), draft.pdf.add(next)];
    draft.page({ box: `${box} 0 R` });
    const moved = new Map([[other, options.moved ?? 0]]);
    return draft.build("", { compressed: true, tight: options.tight, moved });
  };
  test("two numbers stay two numbers", async () => {
    const bytes = file("packed-without-space");
    expect(data(await pdf.inspect(bytes))).toMatchObject({ pages: [{ width: 300, height: 400 }] });
    const turned = data(await pdf.rotatePages(bytes, { degrees: 90 }));
    expect((await readPdfjs(turned.bytes)).pages).toMatchObject([{ width: 400, height: 300 }]);
  });
  test("a value may touch the next one, but not run into it", async () => {
    const box = "[0 0 300 400]";
    for (const next of ["1", "[1]", "(1)", "/One", "<< /One 1 >>", "<31>", "true"]) {
      expect(data(await pdf.inspect(packed(box, next, { tight: true })))).toMatchObject({ pages: [{ width: 300, height: 400 }] });
      for (const moved of [-1, -3, -box.length + 1])
        expect(refused(await pdf.inspect(packed(box, next, { tight: true, moved }))).code).toBe("DAMAGED");
    }
  });
  test("a comment can stand at the start of the next one", async () => {
    for (const tight of [true, false])
      for (const value of ["1", "/One", "(1)", "[1]", "<< /One 1 >>", "null"]) {
        const draft = new Draft("comment");
        const [, width, height] = [draft.pdf.add(value), draft.pdf.add("% width\n300"), draft.pdf.add("% height\n400 % points\n")];
        draft.page({ box: `[0 0 ${width} 0 R ${height} 0 R]` });
        const bytes = draft.build("", { compressed: true, tight });
        expect(data(await pdf.inspect(bytes))).toMatchObject({ pages: [{ width: 300, height: 400 }] });
        expect((await readPdfjs(data(await pdf.rotatePages(bytes, { degrees: 90 })).bytes)).pages).toHaveLength(1);
      }
  });
  test("an object without a value does not take the next one", async () => {
    for (const next of ["[0 0 300 400]", "300", "<< /One 1 >>"])
      expect(refused(await pdf.inspect(packed("", next, { moved: 1, tight: true }))).code).toBe("DAMAGED");
  });
});

describe("layers of a file that does not say which are on", () => {
  /** The first page has a layer. `entries` stand in the list of layers. */
  const layered = (entries: string) => {
    const draft = new Draft("layer");
    const layer = `${draft.pdf.add("<< /Type /OCG /Name (own layer) >>")} 0 R`;
    const page = draft.page({ content: "/OC /Own BDC 1 0 0 rg 60 200 60 60 re f EMC" });
    const object = draft.pdf.objects[page]!;
    object.body = object.body.replace("/Resources <<", `/Resources << /Properties << /Own ${layer} >>`);
    return draft.build(`/OCProperties << ${entries.replaceAll("LAYER", layer)} >>`);
  };
  test("all of them are on, alone and next to other layers", async () => {
    for (const entries of ["/OCGs [LAYER]", "/OCGs [LAYER] /D null", "/OCGs [LAYER] /D << >>", "/OCGs []", "", "/D << >>"]) {
      const bytes = layered(entries);
      const [before] = (await readPdfjs(bytes)).pages;
      const others = { layers: file("layers"), "layers-without-view": file("layers-without-view"), plain: file("plain") };
      for (const [name, other] of Object.entries(others))
        for (const [files, at] of [
          [[bytes, other], 0],
          [[other, bytes], -1],
        ] as const) {
          const read = await readPdfjs(data(await pdf.append([...files])).bytes);
          expect({ entries, name, drawn: read.pages.at(at)!.drawn }).toEqual({ entries, name, drawn: before!.drawn });
          expect(read.layers["own layer"] ?? true).toBe(true);
          // The other file keeps the layer that it switched off.
          if (name === "layers") expect(read.layers).toMatchObject({ "layers shown": true, "layers hidden": false });
        }
      for (const result of [await pdf.rotatePages(bytes, { degrees: 90 }), await pdf.reorderPages(bytes, [1])]) {
        expect(data(result).notices).toEqual([]);
        expect((await readPdfjs(data(result).bytes)).pages[0]!.drawn).toBe(before!.drawn);
      }
    }
  });
  test("a list or a view of another kind is still damage", async () => {
    for (const entries of ["/OCGs (x) /D << >>", "/OCGs [LAYER] /D 1"])
      expect(refused(await pdf.rotatePages(layered(entries), { degrees: 90 })).code).toBe("DAMAGED");
  });
});
