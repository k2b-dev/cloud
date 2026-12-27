import { describe, expect, test } from "bun:test";
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFRawStream,
  PDFString,
} from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { hex, unicode } from "../../test/pdf/raw-pdf";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfAppendResult, type PdfFile, type PdfResult, pdf } from ".";

/**
 * Inside a file, a name is its bytes. These pairs differ in their bytes, but look the same when somebody decodes them, or are
 * the same text in two encodings. Every list that finds something by a name must keep them apart.
 */
const PAIRS: Record<string, [a: string, b: string]> = {
  "two Cyrillic letters in UTF-8": [hex(Buffer.from("П")), hex(Buffer.from("Э"))],
  "ß and í in UTF-8": [hex(Buffer.from("ß")), hex(Buffer.from("í"))],
  "two bytes without a letter": ["7F", "9F"],
  "one text in two encodings": ["C4", "FEFF00C4"],
  "one text in UTF-8 and UTF-16": ["EFBBBFC384", "FEFF00C4"],
  "one text with two marks of the language": [unicode("\u001bde\u001bA").slice(1, -1), unicode("\u001ben\u001bA").slice(1, -1)],
  "damaged UTF-16": ["FEFFD800", "FEFFD801"],
  "small and capital letters": ["61", "41"],
};
const nameOf = (bytes: string) => `/${bytes.replace(/../g, "#$&")}`;

type Answer = PdfAppendResult | PdfResult<PdfFile>;
const data = (result: Answer) => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const link = (entries: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${entries} >>`;
/** Three pages. The links of page 1 must lead to page 2 and page 3, or to the files "file a" and "file b". */
const withPlaces = (links: readonly string[], write: (two: string, three: string) => string) => {
  const draft = new Draft("names");
  const [two, three] = [draft.pdf.reserve(), draft.pdf.reserve()];
  draft.page({ annotations: links.map(link), entries: "/ID (page 1)" });
  draft.page({ entries: "/ID (page 2)" }, two);
  draft.page({ entries: "/ID (page 3)" }, three);
  return draft.build(write(`[${two} 0 R /Fit]`, `[${three} 0 R /Fit]`));
};
const withFiles = (a: string, b: string) => {
  const draft = new Draft("names");
  const files = ["a", "b"].map((name) => draft.file(`${name}.txt`, `file ${name}`));
  draft.page({
    annotations: [a, b].map((key) => link(`/A << /S /GoToE /D [0 /Fit] /T << /R /C /N <${key}> >> >>`)),
    entries: "/ID (page 1)",
  });
  draft.page();
  return draft.build(`/Names << /EmbeddedFiles << /Names [<${a}> ${files[0]} 0 R <${b}> ${files[1]} 0 R] >> >>`);
};
const LISTS: Record<string, (a: string, b: string) => Uint8Array> = {
  "the old list of places": (a, b) =>
    withPlaces(
      [`/Dest ${nameOf(a)}`, `/A << /S /GoTo /D ${nameOf(b)} >>`],
      (two, three) => `/Dests << ${nameOf(a)} ${two} ${nameOf(b)} ${three} >>`,
    ),
  "the new list of places": (a, b) =>
    withPlaces(
      [`/Dest <${a}>`, `/A << /S /GoTo /D <${b}> >>`],
      (two, three) => `/Names << /Dests << /Names [<${a}> ${two} <${b}> ${three}] >> >>`,
    ),
  "one name in both lists": (a) =>
    withPlaces(
      [`/Dest ${nameOf(a)}`, `/Dest <${a}>`],
      (two, three) => `/Dests << ${nameOf(a)} ${two} >> /Names << /Dests << /Names [<${a}> ${three}] >> >>`,
    ),
  "the keys of attached files": withFiles,
};

/** What the links of the page "page 1" at `position` open, found as the standard says: by the bytes, and each kind in its own list. */
const goals = async (bytes: Uint8Array, position: number) => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context, catalog } = document;
  const dict = (value: unknown) => (value instanceof PDFDict ? value : undefined);
  const key = (text: string) => PDFName.of(text);
  const find = (list: string, name: PDFString | PDFHexString) => {
    const pairs = dict(dict(catalog.lookup(key("Names")))?.lookup(key(list)))?.lookup(key("Names"));
    if (!(pairs instanceof PDFArray)) return undefined;
    for (let index = 0; index < pairs.size(); index += 2)
      if (hex((pairs.lookup(index) as PDFString).asBytes()) === hex(name.asBytes())) return pairs.lookup(index + 1);
    return undefined;
  };
  const isText = (value: unknown) => value instanceof PDFString || value instanceof PDFHexString;
  const annotations = document.getPage(position).node.lookup(key("Annots"), PDFArray);
  return Array.from({ length: annotations.size() }, (_, index) => {
    const annotation = annotations.lookup(index, PDFDict);
    const action = dict(annotation.lookup(key("A")));
    const target = dict(action?.lookup(key("T")));
    if (target) {
      const name = target.lookup(key("N"));
      const file = dict(isText(name) ? find("EmbeddedFiles", name as PDFString) : undefined);
      const content = dict(file?.lookup(key("EF")))?.lookup(key("F"));
      return content instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(content).decode()).toString() : undefined;
    }
    let place = annotation.lookup(key("Dest")) ?? action?.lookup(key("D"));
    if (place instanceof PDFName) place = dict(catalog.lookup(key("Dests")))?.lookup(place);
    else if (isText(place)) place = find("Dests", place as PDFString);
    const page = place instanceof PDFArray ? dict(context.lookup(place.get(0))) : undefined;
    const id = page?.lookup(key("ID"));
    return id === undefined || id === PDFNull ? undefined : String(id).slice(1, -1);
  });
};

const plain = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();
/** Each function with the position of the first page of the file. */
const calls = (bytes: Uint8Array, count: number): [string, number, () => Promise<Answer>][] => [
  ["rotatePages", 0, () => pdf.rotatePages(bytes, { degrees: 90 })],
  [
    "reorderPages",
    count - 1,
    () =>
      pdf.reorderPages(
        bytes,
        Array.from({ length: count }, (_, index) => count - index),
      ),
  ],
  ["append in front", 0, () => pdf.append([bytes, plain])],
  ["append behind", 1, () => pdf.append([plain, bytes])],
];

for (const [list, make] of Object.entries(LISTS))
  describe(list, () => {
    for (const [kind, [a, b]] of Object.entries(PAIRS))
      test(kind, async () => {
        const bytes = make(a, b);
        const files = make === withFiles;
        const right = files ? ["file a", "file b"] : ["page 2", "page 3"];
        expect(await goals(bytes, 0)).toEqual(right);
        for (const [call, position, run] of calls(bytes, files ? 2 : 3)) {
          const { bytes: result, notices } = data(await run());
          expect({ call, notices, goals: await goals(result, position) }).toEqual({ call, notices: [], goals: right });
        }
      });
  });

describe("names of several files, and names that stand twice", () => {
  const one = (name: string) => withPlaces([`/Dest <${name}>`], (two) => `/Names << /Dests << /Names [<${name}> ${two}] >> >>`);
  test("two files with different names keep both, and one text in two encodings counts as one name", async () => {
    for (const [kind, [a, b]] of Object.entries(PAIRS)) {
      const { bytes, notices } = data(await pdf.append([one(a), one(b)]));
      const same = kind.startsWith("one text") || kind === "damaged UTF-16";
      expect({ kind, notices }).toEqual({ kind, notices: same ? [{ code: "destinations_removed", document: 1, count: 1 }] : [] });
      expect([await goals(bytes, 0), await goals(bytes, 3)]).toEqual([["page 2"], ["page 2"]]);
    }
  });
  test("the same name in the lists of different kind of two files", async () => {
    const old = withPlaces(["/Dest /x"], (two) => `/Dests << /x ${two} >>`);
    for (const files of [
      [old, one("78")],
      [one("78"), old],
    ]) {
      const { bytes, notices } = data(await pdf.append(files));
      expect(notices).toEqual([{ code: "destinations_removed", document: 1, count: 1 }]);
      expect([await goals(bytes, 0), await goals(bytes, 3)]).toEqual([["page 2"], ["page 2"]]);
    }
  });
  test("one name twice in one list: the first place stays, and a notice counts the other one", async () => {
    const twice = (same: boolean) =>
      withPlaces(["/Dest (x)"], (two, three) => `/Names << /Dests << /Names [(x) ${two} <78> ${same ? two : three}] >> >>`);
    for (const [call, position, run] of calls(twice(false), 3)) {
      const { bytes, notices } = data(await run());
      const document = new Map([
        ["append in front", 0],
        ["append behind", 1],
      ]).get(call);
      const place = document === undefined ? {} : { document };
      expect({ call, notices }).toEqual({ call, notices: [{ code: "destinations_removed", ...place, count: 1 }] });
      expect(await goals(bytes, position)).toEqual(["page 2"]);
    }
    for (const [, , run] of calls(twice(true), 3)) expect(data(await run()).notices).toEqual([]);
  });
  test("a link finds its place in the other list or in another encoding if its own list does not have the name", async () => {
    const file = withPlaces(
      ["/Dest (old)", "/Dest /new", `/Dest ${unicode("text")}`],
      (two, three) => `/Dests << /old ${two} >> /Names << /Dests << /Names [(new) ${three} (text) ${two}] >> >>`,
    );
    const { bytes, notices } = data(await pdf.append([plain, file]));
    expect(notices).toEqual([]);
    expect(await goals(bytes, 1)).toEqual(["page 2", "page 3", "page 2"]);
  });
  test("pdf.js finds the same pages before and after", async () => {
    const [a, b] = PAIRS["two Cyrillic letters in UTF-8"]!;
    const bytes = LISTS["the new list of places"]!(a, b);
    const targets = async (file: Uint8Array, page: number) => (await readPdfjs(file)).pages[page]!.annotations.map(({ target }) => target);
    expect(await targets(bytes, 0)).toEqual([2, 3]);
    expect(await targets(data(await pdf.rotatePages(bytes, { degrees: 90 })).bytes, 0)).toEqual([2, 3]);
    expect(await targets(data(await pdf.reorderPages(bytes, [1, 3, 2])).bytes, 0)).toEqual([3, 2]);
    expect(await targets(data(await pdf.append([plain, bytes])).bytes, 1)).toEqual([3, 4]);
  });
  test("only `source.ts` decodes names and texts", async () => {
    // It decodes each one once, counts every use, and keeps apart what differs.
    const found: string[] = [];
    for (const path of new Bun.Glob("*.ts").scanSync(import.meta.dir))
      if (!path.endsWith(".test.ts") && (await Bun.file(`${import.meta.dir}/${path}`).text()).includes(".decodeText(")) found.push(path);
    expect(found).toEqual(["source.ts"]);
  });
});
