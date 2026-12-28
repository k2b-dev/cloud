import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFObject, PDFRawStream, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfLeftOutNotice, type PdfNotice, type PdfPart, type PdfResult, pdf } from ".";
import { ENTRIES, LEFT_OUT, PAGE_ENTRIES } from "./entries";

const data = <T>(result: PdfResult<T>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const turn = async (bytes: Uint8Array) => data(await pdf.rotatePages(bytes, { degrees: 90 }));
const extract = async (bytes: Uint8Array, page: number): Promise<PdfPart> => data(await pdf.extractPages(bytes, [page]));
const reorder = async (bytes: Uint8Array, order = [2, 1]) => data(await pdf.reorderPages(bytes, order));
const removed = (entry: string): PdfNotice => ({ code: "document_entry_removed", entry });
/** A value with everything that it refers to, as one text. Pages have no content here, only their marks. */
const written = (document: PDFDocument, value: PDFObject | undefined, path: readonly unknown[] = []): string => {
  const found = value instanceof PDFRef ? document.context.lookup(value) : value;
  if (path.includes(found)) return "(seen)";
  const below = (item: PDFObject) => written(document, item, [...path, found]);
  if (found instanceof PDFArray) return `[${found.asArray().map(below).join(" ")}]`;
  if (found instanceof PDFRawStream) return `stream ${below(found.dict)}`;
  if (found instanceof PDFString || found instanceof PDFHexString) return `(${found.decodeText()})`;
  if (!(found instanceof PDFDict)) return String(found);
  const page = found.get(PDFName.of("Type")) === PDFName.of("Page");
  if (page && path.length > 0 && !path.some((above) => above instanceof PDFDict && above.has(PDFName.of("Count")))) return "page";
  return `<<${found
    .entries()
    .filter(([key]) => !page || !["Parent", "Contents", "Resources"].includes(key.decodeText()))
    .map(([key, item]) => `${key} ${below(item)}`)
    .sort()
    .join(" ")}>>`;
};
/** The version of the file and its catalog, and the value of one entry, named as in the table. */
const read = async (bytes: Uint8Array, entry = "") => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  let value: PDFObject | undefined = document.catalog;
  for (const key of entry.split(".").filter(Boolean)) value = value instanceof PDFDict ? value.lookup(PDFName.of(key)) : undefined;
  return {
    all: `${Buffer.from(bytes.subarray(0, 8))} ${written(document, document.catalog)}`,
    value: value && written(document, value),
  };
};

/** A file with one entry. `kept` is what the result has of an entry that is written anew. */
type Case = {
  value: string | ((parts: { page: number; link: number; field: string; draft: Draft }) => string);
  kept?: RegExp;
};
const SCRIPT = "<< /S /JavaScript /JS (var a;) >>";
const CASES: Record<string, Case> = {
  Type: { value: "/Catalog", kept: /\/Type \/Catalog/ },
  Version: { value: "/2.0", kept: /^%PDF-2\.0/ },
  Pages: { value: ({ draft }) => `${draft.tree} 0 R`, kept: /\/ID \(on the page\)/ },
  PageLabels: { value: "<< /Nums [0 << /P (mark) >>] >>", kept: /\/PageLabels .*\/P \(mark\)/ },
  Outlines: {
    value: ({ draft, page }) => {
      const [root, item] = [draft.pdf.reserve(), draft.pdf.reserve()];
      draft.pdf.set(root, `<< /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
      draft.pdf.set(item, `<< /Title (mark) /Parent ${root} 0 R /Dest [${page} 0 R /Fit] >>`);
      return `${root} 0 R`;
    },
    kept: /\/Outlines .*\/Title \(mark\)/,
  },
  Dests: { value: ({ page }) => `<< /mark [${page} 0 R /Fit] >>`, kept: /\/Dests <<\/mark \[page \/Fit\]>>/ },
  AF: { value: ({ draft }) => `[${draft.file("mark.txt", "mark")} 0 R]`, kept: /\/AF \[<<.*mark\.txt/ },
  OCProperties: {
    value: ({ draft }) => `<< /OCGs [${draft.pdf.add("<< /Type /OCG /Name (mark) >>")} 0 R] /D << >> >>`,
    kept: /\/OCGs \[<<\/Name \(mark\)/,
  },
  URI: { value: "<< /Base (https://example.com/mark/) >>" },
  Extensions: { value: "<< /ADBE << /BaseVersion /1.7 /ExtensionLevel 8 >> >>" },
  PageLayout: { value: "/TwoColumnLeft" },
  PageMode: { value: "/UseThumbs" },
  Threads: {
    value: ({ draft, page }) => {
      const [thread, bead] = [draft.pdf.reserve(), draft.pdf.reserve()];
      draft.pdf.set(thread, `<< /F ${bead} 0 R /I << /Title (mark) >> >>`);
      draft.pdf.set(bead, `<< /T ${thread} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${page} 0 R /R [0 0 9 9] >>`);
      return `[${thread} 0 R]`;
    },
  },
  StructTreeRoot: { value: "<< /Type /StructTreeRoot /RoleMap << /mark /P >> >>" },
  Metadata: {
    value: ({ draft }) => `${draft.pdf.stream("/Type /Metadata /Subtype /XML", "<mark/>")} 0 R`,
  },
  SpiderInfo: { value: "<< /V 1.0 >>" },
  PieceInfo: { value: "<< /Mark << /Private (mark) >> >>" },
  Requirements: { value: "[<< /Type /Requirement /S /EnableJavaScripts >>]" },
  NeedsRendering: { value: "true" },
  DSS: { value: "<< /Type /DSS /VRI << >> >>" },
  DPartRoot: { value: "<< /Type /DPartRoot /NodeNameList [/mark] >>" },
  Lang: { value: "(de-DE)" },
  MarkInfo: { value: "<< /Marked true >>" },
  OutputIntents: { value: "[<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier (mark) >>]" },
  ViewerPreferences: { value: "<< /PrintScaling /None /DisplayDocTitle true >>" },
  AA: { value: `<< /WP ${SCRIPT} >>` },
  OpenAction: { value: SCRIPT },
  Legal: { value: "<< /JavaScriptActions 0 >>" },
  Collection: { value: "<< /Type /Collection /View /T >>" },
  Perms: { value: "<< /DocMDP << /Type /Sig >> >>" },
  Names: { value: ({ page }) => `<< /Dests << /Names [(mark) [${page} 0 R /Fit]] >> >>`, kept: /\/Names \[\(mark\) \[page \/Fit\]\]/ },
  "Names.Dests": { value: ({ page }) => `<< /Names [(mark) [${page} 0 R /Fit]] >>`, kept: /\/Names \[\(mark\) \[page \/Fit\]\]/ },
  "Names.EmbeddedFiles": {
    value: ({ draft }) => `<< /Names [(mark) ${draft.file("mark.txt", "mark")} 0 R] >>`,
    kept: /\/EmbeddedFiles <<\/Names \[\(mark\) <<.*mark\.txt/,
  },
  "Names.AP": { value: "<< /Names [(mark) << >>] >>" },
  "Names.Pages": { value: "<< /Names [(mark) << >>] >>" },
  "Names.Templates": { value: "<< /Names [(mark) << >>] >>" },
  "Names.Renditions": { value: "<< /Names [(mark) << /S /MR >>] >>" },
  "Names.IDS": { value: "<< /Names [(mark) << /S /SPS >>] >>" },
  "Names.URLS": { value: "<< /Names [(mark) << /S /SPS >>] >>" },
  "Names.AlternatePresentations": { value: "<< /Names [(mark) << /Type /SlideShow >>] >>" },
  "Names.JavaScript": { value: `<< /Names [(mark) ${SCRIPT}] >>` },
  AcroForm: { value: ({ field }) => `<< /Fields [${field}] >>`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.Fields": { value: ({ field }) => `[${field}]`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.CO": { value: ({ field }) => `[${field}]`, kept: /\/CO \[<<[^>]*\/T \(mark\)/ },
  "AcroForm.SigFlags": { value: "3", kept: /\/SigFlags 1/ },
  "AcroForm.DR": { value: ({ draft }) => `<< /Font << /Mark ${draft.font} 0 R >> >>`, kept: /\/DR <<\/Font <<.*\/Mark <</ },
  "AcroForm.DA": { value: "(/Mark 7 Tf)", kept: /\/DA \(\/Mark 7 Tf\)/ },
  "AcroForm.Q": { value: "2", kept: /\/Q 2/ },
  "AcroForm.NeedAppearances": { value: "true", kept: /\/NeedAppearances true/ },
  "AcroForm.XFA": { value: "(mark)" },
};

/** One page with a relative link and, if `form` says so, a field. `value` is the value of the entry. */
const fileWith = (entry: string, value: Case["value"], { form = false, pages = 1 } = {}) => {
  const draft = new Draft("mark");
  const { pdf } = draft;
  const [page, link] = [pdf.reserve(), pdf.reserve()];
  const field = form ? `${pdf.add("<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (mark) >>")} 0 R` : "";
  pdf.set(link, "<< /Type /Annot /Subtype /Link /Rect [20 300 140 315] /A << /S /URI /URI (page) >> >>");
  draft.page({ annotations: [`${link} 0 R`, field], entries: "/ID (on the page)" }, page);
  for (let more = 1; more < pages; more++) draft.page();
  const text = typeof value === "string" ? value : value({ page, link, field, draft });
  const [part, key] = entry.split(".");
  if (entry === "Type" || entry === "Pages") return draft.build();
  const fields = part === "AcroForm" && key !== "Fields" ? `/Fields [${field}]` : "";
  return draft.build(key ? `/${part} << ${fields} /${key} ${text} >>` : `/${part} ${text}`);
};
const unknown = ["Unknown", "Names.Unknown", "AcroForm.Unknown"].map((entry): [string, Case] => [entry, { value: "(mark)" }]);

describe("entries that stand once in a file", () => {
  test("each entry of the table has a case", () => expect(Object.keys(CASES).sort()).toEqual([...ENTRIES.keys()].sort()));
  for (const [entry, { value, kept }] of [...Object.entries(CASES), ...unknown])
    test(`${entry} when no page moves`, async () => {
      const bytes = fileWith(entry, value, { form: entry.startsWith("AcroForm") });
      const { bytes: result, notices } = await turn(bytes);
      const [before, after] = [await read(bytes, entry), await read(result, entry)];
      const gone = ENTRIES.get(entry) === "gone";
      expect(notices).toEqual(gone ? [entry === "AcroForm.XFA" ? { code: "xfa_removed" } : removed(entry)] : []);
      expect(before.value).toBeDefined();
      if (kept) expect(after.all).toMatch(kept);
      else expect(after.value).toBe(gone ? undefined : before.value);
    });
  test("a page that is left out changes only entries that the table names", () => {
    for (const [entry, decision] of LEFT_OUT) if (decision !== ENTRIES.get(entry)) expect([entry, decision]).toEqual([entry, "gone"]);
  });
  /** What a file says when the page goes that these entries belong to. The other ones belong to the document. */
  const WITH_PAGE: Record<string, PdfLeftOutNotice[]> = {
    Outlines: [{ code: "bookmarks_removed", count: 1 }],
    Dests: [{ code: "destinations_removed", count: 1 }],
    Names: [{ code: "destinations_removed", count: 1 }],
    "Names.Dests": [{ code: "destinations_removed", count: 1 }],
    ...Object.fromEntries(
      [...ENTRIES.keys()]
        .filter((entry) => entry.startsWith("AcroForm") && entry !== "AcroForm.XFA")
        .map((entry): [string, PdfLeftOutNotice[]] => [entry, [{ code: "form_fields_removed", count: 1, fields: ["mark"] }]]),
    ),
    "AcroForm.XFA": [{ code: "form_fields_removed", count: 1, fields: ["mark"] }, { code: "xfa_removed" }],
  };
  for (const [entry, { value, kept }] of [...Object.entries(CASES), ...unknown])
    test(`${entry} when a page is left out`, async () => {
      const bytes = fileWith(entry, value, { form: entry.startsWith("AcroForm"), pages: 2 });
      const gone = (LEFT_OUT.get(entry) ?? "gone") === "gone";
      const said: PdfLeftOutNotice[] = gone ? [entry === "AcroForm.XFA" ? { code: "xfa_removed" } : removed(entry)] : [];
      // No page uses this layer.
      if (entry === "OCProperties") said.push({ code: "layers_removed", count: 1, layers: ["mark"] });
      // The entry belongs to page 1 or to the document.
      const { bytes: first, notices } = await extract(bytes, 1);
      expect(notices).toEqual(said);
      const [before, after] = [await read(bytes, entry), await read(first, entry)];
      if (gone) expect(after.value).toBeUndefined();
      // Without any list, viewers would show what a group of layers hides.
      else if (entry === "OCProperties") expect(after.value).toContain("/OCGs []");
      else if (kept) expect(after.all).toMatch(kept);
      else expect(after.value).toBe(before.value);
      const { bytes: second, notices: others } = await extract(bytes, 2);
      const missing = entry === "AcroForm.Unknown" ? WITH_PAGE.AcroForm! : [];
      const byCode = (list: readonly PdfLeftOutNotice[]) => list.toSorted((a, b) => a.code.localeCompare(b.code));
      expect(byCode(others)).toEqual(byCode(WITH_PAGE[entry] ?? [...missing, ...said]));
      const rest = await read(second, entry);
      if (gone) expect(rest.value).toBeUndefined();
      else if (entry === "OCProperties") expect(rest.value).toContain("/OCGs []");
      else if (WITH_PAGE[entry]) expect(rest.all).not.toContain("(mark)");
      else if (kept && entry !== "Pages") expect(rest.all).toMatch(kept);
    });
  /** Keys of fields and of their places on a page in ISO 32000-2. */
  const KEYS = `/FT /Tx /T (mark) /TU (for people) /TM (in exported data) /Ff 4096 /V (value) /DV (value) /DA (/Mark 9 Tf 0 g) /Q 2
    /DS (font: 9pt Helvetica) /RV (<body>value</body>) /Opt [(one) (two)] /TI 1 /I [0] /MaxLen 9 /Lock << /Action /All /P 1 >>
    /SV << /MDP << /P 1 >> >> /H /P /MK << /CA (caption) >> /A << /S /ResetForm >> /BS << /W 2 >> /AS /Off /NM (name)
    /AP << /N << /mark << >> >> >> /OC << /Type /OCG /Name (layer) >> /DR << /Font << /Mark FONT >> >>`;
  test("a form stays as it is, with everything that a field can have", async () => {
    const draft = new Draft("form");
    const level = draft.pdf.reserve();
    const field = draft.pdf.add(
      `<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /Parent ${level} 0 R ${KEYS.replace("FONT", `${draft.font} 0 R`)} >>`,
    );
    draft.pdf.set(level, `<< /T (level) /Kids [${field} 0 R] >>`);
    draft.page({ annotations: [`${field} 0 R`] });
    draft.page();
    const bytes = draft.build(
      `/AcroForm << /Fields [${level} 0 R] /CO [${field} 0 R] /NeedAppearances true /DA (/Mark 7 Tf) /Q 1 /DR << /Font << /Mark ${draft.font} 0 R >> /Encoding << >> >> >>`,
    );
    const before = await read(bytes, "AcroForm");
    expect(before.value).toContain("/TM (in exported data)");
    for (const { bytes: result, notices } of [await turn(bytes), await reorder(bytes)]) {
      expect(notices).toEqual([]);
      expect((await read(result, "AcroForm")).value).toBe(before.value!);
    }
  });
});

/**
 * What names pages by a position, a range or their order. ISO 32000-2 has no more in the catalog, in a page or in what hangs on
 * them. Every other entry refers to the page itself. That is so for articles too: a part of one names its page and the part
 * after it. `/Trans` and `/Dur` say how their own page appears, and `/StructParents` is a number in the list of tags.
 *
 * - Numbers in links, bookmarks, named places, jumps into attached files and `OpenAction`: they follow their page. One that is
 *   behind the last page still leads nowhere.
 * - `PageLabels`: written anew.
 * - `ViewerPreferences.PrintPageRange`, and `DPartRoot` with `DPart` of a page: gone when a page moves, with a notice.
 * - `StructTreeRoot`: names pages, but its order is the order for reading. A notice says that it stays.
 * - The mark for fast viewing in the web (`Linearized`): gone, it changes nothing for people.
 * - Private data (`PieceInfo`): stays, and only the program that wrote it knows what it says.
 * - Entries that the standard does not know: gone when a page moves, with a notice.
 */
describe("positions of pages", () => {
  test("each entry of the document says what a new order does to it", async () => {
    const special: Record<string, PdfNotice[]> = {
      DPartRoot: [removed("DPartRoot")],
      StructTreeRoot: [{ code: "reading_order_unchanged" }],
      Perms: [removed("Perms")],
      "AcroForm.XFA": [{ code: "xfa_removed" }],
    };
    for (const [entry, { value }] of [...Object.entries(CASES), ...unknown]) {
      const bytes = fileWith(entry, value, { form: entry.startsWith("AcroForm"), pages: 2 });
      const notices = ENTRIES.has(entry) ? (special[entry] ?? []) : [removed(entry)];
      expect({ entry, notices: (await reorder(bytes)).notices }).toEqual({ entry, notices });
      if (!ENTRIES.has(entry)) expect((await reorder(bytes, [1, 2])).notices).toEqual([]);
    }
  });
  test("each entry of a page, and one that nobody knows", async () => {
    const written = ["Type", "Parent", "Resources", "MediaBox", "Contents", "Annots"];
    const values: Record<string, string> = { Rotate: "90", UserUnit: "2", CropBox: "[0 0 90 90]", AA: "<< >>", Tabs: "/R" };
    for (const entry of [...PAGE_ENTRIES, "Unknown"]) {
      if (written.includes(entry)) continue;
      const draft = new Draft("page");
      draft.page({ entries: `/${entry} ${values[entry] ?? "<< /Example 1 >>"}` });
      draft.page();
      const { bytes, notices } = await reorder(draft.build());
      const gone = { DPart: "DPartRoot", Unknown: "Page.Unknown" }[entry];
      expect({ entry, notices }).toEqual({ entry, notices: gone ? [removed(gone)] : [] });
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      expect({ entry, kept: document.getPage(1).node.has(PDFName.of(entry)) }).toEqual({ entry, kept: !gone });
      expect((await turn(draft.build())).notices).toEqual([]);
    }
  });
  test("the parts of a mailing go when pages move", async () => {
    const draft = new Draft("letter");
    const { pdf: raw } = draft;
    const [root, node] = [raw.reserve(), raw.reserve()];
    const pages = [0, 1, 2, 3].map(() => raw.reserve());
    const parts = [0, 2].map((from) =>
      raw.add(`<< /Type /DPart /Parent ${node} 0 R /Start ${pages[from]} 0 R /End ${pages[from + 1]} 0 R /DPM << /Name (Recipient) >> >>`),
    );
    raw.set(node, `<< /Type /DPart /Parent ${root} 0 R /DParts [[${parts.map((part) => `${part} 0 R`).join(" ")}]] >>`);
    raw.set(root, `<< /Type /DPartRoot /DPartRootNode ${node} 0 R >>`);
    const jump = `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /GoToDp /Dp ${parts[1]} 0 R >> >>`;
    for (const [index, page] of pages.entries())
      draft.page({ entries: `/DPart ${parts[index >> 1]} 0 R`, annotations: index === 0 ? [jump] : [] }, page);
    const bytes = draft.build(`/DPartRoot ${root} 0 R`, { version: "2.0" });
    for (const order of [
      [1, 3, 2, 4],
      [4, 3, 2, 1],
    ]) {
      const { bytes: result, notices } = await reorder(bytes, order);
      expect(notices).toEqual([{ code: "links_removed", count: 1 }, removed("DPartRoot")]);
      expect((await read(result)).all).not.toMatch(/DPart|Recipient/);
    }
    // With the pages in their places, everything stays.
    const same = await reorder(bytes, [1, 2, 3, 4]);
    expect(same.notices).toEqual([]);
    expect((await read(same.bytes)).all.match(/\/End page/g)?.length).toBeGreaterThanOrEqual(2);
  });
  test("links, bookmarks, named places, jumps into attached files and the start of the document", async () => {
    const draft = new Draft("numbers");
    const { pdf: raw } = draft;
    const [root, item] = [raw.reserve(), raw.reserve()];
    raw.set(root, `<< /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
    raw.set(item, `<< /Title (mark) /Parent ${root} 0 R /Dest [1 /Fit] >>`);
    const file = draft.file("mark.txt", "mark");
    const pin = `<< /Type /Annot /Subtype /FileAttachment /Rect [9 9 20 20] /FS ${file} 0 R >>`;
    const links = ["/Dest [1 /Fit]", "/A << /S /GoTo /D [1 /Fit] >>", "/A << /S /GoToE /D [0 /Fit] /T << /R /C /P 1 /A 0 >> >>"].map(
      (target) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${target} >>`,
    );
    draft.page({ annotations: links });
    draft.page({ annotations: [pin], entries: "/ID (two)" });
    const bytes = draft.build(`/OpenAction [1 /Fit] /Outlines ${root} 0 R /Names << /Dests << /Names [(mark) [1 /Fit]] >> >>`);
    const { bytes: moved, notices } = await reorder(bytes);
    expect(notices).toEqual([]);
    const document = await PDFDocument.load(moved, { updateMetadata: false });
    const { context, catalog } = document;
    const annotations = document.getPage(1).node.lookup(PDFName.of("Annots"), PDFArray);
    const value = (start: PDFDict, ...keys: string[]) =>
      keys.reduce<PDFObject | undefined>((dict, key) => (context.lookup(dict) as PDFDict).get(PDFName.of(key)), start);
    const [one, two, three] = [0, 1, 2].map((index) => annotations.lookup(index, PDFDict));
    const names = context.lookup(value(catalog, "Names", "Dests", "Names"), PDFArray);
    const start = value(catalog, "OpenAction");
    const goals = [value(one!, "Dest"), value(two!, "A", "D"), value(catalog, "Outlines", "First", "Dest"), names.get(1), start];
    expect(goals.map((goal) => context.lookup(goal, PDFArray).get(0))).toEqual(goals.map(() => document.getPage(0).ref));
    expect(String(value(three!, "A", "T", "P"))).toBe("0");
  });
  test("a number behind the last page still leads nowhere", async () => {
    const make = (start: string) => {
      const draft = new Draft("old");
      const { pdf: raw } = draft;
      const [behind, inside] = [raw.add("3"), raw.add("1")];
      const link = (target: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${target} >>`;
      const lost = ["/Dest [3 /Fit]", "/A << /S /GoTo /D [4 /Fit] >>", "/Dest (gone)", "/Dest /older", `/Dest [${behind} 0 R /Fit]`];
      draft.page({
        annotations: [...lost, "/Dest [-1 /Fit]", "/Dest [0.5 /Fit]", "/Dest [1 /Fit]", `/Dest [${inside} 0 R /Fit]`, "/Dest (here)"].map(
          link,
        ),
      });
      draft.page();
      const root = raw.reserve();
      const items = ["/Dest [3 /Fit]", "/A << /S /GoTo /D [3 /Fit] >>", "/Dest (gone)", "/Dest [1 /Fit]"].map((target) => ({
        target,
        ref: raw.reserve(),
      }));
      for (const [index, { target, ref }] of items.entries()) {
        const [before, after] = [items[index - 1], items[index + 1]];
        const chain = `${before ? `/Prev ${before.ref} 0 R` : ""} ${after ? `/Next ${after.ref} 0 R` : ""}`;
        raw.set(ref, `<< /Title (chapter ${index}) /Parent ${root} 0 R ${target} ${chain} >>`);
      }
      raw.set(root, `<< /First ${items[0]!.ref} 0 R /Last ${items[3]!.ref} 0 R /Count 4 >>`);
      const names = "/Names << /Dests << /Names [(gone) [5 /Fit] (here) << /D [1 /Fit] >>] >> >> /Dests << /older [4 /Fit] >>";
      return draft.build(`/OpenAction ${start} /Outlines ${root} 0 R ${names}`);
    };
    for (const start of ["[3 /Fit]", "<< /S /GoTo /D [3 /Fit] >>"]) {
      const { bytes, notices } = await reorder(make(start));
      expect(notices).toEqual([]);
      const read = await readPdfjs(bytes);
      expect(read.bookmarks.at(-1)).toBe("0 chapter 3 -> 1");
      const targets = read.pages[1]!.annotations.map(({ target }) => target);
      expect(targets.slice(7)).toEqual([1, 1, 1]);
      // pdf.js gives the number as it stands in the file. The file has the pages 1 and 2.
      for (const target of targets.slice(0, 7)) expect([1, 2]).not.toContain(target);
    }
  });
  test("page labels stay with their pages, and the mark for fast viewing in the web goes", async () => {
    const draft = new Draft("labels");
    draft.pdf.add("<< /Linearized 1 /L 9 /H [9 9] /O 9 /E 9 /N 2 /T 9 /P 1 >>");
    for (let page = 0; page < 2; page++) draft.page();
    const { bytes } = await reorder(draft.build("/PageLabels << /Nums [0 << /P (a) >> 1 << /P (b) >>] >>"));
    const { all } = await read(bytes);
    expect(all).toContain("/PageLabels <</Nums [0 <</P (b)>> 1 <</P (a)>>]>>");
    expect(Buffer.from(bytes).toString("latin1")).not.toContain("Linearized");
  });
  test("the pages to print go when pages move", async () => {
    const draft = new Draft("print");
    for (let page = 0; page < 4; page++) draft.page();
    const bytes = draft.build("/ViewerPreferences << /PrintPageRange [1 1] /DisplayDocTitle true >>");
    const run = async (order: number[]) => {
      const { bytes: result, notices } = await reorder(bytes, order);
      return { notices, value: (await read(result, "ViewerPreferences")).value };
    };
    expect(await run([4, 3, 2, 1])).toEqual({
      notices: [removed("ViewerPreferences.PrintPageRange")],
      value: "<</DisplayDocTitle true>>",
    });
    expect(await run([1, 2, 3, 4])).toEqual({ notices: [], value: "<</DisplayDocTitle true /PrintPageRange [1 1]>>" });
  });
});
