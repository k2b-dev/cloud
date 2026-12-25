import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFObject, PDFRawStream, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { Draft, locks } from "../../test/pdf/collection";
import { type PdfFile, type PdfNotice, pdf } from ".";
import { ACTIONS, ENTRIES } from "./entries";

const append = async (...files: Uint8Array[]): Promise<PdfFile> => {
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

/** A file with one entry. `kept` is what an entry of all files leaves in the result. */
type Case = {
  value: string | ((parts: { page: number; link: number; field: number; draft: Draft }) => string);
  kept?: RegExp;
  /** The notices when the file is the first one, and when it is the second one, if they are not the usual ones. */
  notices?: [PdfNotice[], PdfNotice[]];
};
const SCRIPT = "<< /S /JavaScript /JS (var a;) >>";
/** The script in the first file counts for all files as well. */
const runs = (entry: string): Case["notices"] => [
  ["JavaScript", entry].map((entry) => ({ code: "document_entry_shared", document: 0, entry })),
  [{ code: "document_entry_removed", document: 1, entry }],
];
const code = (one: string) => [{ code: one, document: 1 } as PdfNotice];
const CASES: Record<string, Case> = {
  Type: { value: "/Catalog", kept: /\/Type \/Catalog/ },
  Version: { value: "/2.0", kept: /^%PDF-2\.0/ },
  Pages: { value: ({ draft }) => `${draft.tree} 0 R`, kept: /\/Mark \(on the page\)/ },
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
  // The notice about the tags of a file speaks for this as well.
  MarkInfo: { value: "<< /Marked true >>", notices: [[{ code: "document_entry_shared", document: 0, entry: "MarkInfo" }], []] },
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
  AcroForm: { value: ({ field }) => `<< /Fields [${field} 0 R] >>`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.Fields": { value: ({ field }) => `[${field} 0 R]`, kept: /\/Fields \[.*\/T \(mark\)/ },
  "AcroForm.CO": { value: ({ field }) => `[${field} 0 R]`, kept: /\/CO \[<<[^>]*\/T \(mark\)/ },
  "AcroForm.SigFlags": { value: "3", kept: /\/SigFlags 1/ },
  "AcroForm.DR": { value: ({ draft }) => `<< /Font << /Mark ${draft.font} 0 R >> >>`, kept: /\/DR <<\/Font <<.*\/Mark <</ },
  "AcroForm.DA": { value: "(/Mark 7 Tf)", kept: /\/DA \(\/Mark 7 Tf\)[^>]*\/T \(mark\)/ },
  "AcroForm.Q": { value: "2", kept: /\/Q 2[^>]*\/T \(mark\)/ },
  // The field has no stored look. So the entry stays, and the fields of the other file are drawn anew.
  "AcroForm.NeedAppearances": {
    value: "true",
    kept: /\/NeedAppearances true/,
    notices: [code("form_look_changed"), [{ code: "form_look_changed", document: 0 }]],
  },
  "AcroForm.XFA": { value: "(mark)", notices: [[{ code: "xfa_removed", document: 0 }], code("xfa_removed")] },
};

/** One page with a field and a relative link. `value` is the value of the entry. */
const fileWith = (entry: string, value: Case["value"], title = "mark") => {
  const draft = new Draft(title);
  const { pdf } = draft;
  const [page, link] = [pdf.reserve(), pdf.reserve()];
  const field = pdf.add(`<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (${title}) >>`);
  pdf.set(link, "<< /Type /Annot /Subtype /Link /Rect [20 300 140 315] /A << /S /URI /URI (page) >> >>");
  draft.page({ annotations: [`${link} 0 R`, `${field} 0 R`], entries: "/Mark (on the page)" }, page);
  const text = typeof value === "string" ? value : value({ page, link, field, draft });
  const [part, key] = entry.split(".");
  if (entry === "Type" || entry === "Pages") return draft.build();
  if (part === "AcroForm") {
    const fields = key === "Fields" || !key ? "" : `/Fields [${field} 0 R]`;
    return draft.build(`/AcroForm ${key ? `<< ${fields} /${key} ${text} >>` : text}`);
  }
  return draft.build(key ? `/${part} << /${key} ${text} >>` : `/${part} ${text}`);
};
/** A file that has none of the entries but a form with one field. */
const plain = (() => {
  const draft = new Draft("plain");
  const field = draft.pdf.add(
    `<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (plain) /DA (/F1 9 Tf) /AP << /N ${draft.look("plain")} 0 R >> >>`,
  );
  draft.page({ annotations: [`${field} 0 R`] });
  return draft.build(`/AcroForm << /Fields [${field} 0 R] >>`);
})();

describe("entries that stand once in a file", () => {
  test("each entry of the table has a case", () => expect(Object.keys(CASES).sort()).toEqual([...ENTRIES.keys()].sort()));
  const unknown = ["Unknown", "Names.Unknown", "AcroForm.Unknown"].map((entry): [string, Case] => [entry, { value: "(mark)" }]);
  for (const [entry, { value, kept, notices }] of [...Object.entries(CASES), ...unknown])
    test(entry, async () => {
      const decision = ENTRIES.get(entry) ?? "gone";
      const bytes = fileWith(entry, value);
      const [first, second] = [await append(bytes, plain), await append(plain, bytes)];
      const [before, one, two] = [await read(bytes, entry), await read(first.bytes, entry), await read(second.bytes, entry)];
      const removed = (document: number): PdfNotice => ({ code: "document_entry_removed", document, entry });
      const shared: PdfNotice = { code: "document_entry_shared", document: 0, entry };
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
      if (kept) for (const { all } of [one, two]) expect(all).toMatch(kept);
      else expect([one.value, two.value]).toEqual([decision === "gone" ? undefined : before.value, undefined]);
    });
  test("one file keeps its unknown entries and all of its settings", async () => {
    for (const [entry, { value }] of [...unknown, ["URI", CASES.URI!] as const, ["AcroForm.DA", CASES["AcroForm.DA"]!] as const]) {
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
    const [one, two, other] = ["(de-DE)", "(de-DE)", "(en-GB)"].map((value, index) => fileWith("Lang", value, `file ${index}`));
    expect((await append(one!, two!)).notices).toEqual([]);
    expect((await append(one!, two!, other!)).notices).toEqual([
      { code: "document_entry_shared", document: 0, entry: "Lang" },
      { code: "document_entry_removed", document: 2, entry: "Lang" },
    ]);
  });
  test("one list of layers for files that use it for different work", async () => {
    const layers = (intent: string) =>
      fileWith(
        "OCProperties",
        ({ draft }) => `<< /OCGs [${draft.pdf.add("<< /Name (x) >>")} 0 R] /D << ${intent} >> >>`,
        `x${intent.length}`,
      );
    const [view, usual, design] = [layers("/Intent /View"), layers(""), layers("/Intent /Design")];
    expect((await append(view, usual)).notices).toEqual([]);
    expect((await append(plain, usual, design)).notices).toEqual([
      { code: "document_entry_shared", document: 1, entry: "OCProperties.D.Intent" },
    ]);
  });
});

/** The value of each entry `key` of the actions in the result, in the order of the pages. */
const actionsOf = async (bytes: Uint8Array) => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  return document.getPages().flatMap(({ node }) =>
    node
      .lookup(PDFName.of("Annots"), PDFArray)
      .asArray()
      .flatMap((item) => {
        const action = document.context.lookup(item, PDFDict).lookupMaybe(PDFName.of("A"), PDFDict);
        return action ? [written(document, action)] : [];
      }),
  );
};
/** A page with one link for each action, and a field. */
const linking = (title: string, actions: readonly string[], catalog = "", listed = true) => {
  const draft = new Draft(title);
  const field = draft.pdf.add(`<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (${title}) >>`);
  const [page, note] = [draft.pdf.reserve(), draft.pdf.add("<< /Type /Annot /Subtype /Square /Rect [20 20 40 40] >>")];
  const mailing = draft.pdf.add(`<< /Type /DPart /Start ${page} 0 R >>`);
  const parts: Record<string, number> = { PAGE: page, NOTE: note, MAILING: mailing };
  const links = actions.map((action) => {
    const text = action.replace(/PAGE|NOTE|MAILING/g, (part) => `${parts[part]} 0 R`);
    return draft.pdf.add(`<< /Type /Annot /Subtype /Link /Rect [20 300 140 315] /A << /Type /Action ${text} >> >>`);
  });
  draft.page({ annotations: [...links, field, note].map((number) => `${number} 0 R`) }, page);
  return draft.build(`${listed ? `/AcroForm << /Fields [${field} 0 R] >>` : ""} ${catalog}`);
};

describe("a link or a button acts on its own file", () => {
  const links = (texts: readonly string[], base?: string, title = "links") =>
    linking(
      title,
      texts.map((text) => `/S /URI /URI (${text})`),
      base === undefined ? "" : `/URI << /Base (${base}) >>`,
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
  test("letters outside ASCII, and a start that is no address", async () => {
    const utf8 = Buffer.from("größe.html").toString("latin1");
    expect(await targets((await append(links([utf8], "https://example.com/"), plain)).bytes)).toEqual([
      "https://example.com/gr%C3%B6%C3%9Fe.html",
    ]);
    const removed: PdfNotice[] = [{ code: "document_entry_removed", document: 0, entry: "URI" }];
    expect((await append(links(["page.html"], "no address"), plain)).notices).toEqual(removed);
    expect((await append(links(["gr\xf6\xdfe.html"], "https://example.com/"), plain)).notices).toEqual(removed);
    expect((await append(links(["https://example.org"], "no address"), plain)).notices).toEqual([]);
  });
  test("buttons that reset or send all fields get a list of their own fields", async () => {
    const all = ["/S /ResetForm", "/S /SubmitForm /F (https://example.com/) /Flags 5"];
    const [one, two] = [linking("same", all), linking("same", all)];
    const { bytes, notices } = await append(one, two);
    expect(notices).toEqual([{ code: "form_field_renamed", document: 1, field: "same", renamedTo: "same_2" }]);
    expect(await actionsOf(bytes)).toEqual(
      ["same", "same_2"].flatMap((field) => [
        `<</Fields [(${field})] /S /ResetForm /Type /Action>>`,
        `<</F (https://example.com/) /Fields [(${field})] /Flags 4 /S /SubmitForm /Type /Action>>`,
      ]),
    );
    const alone = await pdf.rotatePages(one, { degrees: 90 });
    expect(alone.ok && (await actionsOf(alone.data.bytes))[0]).toBe("<</S /ResetForm /Type /Action>>");
  });
  test("buttons that no list can limit are reported", async () => {
    const run = async (action: string, listed = true) => (await append(plain, linking("fields", [action], "", listed))).notices;
    const shared = (entry: string): PdfNotice[] => [{ code: "document_entry_shared", document: 1, entry }];
    expect(await run("/S /ResetForm /Fields [(fields)]")).toEqual([]);
    expect(await run("/S /ResetForm /Fields [(fields)] /Flags 1")).toEqual(shared("ResetForm"));
    expect(await run("/S /ResetForm", false)).toEqual(shared("ResetForm"));
    // This one sends the whole document.
    expect(await run("/S /SubmitForm /F (https://example.com/) /Flags 256")).toEqual(shared("SubmitForm"));
  });
  for (const action of [
    "/S /Hide /T (total)",
    "/S /ResetForm /Fields [(total)]",
    "/S /SubmitForm /F (https://example.com/) /Fields [(total)]",
  ])
    test(`a button does not find a field that only another file has: ${action}`, async () => {
      const [total, button] = [linking("total", []), linking("x", [action])];
      for (const [document, files] of [[1, [total, button]] as const, [0, [button, total]] as const]) {
        const { bytes, notices } = await append(...files);
        expect(notices).toEqual([{ code: "links_removed", document, count: 1 }]);
        expect(await actionsOf(bytes)).toEqual([]);
      }
      // It keeps the fields that its file has.
      const both = await append(total, linking("x", [action.replace("(total)", "(x) (total)").replace(/T (.*)$/, "T [$1]")]));
      expect(both.notices).toEqual([{ code: "links_removed", document: 1, count: 1 }]);
      expect((await actionsOf(both.bytes))[0]).toContain("[(x)]");
    });
  type ActionCase = { value: string; first?: PdfNotice[]; second?: PdfNotice[] };
  const lost = (document: number): PdfNotice => ({ code: "links_removed", document, count: 1 });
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
    Hide: { value: "/T (kinds)" },
    SubmitForm: { value: "/F (https://example.com/) /Fields [(kinds)]" },
    ResetForm: { value: "/Fields [(kinds)]" },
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
  for (const [kind, { value, first, second }] of [...Object.entries(KINDS), ["Unknown", { value: "" }] as [string, ActionCase]])
    test(`an action of the kind ${kind}`, async () => {
      const decision = ACTIONS.get(kind) ?? "gone";
      const bytes = linking("kinds", [`/S /${kind} ${value}`]);
      const usual = (document: number): PdfNotice[] =>
        ({ each: [], all: [{ code: "document_entry_shared" as const, document, entry: kind }], gone: [lost(document)] })[decision];
      for (const [files, notices] of [
        [[bytes, plain], first ?? usual(0)],
        [[plain, bytes], second ?? usual(1)],
      ] as const) {
        const result = await append(...files);
        expect(result.notices).toEqual(notices);
        const stays = !notices.some((notice) => notice.code === "links_removed");
        expect(await actionsOf(result.bytes)).toEqual(stays ? await actionsOf(bytes) : []);
      }
      // One file alone keeps every action.
      const alone = await pdf.rotatePages(bytes, { degrees: 90 });
      expect(alone.ok && alone.data.notices).toEqual([]);
      expect(alone.ok && (await actionsOf(alone.data.bytes))).toEqual(await actionsOf(bytes));
    });
  test("actions that need no notice, and more that do", async () => {
    const run = async (action: string) => (await append(plain, linking("x", [action]))).notices;
    const script: PdfNotice[] = [{ code: "document_entry_shared", document: 1, entry: "JavaScript" }];
    expect(await run("/S /Named /N /NextPage")).toEqual([]);
    expect(await run('/S /JavaScript /JS (AFNumber_Format\\(2, 0, 0, 0, "", true\\);)')).toEqual([]);
    expect(await run('/S /JavaScript /JS (AFSimple_Calculate\\("SUM", "a, b"\\);)')).toEqual(script);
    expect(await run("/S /Rendition /JS (mark)")).toEqual(script);
    expect(await run("/S /Movie /T (title)")).toEqual([lost(1)]);
    // What a lost action starts afterwards stays.
    const { bytes } = await append(plain, linking("x", ["/S /Unknown /Next << /S /URI /URI (https://example.com/) >>"]));
    expect((await actionsOf(bytes))[0]).toContain("(https://example.com/)");
  });

  /**
   * Keys of fields and of their places on a page in ISO 32000-2. The value names nothing by text and counts only for its
   * own field, or it has notices, or `after` in the result.
   */
  const KEYS: Record<string, { value: string; after?: string; shared?: string }> = {
    FT: { value: "/Tx" },
    Parent: { value: "LEVEL" },
    Kids: { value: "[<< /T (below) /Parent FIELD >>]" },
    T: { value: "(mark)" },
    TU: { value: "(mark for people)" },
    TM: { value: "(name in exported data)" }, // A button that sends data sends only the fields of its own file.
    Ff: { value: "4096" },
    V: { value: "(value)" },
    DV: { value: "(value)" },
    DA: { value: "(/Helv 9 Tf 0 g)" },
    Q: { value: "2" },
    DS: { value: "(font: 9pt Helvetica)" }, // Names a font of the computer.
    RV: { value: "(<body>value</body>)" },
    Opt: { value: "[(one) (two)]" },
    TI: { value: "1" },
    I: { value: "[0]" },
    MaxLen: { value: "9" },
    Lock: { value: "<< /Action /All >>", after: "<</Action /Include /Fields [(mark)]>>" },
    SV: { value: "<< /MDP << /P 1 >> >>", shared: "SV" },
    H: { value: "/P" },
    MK: { value: "<< /CA (caption) >>" },
    A: { value: "<< /S /ResetForm >>", after: "<</Fields [(mark)] /S /ResetForm>>" },
    AA: { value: `<< /C ${SCRIPT} >>`, shared: "JavaScript" },
    BS: { value: "<< /W 2 >>" },
    AP: { value: "<< /N << /mark << >> >> >>" },
    AS: { value: "/Off" },
    NM: { value: "(name of a comment)" }, // Only has to be different on one page.
    OC: { value: "<< /Type /OCG /Name (layer) >>" },
  };
  for (const [key, { value, after, shared }] of Object.entries(KEYS))
    test(`the key ${key} of a field`, async () => {
      const draft = new Draft("key");
      const [field, level] = [draft.pdf.reserve(), draft.pdf.reserve()];
      const own = value.replace("FIELD", `${field} 0 R`).replace("LEVEL", `${level} 0 R`);
      const entries = { Type: "/Annot", Subtype: "/Widget", Rect: "[20 100 140 118]", FT: "/Tx", T: "(mark)", [key]: own };
      draft.pdf.set(level, `<< /T (level) /Kids [${field} 0 R] >>`);
      draft.pdf.set(
        field,
        `<< ${Object.entries(entries)
          .map(([key, value]) => `/${key} ${value}`)
          .join(" ")} >>`,
      );
      draft.page({ annotations: [`${field} 0 R`] });
      const bytes = draft.build(`/AcroForm << /Fields [${key === "Parent" ? level : field} 0 R] >>`);
      const fields = async (file: Uint8Array) => {
        const document = await PDFDocument.load(file, { updateMetadata: false });
        return document.getPages().map(({ node }) => written(document, node.lookup(PDFName.of("Annots"), PDFArray).get(0)));
      };
      const { bytes: both, notices } = await append(bytes, bytes);
      const top = key === "Parent" ? "level" : "mark";
      expect(notices).toEqual([
        { code: "form_field_renamed", document: 1, field: top, renamedTo: `${top}_2` },
        ...(shared ? [0, 1].map((document) => ({ code: "document_entry_shared" as const, document, entry: shared })) : []),
      ]);
      const [before] = await fields(bytes);
      const [one, two] = await fields(both);
      if (after) expect(one).toContain(`/${key} ${after}`);
      else expect(one).toBe(before!);
      expect(two).toBe(one!.replaceAll(`(${top})`, `(${top}_2)`));
    });
  test("a signature that locks fields when it is there already", async () => {
    const value = (rule: string) => `/V << /Type /Sig /Reference [<< /TransformMethod /FieldMDP /TransformParams << ${rule} >> >>] >>`;
    const bytes = locks("signed", [`/Action /All >> ${value("/Action /Include /Fields [(amount)]")} /MK <<`]);
    const { bytes: both } = await append(bytes, bytes);
    const document = await PDFDocument.load(both, { updateMetadata: false });
    expect(written(document, document.getPage(1).node)).toContain("/TransformParams <</Action /Include /Fields [(amount_2)]>>");
  });
  /** What each signature of the result locks, in the order of the pages. */
  const lockedBy = async (bytes: Uint8Array) => {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    return document.getPages().flatMap(({ node }) =>
      node
        .lookup(PDFName.of("Annots"), PDFArray)
        .asArray()
        .flatMap((item) => {
          const lock = document.context.lookup(item, PDFDict).lookupMaybe(PDFName.of("Lock"), PDFDict);
          return lock ? [written(document, lock)] : [];
        }),
    );
  };
  test("a signature locks the fields of its own file", async () => {
    const [one, two] = [locks("one"), locks("two", ["/Action /Include /Fields [(amount) (missing)]", "/Action /All"])];
    const { bytes, notices } = await append(one, two);
    expect(notices.map((notice) => ("renamedTo" in notice ? notice.renamedTo : notice.code))).toEqual(["amount_2", "Sign1_2", "Sign2_2"]);
    const lock = (...fields: string[]) =>
      `<</Action /Include /Fields [${fields.map((field) => `(${field})`).join(" ")}] /Type /SigFieldLock>>`;
    expect(await lockedBy(bytes)).toEqual([
      lock("amount"),
      lock("amount", "Sign1", "Sign2"),
      lock("amount_2"),
      lock("amount_2", "Sign1_2", "Sign2_2"),
    ]);
    const alone = await pdf.rotatePages(one, { degrees: 90 });
    expect(alone.ok && (await lockedBy(alone.data.bytes))[1]).toBe("<</Action /All /Type /SigFieldLock>>");
  });
  test("a signature that would lock more than a list can say is reported", async () => {
    const run = async (rule: string) => (await append(plain, locks("two", [rule]))).notices;
    const shared = (entry: string): PdfNotice[] => [{ code: "document_entry_shared", document: 1, entry }];
    expect(await run("/Action /Include /Fields [(amount)]")).toEqual([]);
    expect(await run("/Action /Exclude /Fields [(amount)]")).toEqual(shared("SigFieldLock"));
    expect(await run("/Action /Include /Fields [(amount)] /P 1")).toEqual(shared("SigFieldLock"));
    expect(await run("/Action /All >> /SV << /MDP << /P 0 >>")).toEqual([]);
    expect(await run("/Action /All >> /SV << /MDP << /P 2 >>")).toEqual(shared("SV"));
    expect(await run("/Action /All >> /SV << /LockDocument /true")).toEqual(shared("SV"));
  });
  test("fields below a level without a name get a new name as well", async () => {
    const draft = new Draft("no name");
    const [level, field] = [draft.pdf.reserve(), draft.pdf.reserve()];
    draft.pdf.set(level, `<< /Kids [${field} 0 R] >>`);
    draft.pdf.set(field, `<< /Type /Annot /Subtype /Widget /Rect [20 100 140 118] /FT /Tx /T (plain) /Parent ${level} 0 R >>`);
    draft.page({ annotations: [`${field} 0 R`] });
    const bytes = draft.build(`/AcroForm << /Fields [${level} 0 R] >>`);
    for (const files of [
      [plain, bytes],
      [bytes, plain],
      [bytes, bytes],
    ])
      expect((await append(...files)).notices).toEqual([{ code: "form_field_renamed", document: 1, field: "plain", renamedTo: "plain_2" }]);
  });
});

describe("positions of pages as numbers", () => {
  // Without these, a file holds no positions: every other value refers to the page itself.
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
    draft.page({ annotations: [pin], entries: "/Mark (two)" });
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
      notices: [{ code: "document_entry_removed", document: 0, entry: "ViewerPreferences.PrintPageRange" }],
      value: "<</DisplayDocTitle true>>",
    });
    expect(await run([1, 2, 3, 4])).toEqual({ notices: [], value: "<</DisplayDocTitle true /PrintPageRange [1 1]>>" });
    // After appending, the pages of the first file keep their positions.
    expect((await append(bytes, plain)).notices).toEqual([{ code: "document_entry_shared", document: 0, entry: "ViewerPreferences" }]);
    expect((await append(plain, bytes)).notices).toEqual([{ code: "document_entry_removed", document: 1, entry: "ViewerPreferences" }]);
  });
});
