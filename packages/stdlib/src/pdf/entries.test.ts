import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFObject, PDFRawStream, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { Draft, readable } from "../../test/pdf/collection";
import { asAppended } from "../../test/pdf/compare";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfAppendedFile, type PdfAppendNotice, pdf } from ".";
import { ACTIONS, ENTRIES, PAGE_ENTRIES } from "./entries";

const append = async (...files: Uint8Array[]): Promise<PdfAppendedFile> => {
  const result = await pdf.append(files);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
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

/** A file with one entry. `kept` is what an entry of all files leaves in the result. `field` is empty in a file without one. */
type Case = {
  value: string | ((parts: { page: number; link: number; field: string; draft: Draft }) => string);
  kept?: RegExp;
  /** The notices when the file is the first one, and when it is the second one, if they are not the usual ones. */
  notices?: [PdfAppendNotice[], PdfAppendNotice[]];
};
const SCRIPT = "<< /S /JavaScript /JS (var a;) >>";
/** The script in the first file counts for all files as well. */
const runs = (entry: string): Case["notices"] => [
  ["JavaScript", entry].map((entry) => ({ code: "document_entry_shared", document: 0, entry })),
  [{ code: "document_entry_removed", document: 1, entry }],
];
const code = (one: string) => [{ code: one, document: 1 } as PdfAppendNotice];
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
  URI: { value: "<< /Base (https://example.com/mark/) >>", kept: /\/URI \(https:\/\/example\.com\/mark\/page\)/ },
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
  StructTreeRoot: { value: "<< /Type /StructTreeRoot /RoleMap << /mark /P >> >>", notices: [[], code("tags_removed")] },
  Metadata: {
    value: ({ draft }) => `${draft.pdf.stream("/Type /Metadata /Subtype /XML", "<mark/>")} 0 R`,
    notices: [[], code("metadata_removed")],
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
  AA: { value: `<< /WP ${SCRIPT} >>`, notices: runs("AA") },
  OpenAction: { value: SCRIPT, notices: runs("OpenAction") },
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
  "Names.JavaScript": { value: `<< /Names [(mark) ${SCRIPT}] >>`, notices: runs("Names.JavaScript") },
  // Only the form of the first file is in the result.
  AcroForm: { value: ({ field }) => `<< /Fields [${field}] >>`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.Fields": { value: ({ field }) => `[${field}]`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.CO": { value: ({ field }) => `[${field}]`, kept: /\/CO \[<<[^>]*\/T \(mark\)/ },
  "AcroForm.SigFlags": { value: "3", kept: /\/SigFlags 1/ },
  "AcroForm.DR": { value: ({ draft }) => `<< /Font << /Mark ${draft.font} 0 R >> >>`, kept: /\/DR <<\/Font <<.*\/Mark <</ },
  "AcroForm.DA": { value: "(/Mark 7 Tf)", kept: /\/DA \(\/Mark 7 Tf\)/ },
  "AcroForm.Q": { value: "2", kept: /\/Q 2/ },
  "AcroForm.NeedAppearances": { value: "true", kept: /\/NeedAppearances true/ },
  "AcroForm.XFA": { value: "(mark)", notices: [[{ code: "xfa_removed", document: 0 }], code("xfa_removed")] },
};

/** One page with a relative link and, if `form` says so, a field. `value` is the value of the entry. */
const fileWith = (entry: string, value: Case["value"], { title = "mark", form = false, pages = 1 } = {}) => {
  const draft = new Draft(title);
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
/** A file that has none of the entries. */
const plain = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();

describe("entries that stand once in a file", () => {
  test("each entry of the table has a case", () => expect(Object.keys(CASES).sort()).toEqual([...ENTRIES.keys()].sort()));
  const unknown = ["Unknown", "Names.Unknown", "AcroForm.Unknown"].map((entry): [string, Case] => [entry, { value: "(mark)" }]);
  for (const [entry, { value, kept, notices }] of [...Object.entries(CASES), ...unknown])
    test(entry, async () => {
      const decision = ENTRIES.get(entry)?.decision ?? "gone";
      const form = entry.startsWith("AcroForm");
      const bytes = fileWith(entry, value, { form });
      const [first, second] = [await append(bytes, plain), await append(plain, fileWith(entry, value))];
      const [before, one, two] = [await read(bytes, entry), await read(first.bytes, entry), await read(second.bytes, entry)];
      const removed = (document: number): PdfAppendNotice => ({ code: "document_entry_removed", document, entry });
      const shared: PdfAppendNotice = { code: "document_entry_shared", document: 0, entry };
      expect([first.notices, second.notices]).toEqual(
        notices ??
          {
            each: [[], []],
            first: [[], [removed(1)]],
            all: [[shared], [removed(1)]],
            gone: [[removed(0)], [removed(1)]],
          }[decision],
      );
      expect(before.value).toBeDefined();
      if (form) expect(two.all).not.toContain("/AcroForm");
      if (kept) for (const { all } of form ? [one] : [one, two]) expect(all).toMatch(kept);
      else expect([one.value, two.value]).toEqual([decision === "gone" ? undefined : before.value, undefined]);
    });
  /** Two copies of a file have the same value. This is right for both only when it names nothing in the file. */
  for (const [entry, { value }] of Object.entries(CASES))
    test(`${entry} in two copies of a file`, async () => {
      const bytes = fileWith(entry, value);
      const about = (list: readonly PdfAppendNotice[]) => list.filter((notice) => "entry" in notice && notice.entry === entry);
      const usual = [...about((await append(bytes, plain)).notices), ...about((await append(plain, bytes)).notices)];
      expect(about((await append(bytes, bytes)).notices)).toEqual(ENTRIES.get(entry)!.general ? [] : usual);
    });
  test("pages, fields and scripts are never the same in two files", () => {
    const general = [...ENTRIES].flatMap(([entry, row]) => (row.general ? [entry] : []));
    expect(general.join()).toBe(
      "Extensions,PageLayout,PageMode,NeedsRendering,Lang,MarkInfo,OutputIntents,ViewerPreferences,AcroForm.DA,AcroForm.Q,AcroForm.NeedAppearances",
    );
  });
  test("one file keeps its unknown entries and all of its settings", async () => {
    for (const [entry, { value }] of [...unknown, ["URI", CASES.URI!] as const]) {
      const bytes = fileWith(entry, value);
      const result = await pdf.rotatePages(bytes, { degrees: 90 });
      if (!result.ok) throw new Error(result.error.message);
      expect(result.data.notices).toEqual([]);
      expect((await read(result.data.bytes, entry)).value).toBe((await read(bytes, entry)).value!);
    }
  });
  test("values that do nothing to the pages of other files", async () => {
    const run = async (entry: string, value: Case["value"]) => (await append(fileWith(entry, value), plain)).notices;
    expect(await run("ViewerPreferences", "<< /DisplayDocTitle true /FitWindow true >>")).toEqual([]);
    expect(await run("MarkInfo", "<< /Marked false >>")).toEqual([]);
    expect(await run("OpenAction", ({ page }) => `[${page} 0 R /Fit]`)).toEqual([]);
    expect(await run("OpenAction", ({ page }) => `<< /S /GoTo /D [${page} 0 R /Fit] >>`)).toEqual([]);
    expect(await run("OpenAction", ({ page }) => `<< /S /GoTo /D [${page} 0 R /Fit] /Next ${SCRIPT} >>`)).toHaveLength(2);
  });
  test("nothing to report when all files say the same", async () => {
    const [one, two, other] = ["(de-DE)", "(de-DE)", "(en-GB)"].map((value, index) => fileWith("Lang", value, { title: `file ${index}` }));
    expect((await append(one!, two!)).notices).toEqual([]);
    expect((await append(one!, two!, other!)).notices).toEqual([
      { code: "document_entry_shared", document: 0, entry: "Lang" },
      { code: "document_entry_removed", document: 2, entry: "Lang" },
    ]);
  });
  test("one list of layers for files that use it for different work", async () => {
    const layers = (intent: string) =>
      fileWith("OCProperties", ({ draft }) => `<< /OCGs [${draft.pdf.add("<< /Name (x) >>")} 0 R] /D << ${intent} >> >>`, {
        title: `x${intent.length}`,
      });
    const [view, usual, design] = [layers("/Intent /View"), layers(""), layers("/Intent /Design")];
    expect((await append(view, usual)).notices).toEqual([]);
    expect((await append(plain, usual, design)).notices).toEqual([
      { code: "document_entry_shared", document: 1, entry: "OCProperties.D.Intent" },
      { code: "document_entry_removed", document: 2, entry: "OCProperties.D.Intent" },
    ]);
  });
});

/** The value of each entry `key` of the actions in the result, in the order of the pages. */
const actionsOf = async (bytes: Uint8Array) => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  return document.getPages().flatMap(({ node }) =>
    (node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.asArray() ?? []).flatMap((item) => {
      const action = document.context.lookup(item, PDFDict).lookupMaybe(PDFName.of("A"), PDFDict);
      return action ? [written(document, action)] : [];
    }),
  );
};
/** A page with one link for each action and, if `form` says so, a field. */
const linking = (title: string, actions: readonly string[], { catalog = "", form = false } = {}) => {
  const draft = new Draft(title);
  const field = form ? `${draft.pdf.add("<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (mark) >>")} 0 R` : "";
  const [page, note] = [draft.pdf.reserve(), draft.pdf.add("<< /Type /Annot /Subtype /Square /Rect [20 20 40 40] >>")];
  const mailing = draft.pdf.add(`<< /Type /DPart /Start ${page} 0 R >>`);
  const parts: Record<string, number> = { PAGE: page, NOTE: note, MAILING: mailing };
  const links = actions.map((action) => {
    const text = action.replace(/PAGE|NOTE|MAILING/g, (part) => `${parts[part]} 0 R`);
    return draft.pdf.add(`<< /Type /Annot /Subtype /Link /Rect [20 300 140 315] /A << /Type /Action ${text} >> >>`);
  });
  draft.page({ annotations: [...[...links, note].map((number) => `${number} 0 R`), field] }, page);
  return draft.build(`${form ? `/AcroForm << /Fields [${field}] >>` : ""} ${catalog}`);
};

describe("a link or a button acts on its own file", () => {
  const links = (texts: readonly string[], base?: string, title = "links") =>
    linking(
      title,
      texts.map((text) => `/S /URI /URI (${text})`),
      { catalog: base === undefined ? "" : `/URI << /Base (${base}) >>` },
    );
  const targets = async (bytes: Uint8Array) => (await actionsOf(bytes)).map((action) => /\/URI \((.*)\)>>$/.exec(action)?.[1]);
  test("relative links keep the start that their own file gives them", async () => {
    const texts = ["page.html", "../up?a=1#b", "/top", "#part", "https://example.org/full", "mailto:ada@example.org", "www.example.org"];
    const one = links(texts, "https://example.com/one/index.html", "one");
    const two = links(["page.html"], "https://example.net/two/", "two");
    const none = links(["page.html"], undefined, "none");
    const full = [
      "https://example.com/one/page.html",
      "https://example.com/up?a=1#b",
      "https://example.com/top",
      "https://example.com/one/index.html#part",
      ...texts.slice(4),
    ];
    const result = await append(one, two, none);
    expect(result.notices).toEqual([]);
    expect(await targets(result.bytes)).toEqual([...full, "https://example.net/two/page.html", "page.html"]);
    const back = await append(none, one);
    expect(back.notices).toEqual([]);
    expect(await targets(back.bytes)).toEqual(["page.html", ...full]);
    for (const { bytes } of [result, back]) expect((await read(bytes, "URI")).value).toBeUndefined();
  });
  test("a damaged link that has a name for its address keeps the start too", async () => {
    const file = linking("name", ["/S /URI /URI /page.html"], { catalog: "/URI << /Base (https://example.com/docs/) >>" });
    for (const files of [
      [file, plain],
      [plain, file],
    ]) {
      const result = await append(...files);
      expect(result.notices).toEqual([]);
      expect(await targets(result.bytes)).toEqual(["https://example.com/page.html"]);
    }
  });
  test("letters outside ASCII, and a start that is no address", async () => {
    const utf8 = Buffer.from("größe.html").toString("latin1");
    expect(await targets((await append(links([utf8], "https://example.com/"), plain)).bytes)).toEqual([
      "https://example.com/gr%C3%B6%C3%9Fe.html",
    ]);
    const removed: PdfAppendNotice[] = [{ code: "document_entry_removed", document: 0, entry: "URI" }];
    expect((await append(links(["page.html"], "no address"), plain)).notices).toEqual(removed);
    expect((await append(links(["gr\xf6\xdfe.html"], "https://example.com/"), plain)).notices).toEqual(removed);
    expect((await append(links(["https://example.org"], "no address"), plain)).notices).toEqual([]);
  });
  test("links to another file have no start address in the result", async () => {
    const link = (action: string, { base = true } = {}) =>
      linking("files", [action], { catalog: base ? "/URI << /Base (https://example.com/docs/) >>" : "" });
    const start = (document: number): PdfAppendNotice => ({ code: "document_entry_removed", document, entry: "URI" });
    for (const kind of ["GoToR", "Launch"]) {
      const place = kind === "GoToR" ? "/D [0 /Fit]" : "";
      for (const file of ["(terms.pdf)", "<< /Type /Filespec /F (terms.pdf) /UF <FEFF0074> >>", "<< /DOS (terms.pdf) >>"]) {
        const bytes = link(`/S /${kind} /F ${file} ${place}`);
        expect((await append(bytes, plain)).notices).toEqual([start(0)]);
        expect((await append(plain, bytes)).notices).toEqual([start(1)]);
        const twice = await append(bytes, bytes);
        expect(twice.notices).toEqual([start(0), start(1)]);
        // The target itself stays, because other viewers look for the file beside the document.
        expect(await actionsOf(twice.bytes)).toEqual([...(await actionsOf(bytes)), ...(await actionsOf(bytes))]);
        const turned = await pdf.rotatePages(bytes, { degrees: 90 });
        expect(turned.ok && turned.data.notices).toEqual([]);
      }
      const same = [
        link(`/S /${kind} /F (terms.pdf) ${place}`, { base: false }),
        link(`/S /${kind} /F (https://example.org/terms.pdf) ${place}`),
        link(`/S /${kind} /F << /FS /URL /F (https://example.org/terms.pdf) >> ${place}`),
        link(`/S /${kind} ${place}`),
      ];
      for (const bytes of same)
        for (const files of [
          [bytes, plain],
          [plain, bytes],
        ])
          expect((await append(...files)).notices).toEqual([]);
    }
  });
  /** `second` are the notices when the file is the second one. Then `value` names a comment, because that file has no field. */
  type ActionCase = { value: string; second?: PdfAppendNotice[] };
  const lost = (document: number): PdfAppendNotice => ({ code: "links_removed", document, count: 1 });
  // Of an appended file, articles and the parts of a mailing go, and with them what names one.
  const KINDS: Record<string, ActionCase> = {
    GoTo: { value: "/D [PAGE /Fit]" },
    GoToR: { value: "/F (other.pdf) /D [0 /Fit]" },
    GoToE: { value: "/F (other.pdf) /D [0 /Fit]" },
    GoToDp: { value: "/Dp MAILING", second: [lost(1)] },
    Launch: { value: "/F (other.txt)" },
    Thread: { value: "/D 0", second: [lost(1)] },
    URI: { value: "/URI (https://example.com/)" },
    Sound: { value: "/Volume 0.5" },
    Movie: { value: "/Annotation NOTE" },
    Hide: { value: "/T NOTE" },
    SubmitForm: { value: "/F (https://example.com/) /Fields [(mark)]" },
    ResetForm: { value: "/Fields [(mark)]" },
    SetOCGState: { value: "/State []" },
    Rendition: { value: "/OP 1 /AN NOTE" },
    Trans: { value: "/Trans << /S /Dissolve >>" },
    GoTo3DView: { value: "/TA NOTE /V /F" },
    RichMediaExecute: { value: "/TA NOTE" },
    Named: { value: "/N /LastPage" },
    JavaScript: { value: "/JS (mark)" },
    ImportData: { value: "/F (data.fdf)" },
  };
  test("each kind of action has a case", () => expect(Object.keys(KINDS).sort()).toEqual([...ACTIONS.keys()].sort()));
  for (const [kind, { value, second }] of [...Object.entries(KINDS), ["Unknown", { value: "" }] as [string, ActionCase]])
    test(`an action of the kind ${kind}`, async () => {
      const decision = ACTIONS.get(kind) ?? "gone";
      const [bytes, other] = [true, false].map((form) => linking("kinds", [`/S /${kind} ${value}`], { form })) as [Uint8Array, Uint8Array];
      const shared: PdfAppendNotice = { code: "document_entry_shared", document: 0, entry: kind };
      const [one, two] = {
        each: [[], []],
        first: [[], [lost(1)]],
        all: [[shared], [{ ...shared, document: 1 }]],
        gone: [[lost(0)], [lost(1)]],
      }[decision];
      for (const [files, notices] of [
        [[bytes, plain], one],
        [[plain, other], second ?? two],
      ] as const) {
        const result = await append(...files);
        expect(result.notices).toEqual([...notices!]);
        const stays = !notices!.some((notice) => notice.code === "links_removed");
        expect(await actionsOf(result.bytes)).toEqual(stays ? await actionsOf(bytes) : []);
      }
      // One file alone keeps every action.
      const alone = await pdf.rotatePages(bytes, { degrees: 90 });
      expect(alone.ok && alone.data.notices).toEqual([]);
      expect(alone.ok && (await actionsOf(alone.data.bytes))).toEqual(await actionsOf(bytes));
    });
  test("actions that need no notice, and more that do", async () => {
    const run = async (action: string) => (await append(plain, linking("x", [action]))).notices;
    const script: PdfAppendNotice[] = [{ code: "document_entry_shared", document: 1, entry: "JavaScript" }];
    expect(await run("/S /Named /N /NextPage")).toEqual([]);
    expect(await run("/S /Rendition /JS (mark)")).toEqual(script);
    expect(await run("/S /Movie /T (title)")).toEqual([lost(1)]);
    // The fields of the first file belong to its own buttons only.
    expect(await run("/S /Hide /T (mark)")).toEqual([lost(1)]);
    const both = await append(linking("form", [], { form: true }), linking("x", ["/S /Hide /T [NOTE (mark)]"]));
    expect(both.notices).toEqual([lost(1)]);
    expect((await actionsOf(both.bytes))[0]).toContain("/Subtype /Square");
    expect((await actionsOf(both.bytes))[0]).not.toContain("(mark)");
    const sends = linking("form", ["/S /SubmitForm /F (https://example.com/) /Flags 256"], { form: true });
    expect((await append(sends, plain)).notices).toEqual([{ code: "document_entry_shared", document: 0, entry: "SubmitForm" }]);
    // What a lost action starts afterwards stays.
    const { bytes } = await append(plain, linking("x", ["/S /Unknown /Next << /S /URI /URI (https://example.com/) >>"]));
    expect((await actionsOf(bytes))[0]).toContain("(https://example.com/)");
  });
});

describe("only the first file can have form fields", () => {
  /** Keys of fields and of their places on a page in ISO 32000-2. */
  const KEYS = `/FT /Tx /T (mark) /TU (for people) /TM (in exported data) /Ff 4096 /V (value) /DV (value) /DA (/Mark 9 Tf 0 g) /Q 2
    /DS (font: 9pt Helvetica) /RV (<body>value</body>) /Opt [(one) (two)] /TI 1 /I [0] /MaxLen 9 /Lock << /Action /All /P 1 >>
    /SV << /MDP << /P 1 >> >> /H /P /MK << /CA (caption) >> /A << /S /ResetForm >> /BS << /W 2 >> /AS /Off /NM (name)
    /AP << /N << /mark << >> >> >> /OC << /Type /OCG /Name (layer) >> /DR << /Font << /Mark FONT >> >>`;
  test("its form stays as it is, whatever comes behind it", async () => {
    const draft = new Draft("form");
    const level = draft.pdf.reserve();
    const field = draft.pdf.add(
      `<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /Parent ${level} 0 R ${KEYS.replace("FONT", `${draft.font} 0 R`)} >>`,
    );
    draft.pdf.set(level, `<< /T (level) /Kids [${field} 0 R] >>`);
    draft.page({ annotations: [`${field} 0 R`] });
    const bytes = draft.build(
      `/AcroForm << /Fields [${level} 0 R] /CO [${field} 0 R] /NeedAppearances true /DA (/Mark 7 Tf) /Q 1 /DR << /Font << /Mark ${draft.font} 0 R >> /Encoding << >> >> >>`,
    );
    const result = await append(bytes, linking("other", ["/S /ResetForm"], { catalog: "/AcroForm << /Fields [] /Q 2 >>" }));
    expect(result.notices).toEqual([
      { code: "links_removed", document: 1, count: 1 },
      { code: "document_entry_removed", document: 1, entry: "AcroForm.Q" },
    ]);
    const [before, after] = [await read(bytes, "AcroForm"), await read(result.bytes, "AcroForm")];
    expect(before.value).toContain("/TM (in exported data)");
    expect(after.value).toBe(before.value!);
  });
  test("a later file with a field is refused, also when no form lists the field", async () => {
    const files = new Map(readable().map(({ name, bytes }) => [name, bytes]));
    const refusal = async (...list: Uint8Array[]) => {
      const result = await pdf.append(list);
      return result.ok ? "ok" : `${result.error.code} ${result.error.status} ${result.error.document}`;
    };
    for (const name of ["form", "form-odd", "signed", "signed-unlisted", "field-unlisted", "fields-without-a-name", "xfa-static"])
      expect(`${name}: ${await refusal(plain, plain, files.get(name)!)}`).toBe(`${name}: FORM_NOT_FIRST 422 2`);
    // A form keeps fields whose page another program took out.
    const draft = new Draft("no page");
    draft.page();
    const field = draft.pdf.add("<< /FT /Tx /T (mark) >>");
    expect(await refusal(plain, draft.build(`/AcroForm << /Fields [${field} 0 R] >>`))).toBe("FORM_NOT_FIRST 422 1");
    // Then no order helps, whether the first file is one of them or not.
    const [form, signed] = [files.get("form")!, files.get("signed")!];
    expect(await refusal(form, plain, signed)).toBe("SEVERAL_FORMS 422 2");
    expect(await refusal(plain, form, plain, signed)).toBe("SEVERAL_FORMS 422 3");
    expect(await refusal(form, form)).toBe("SEVERAL_FORMS 422 1");
    const messages = await Promise.all([pdf.append([plain, form]), pdf.append([form, signed])]);
    expect(messages.map((result) => !result.ok && result.error.message)).toEqual([
      "This file has form fields, so it must be the first one.",
      "Only one of the files can have form fields.",
    ]);
    expect(await refusal(files.get("form")!, plain, fileWith("AcroForm.Q", "2"))).toBe("ok");
  });
  test("a file is refused for its fields exactly when `inspect` lists one", async () => {
    const same = async (name: string, bytes: Uint8Array) => {
      const info = await pdf.inspect(bytes);
      if (!info.ok || info.data.protection === "password") throw new Error(`${name}: nothing to compare`);
      const { fields } = info.data;
      const result = await pdf.append([plain, bytes]);
      expect({ name, refusal: result.ok ? "ok" : result.error.code }).toEqual({
        name,
        refusal: fields.length > 0 ? "FORM_NOT_FIRST" : "ok",
      });
      return fields;
    };
    const counts = new Set<boolean>();
    for (const { name, bytes } of readable()) {
      const fields = await same(name, bytes);
      counts.add(fields.length > 0);
      if (name === "fields-without-a-name")
        expect(fields.map(({ name, kind }) => `${kind}:${name}`)).toEqual(["text:", "other:", "other:"]);
    }
    expect(counts.size).toBe(2);
    // Fields as damaged files have them. SELF is the field and OTHER another one that names it.
    for (const entries of [
      "",
      "/Subtype /Widget",
      "/Subtype /Widget /T ()",
      "/Subtype /Widget /T 5",
      "/FT /Sig /V << /Type /Sig >>",
      "/T (a) /Kids [SELF]",
      "/T (a) /Kids [OTHER]",
      "/Kids [OTHER]",
      "/T (a) /Kids [<< /T 5 >>]",
      "/Subtype /Square /T (author)",
    ])
      for (const [inForm, onPage] of [
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const draft = new Draft("field");
        const [self, other] = [draft.pdf.reserve(), draft.pdf.reserve()];
        const fill = (text: string) => text.replaceAll("SELF", `${self} 0 R`).replaceAll("OTHER", `${other} 0 R`);
        draft.pdf.set(self, fill(`<< /Type /Annot /Rect [20 100 140 118] ${entries} >>`));
        draft.pdf.set(other, fill("<< /T (b) /Parent SELF /Kids [SELF] >>"));
        draft.page({ annotations: onPage ? [`${self} 0 R`] : [] });
        await same(`${entries} ${inForm} ${onPage}`, draft.build(inForm ? `/AcroForm << /Fields [${self} 0 R] >>` : ""));
      }
  });
});

/**
 * What names pages by a position, a range or their order. ISO 32000-2 has no more in the catalog, in a page or in what hangs on
 * them. Every other entry refers to the page itself. That is so for articles too: a part of one names its page and the part
 * after it. `/Trans` and `/Dur` say how their own page appears, and `/StructParents` is a number in the list of tags.
 *
 * - Numbers in links, bookmarks, named places, jumps into attached files and `OpenAction`: they follow their page. One that is
 *   behind the last page of its file goes when files are appended, with a notice. It would count on into the next file.
 * - `PageLabels`: written anew.
 * - `ViewerPreferences.PrintPageRange`, and `DPartRoot` with `DPart` of a page: gone when a page moves, with a notice.
 * - `StructTreeRoot`: names pages, but its order is the order for reading. A notice says that it stays.
 * - The mark for fast viewing in the web (`Linearized`): gone, it changes nothing for people.
 * - Private data (`PieceInfo`): stays, and only the program that wrote it knows what it says.
 * - Entries that the standard does not know: gone when a page moves or files are appended, with a notice.
 */
describe("positions of pages", () => {
  const swap = async (bytes: Uint8Array, order = [2, 1]) => {
    const result = await pdf.reorderPages(bytes, order);
    if (!result.ok) throw new Error(result.error.message);
    return asAppended(result.data);
  };
  const removed = (entry: string): PdfAppendNotice => ({ code: "document_entry_removed", document: 0, entry });
  const unknown = ["Unknown", "Names.Unknown", "AcroForm.Unknown"].map((entry): [string, Case] => [entry, { value: "(mark)" }]);
  test("each entry of the document says what a new order does to it", async () => {
    const special: Record<string, PdfAppendNotice[]> = {
      DPartRoot: [removed("DPartRoot")],
      StructTreeRoot: [{ code: "reading_order_unchanged", document: 0 }],
      Perms: [removed("Perms")],
      "AcroForm.XFA": [{ code: "xfa_removed", document: 0 }],
    };
    for (const [entry, { value }] of [...Object.entries(CASES), ...unknown]) {
      const bytes = fileWith(entry, value, { form: entry.startsWith("AcroForm"), pages: 2 });
      const notices = ENTRIES.has(entry) ? (special[entry] ?? []) : [removed(entry)];
      expect({ entry, notices: (await swap(bytes)).notices }).toEqual({ entry, notices });
      if (!ENTRIES.has(entry)) expect((await swap(bytes, [1, 2])).notices).toEqual([]);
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
      const { bytes, notices } = await swap(draft.build());
      const gone = { DPart: "DPartRoot", Unknown: "Page.Unknown" }[entry];
      expect({ entry, notices }).toEqual({ entry, notices: gone ? [removed(gone)] : [] });
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      expect({ entry, kept: document.getPage(1).node.has(PDFName.of(entry)) }).toEqual({ entry, kept: !gone });
      const turned = await pdf.rotatePages(draft.build(), { degrees: 90 });
      expect(turned).toMatchObject({ ok: true, data: { notices: [] } });
      // Behind another file or in front of it, an entry that nobody knows goes with a notice.
      const file = draft.build();
      const plain = new Draft("other");
      plain.page();
      const result = await pdf.append([file, plain.build()]);
      if (!result.ok) throw new Error(result.error.message);
      const front = result.data;
      const lost = entry === "Unknown" ? [removed("Page.Unknown")] : [];
      expect({ entry, notices: front.notices }).toEqual({ entry, notices: lost });
      const joined = await PDFDocument.load(front.bytes, { updateMetadata: false });
      expect({ entry, kept: joined.getPage(0).node.has(PDFName.of(entry)) }).toEqual({ entry, kept: entry !== "Unknown" });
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
      const { bytes: result, notices } = await swap(bytes, order);
      expect(notices).toEqual([{ code: "links_removed", document: 0, count: 1 }, removed("DPartRoot")]);
      expect((await read(result)).all).not.toMatch(/DPart|Recipient/);
    }
    // With the pages in their places, everything stays.
    const same = await swap(bytes, [1, 2, 3, 4]);
    const behind = await append(bytes, plain);
    for (const { bytes: result, notices } of [same, behind]) {
      expect(notices).toEqual([]);
      expect((await read(result)).all.match(/\/End page/g)?.length).toBeGreaterThanOrEqual(2);
    }
    expect((await append(plain, bytes)).notices).toEqual([
      { code: "links_removed", document: 1, count: 1 },
      { code: "document_entry_removed", document: 1, entry: "DPartRoot" },
    ]);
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
    const moved = await pdf.reorderPages(bytes, [2, 1]);
    if (!moved.ok) throw new Error(moved.error.message);
    const cases = [
      [moved.data, 0, 1, true],
      [await append(plain, bytes), 2, 1, false],
    ] as const;
    for (const [{ bytes, notices }, position, from, first] of cases) {
      expect(notices).toEqual(first ? [] : [{ code: "document_entry_removed", document: 1, entry: "OpenAction" }]);
      const document = await PDFDocument.load(bytes, { updateMetadata: false });
      const { context, catalog } = document;
      const page = document.getPage(position).ref;
      const annotations = document.getPage(from).node.lookup(PDFName.of("Annots"), PDFArray);
      const value = (start: PDFDict, ...keys: string[]) =>
        keys.reduce<PDFObject | undefined>((dict, key) => (context.lookup(dict) as PDFDict).get(PDFName.of(key)), start);
      const goal = (found: PDFObject | undefined) => context.lookup(found, PDFArray).get(0);
      const [one, two, three] = [0, 1, 2].map((index) => annotations.lookup(index, PDFDict));
      const names = context.lookup(value(catalog, "Names", "Dests", "Names"), PDFArray);
      const goals = [value(one!, "Dest"), value(two!, "A", "D"), value(catalog, "Outlines", "First", "Dest"), names.get(1)];
      if (first) goals.push(value(catalog, "OpenAction"));
      expect(goals.map(goal)).toEqual(goals.map(() => page));
      expect(String(value(three!, "A", "T", "P"))).toBe(String(position));
    }
  });
  test("a number behind the last page leads nowhere, and never to a page of another file", async () => {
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
    const other = (() => {
      const draft = new Draft("other");
      for (let page = 0; page < 5; page++) draft.page();
      return draft.build();
    })();
    const none = Array.from({ length: 7 }, () => undefined);
    const lost = (document: number, links: number): PdfAppendNotice[] => [
      { code: "bookmarks_removed", document, count: 3 },
      { code: "destinations_removed", document, count: 2 },
      { code: "links_removed", document, count: links },
    ];
    for (const start of ["[3 /Fit]", "<< /S /GoTo /D [3 /Fit] >>"]) {
      const bytes = make(start);
      const front = await append(bytes, other);
      expect(front.notices).toEqual(lost(0, 8));
      expect((await read(front.bytes, "OpenAction")).value).toBeUndefined();
      const first = await readPdfjs(front.bytes);
      expect(first.bookmarks).toEqual(["0 chapter 3 -> 2"]);
      expect(first.pages[0]!.annotations.map(({ target }) => target)).toEqual([...none, 2, 2, 2]);
      const behind = await append(other, bytes);
      expect(behind.notices).toEqual([...lost(1, 7), { code: "document_entry_removed", document: 1, entry: "OpenAction" }]);
      const second = await readPdfjs(behind.bytes);
      expect(second.bookmarks).toEqual(["0 chapter 3 -> 7"]);
      expect(second.pages[5]!.annotations.map(({ target }) => target)).toEqual([...none, 7, 7, 7]);
      // Alone, the file has as many pages as before, so such a number still leads nowhere.
      const swapped = await swap(bytes);
      expect(swapped.notices).toEqual([]);
      const alone = await readPdfjs(swapped.bytes);
      expect(alone.bookmarks.at(-1)).toBe("0 chapter 3 -> 1");
      expect(alone.pages[1]!.annotations.map(({ target }) => target).slice(-3)).toEqual([1, 1, 1]);
    }
  });
  test("page labels stay with their pages, and the mark for fast viewing in the web goes", async () => {
    const draft = new Draft("labels");
    draft.pdf.add("<< /Linearized 1 /L 9 /H [9 9] /O 9 /E 9 /N 2 /T 9 /P 1 >>");
    for (let page = 0; page < 2; page++) draft.page();
    const result = await pdf.reorderPages(draft.build("/PageLabels << /Nums [0 << /P (a) >> 1 << /P (b) >>] >>"), [2, 1]);
    if (!result.ok) throw new Error(result.error.message);
    const { all } = await read(result.data.bytes);
    expect(all).toContain("/PageLabels <</Nums [0 <</P (b)>> 1 <</P (a)>>]>>");
    expect(Buffer.from(result.data.bytes).toString("latin1")).not.toContain("Linearized");
  });
  test("the pages to print go when pages move", async () => {
    const draft = new Draft("print");
    for (let page = 0; page < 4; page++) draft.page();
    const bytes = draft.build("/ViewerPreferences << /PrintPageRange [1 1] /DisplayDocTitle true >>");
    const run = async (order: number[]) => {
      const result = await pdf.reorderPages(bytes, order);
      if (!result.ok) throw new Error(result.error.message);
      return { notices: result.data.notices, value: (await read(result.data.bytes, "ViewerPreferences")).value };
    };
    expect(await run([4, 3, 2, 1])).toEqual({
      notices: [{ code: "document_entry_removed", entry: "ViewerPreferences.PrintPageRange" }],
      value: "<</DisplayDocTitle true>>",
    });
    expect(await run([1, 2, 3, 4])).toEqual({ notices: [], value: "<</DisplayDocTitle true /PrintPageRange [1 1]>>" });
    expect((await append(bytes, bytes)).notices).toEqual([
      { code: "document_entry_shared", document: 0, entry: "ViewerPreferences" },
      { code: "document_entry_removed", document: 1, entry: "ViewerPreferences" },
    ]);
    // After appending, the pages of the first file keep their positions.
    expect((await append(bytes, plain)).notices).toEqual([{ code: "document_entry_shared", document: 0, entry: "ViewerPreferences" }]);
    expect((await append(plain, bytes)).notices).toEqual([{ code: "document_entry_removed", document: 1, entry: "ViewerPreferences" }]);
  });
});

/** PDF 2.0 lets a view name a tag in place of a page. The tags of an appended file are not in the result. */
describe("a target that names a tag", () => {
  /** Page 1 has a link for each target, and the catalog a bookmark for each. The tags name page 2, or no page at all. */
  const tagged = (targets: readonly string[], places: readonly string[] = []) => {
    const draft = new Draft("tagged");
    const { pdf: raw } = draft;
    const [one, two, root, own, above, untyped, empty] = Array.from({ length: 7 }, () => raw.reserve()) as [
      number,
      ...[number, number, number, number, number, number],
    ];
    raw.set(root, `<< /Type /StructTreeRoot /K [${above} 0 R ${untyped} 0 R ${empty} 0 R] >>`);
    raw.set(above, `<< /Type /StructElem /S /Sect /P ${root} 0 R /K [${own} 0 R] >>`);
    raw.set(own, `<< /Type /StructElem /S /P /P ${above} 0 R /Pg ${two} 0 R /K 0 >>`);
    raw.set(untyped, `<< /S /P /P ${root} 0 R /Pg ${two} 0 R /K 1 >>`);
    raw.set(empty, `<< /Type /StructElem /S /P /P ${root} 0 R >>`);
    const parts: Record<string, number> = { OWN: own, ABOVE: above, UNTYPED: untyped, EMPTY: empty, PAGE: two };
    const fill = (text: string) => text.replace(/OWN|ABOVE|UNTYPED|EMPTY|PAGE/g, (part) => `${parts[part]} 0 R`);
    draft.page({ annotations: targets.map((target) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${fill(target)} >>`) }, one);
    draft.page({}, two);
    const [outlines, ...items] = [raw.reserve(), ...targets.map(() => raw.reserve())] as [number, ...number[]];
    for (const [index, item] of items.entries()) {
      const chain = `${index > 0 ? `/Prev ${items[index - 1]} 0 R` : ""} ${index + 1 < items.length ? `/Next ${items[index + 1]} 0 R` : ""}`;
      raw.set(item, `<< /Title (chapter ${index}) /Parent ${outlines} 0 R ${fill(targets[index]!)} ${chain} >>`);
    }
    raw.set(outlines, `<< /First ${items[0]} 0 R /Last ${items.at(-1)} 0 R /Count ${items.length} >>`);
    const names = places.map((place, index) => `(place ${index}) ${fill(place)}`).join(" ");
    return draft.build(`/StructTreeRoot ${root} 0 R /Outlines ${outlines} 0 R /Names << /Dests << /Names [${names}] >> >>`, {
      version: "2.0",
    });
  };
  /** The targets of the links, bookmarks and named places. `page 3` stands for the third page. */
  const goals = async (bytes: Uint8Array, from: number) => {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const { context, catalog } = document;
    const pages = document.getPages().map((page) => String(page.ref));
    const show = (value: PDFObject | undefined): string => {
      const found = context.lookup(value);
      const tag = value instanceof PDFRef && found instanceof PDFDict && !pages.includes(String(value));
      if (tag) return "tag";
      if (found instanceof PDFArray) return `[${found.asArray().map(show).join(" ")}]`;
      if (found instanceof PDFDict && !(value instanceof PDFRef))
        return `<<${found
          .entries()
          .map(([key, item]) => `${key} ${show(item)}`)
          .join(" ")}>>`;
      return pages.includes(String(value)) ? `page ${pages.indexOf(String(value)) + 1}` : String(value);
    };
    const target = (dict: PDFDict) =>
      show(dict.get(PDFName.of("Dest")) ?? dict.lookupMaybe(PDFName.of("A"), PDFDict)?.get(PDFName.of("D")));
    const annotations = document.getPage(from).node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    const links = (annotations?.asArray() ?? []).map((link) => target(context.lookup(link, PDFDict)));
    const bookmarks: string[] = [];
    const outlines = catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
    for (let item = outlines?.lookupMaybe(PDFName.of("First"), PDFDict); item; item = item.lookupMaybe(PDFName.of("Next"), PDFDict))
      bookmarks.push(target(item));
    const names = catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("Dests"), PDFDict);
    const places =
      names
        ?.lookupMaybe(PDFName.of("Names"), PDFArray)
        ?.asArray()
        .filter((_, index) => index % 2 === 1) ?? [];
    return { links, bookmarks, places: places.map(show) };
  };
  const tags: PdfAppendNotice = { code: "tags_removed", document: 1 };

  test("leads to the page of the tag in an appended file", async () => {
    const targets = [
      "/Dest [OWN /Fit]",
      "/A << /S /GoTo /D [OWN /XYZ 5 6 0] >>",
      "/Dest [ABOVE /Fit]",
      "/Dest [UNTYPED /Fit]",
      "/Dest (place 0)",
      "/A << /S /GoTo /D (place 1) >>",
      "/Dest (place 2)",
    ];
    const places = ["[OWN /Fit]", "<< /D [ABOVE /Fit] >>", "<< /SD [OWN /Fit] >>", "<< /D [PAGE /Fit] /SD [OWN /Fit] >>"];
    const bytes = tagged(targets, places);
    const { bytes: result, notices } = await append(plain, bytes);
    expect(notices).toEqual([tags]);
    const fit = "[page 3 /Fit]";
    const all = [fit, "[page 3 /XYZ 5 6 0]", fit, fit, fit, fit, fit];
    const dict = `<</D ${fit}>>`;
    expect(await goals(result, 1)).toEqual({ links: all, bookmarks: all, places: [fit, dict, dict, dict] });
  });
  test("goes with a notice when the tag has no page", async () => {
    const targets = ["/Dest [EMPTY /Fit]", "/A << /S /GoTo /D [EMPTY /Fit] >>", "/Dest (place 0)", "/Dest (place 1)", "/Dest [PAGE /Fit]"];
    const { bytes, notices } = await append(plain, tagged(targets, ["[EMPTY /Fit]", "<< /SD [EMPTY /Fit] >>"]));
    expect(notices).toEqual([
      { code: "bookmarks_removed", document: 1, count: 4 },
      { code: "destinations_removed", document: 1, count: 2 },
      { code: "links_removed", document: 1, count: 4 },
      tags,
    ]);
    const { bookmarks, places } = await goals(bytes, 1);
    expect({ bookmarks, places }).toEqual({ bookmarks: ["[page 3 /Fit]"], places: [] });
  });
  test("stays in the first file, whose tags stay as well", async () => {
    const bytes = tagged(
      ["/Dest [OWN /Fit]", "/A << /S /GoTo /D [EMPTY /Fit] >>", "/Dest (place 0)"],
      ["[OWN /Fit]", "<< /D [PAGE /Fit] /SD [OWN /Fit] >>", "<< /SD [OWN /Fit] >>"],
    );
    const turned = await pdf.rotatePages(bytes, { degrees: 90 });
    const moved = await pdf.reorderPages(bytes, [2, 1]);
    if (!turned.ok || !moved.ok) throw new Error("The file was refused.");
    for (const [result, from, page] of [
      [(await append(bytes, plain)).bytes, 0, 2],
      [turned.data.bytes, 0, 2],
      [moved.data.bytes, 1, 1],
    ] as const) {
      const all = ["[tag /Fit]", "[tag /Fit]", "(place 0)"];
      const places = ["[tag /Fit]", `<</D [page ${page} /Fit] /SD [tag /Fit]>>`, "<</SD [tag /Fit]>>"];
      expect(await goals(result, from)).toEqual({ links: all, bookmarks: all, places });
    }
  });
});

describe("parts of a document that only its pages name", () => {
  const gone = (entry: string): PdfAppendNotice => ({ code: "document_entry_removed", document: 1, entry });
  /** Two pages with an article and a mailing. `listed`: the catalog names them as well. */
  const make = (listed: boolean) => {
    const draft = new Draft("parts");
    const { pdf: raw } = draft;
    const [page, bead, thread, letter, mailing] = Array.from({ length: 5 }, () => raw.reserve()) as [
      number,
      number,
      number,
      number,
      number,
    ];
    raw.set(thread, `<< /Type /Thread /F ${bead} 0 R /I << /Title (Article) >> >>`);
    raw.set(bead, `<< /Type /Bead /T ${thread} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${page} 0 R /R [0 0 9 9] >>`);
    raw.set(letter, `<< /Type /DPart /Parent ${mailing} 0 R /Start ${page} 0 R /DPM << /Name (Recipient) >> >>`);
    raw.set(mailing, `<< /Type /DPartRoot /DPartRootNode ${letter} 0 R >>`);
    draft.page({ entries: `/B [${bead} 0 R] /DPart ${letter} 0 R` }, page);
    draft.page({ entries: `/B [${bead} 0 R]` });
    return draft.build(listed ? `/Threads [${thread} 0 R] /DPartRoot ${mailing} 0 R` : "");
  };
  test("go with one notice for each, whatever the catalog of the appended file says", async () => {
    for (const listed of [true, false]) {
      const { bytes, notices } = await append(plain, make(listed));
      expect({ listed, notices }).toEqual({ listed, notices: [gone("Threads"), gone("DPartRoot")] });
      expect((await read(bytes)).all).not.toMatch(/Article|Recipient|\/B |\/DPart/);
      expect((await append(make(listed), plain)).notices).toEqual([]);
    }
  });
  test("an empty list is no loss", async () => {
    const draft = new Draft("empty");
    draft.page({ entries: "/B []" });
    expect((await append(plain, draft.build())).notices).toEqual([]);
  });
});
