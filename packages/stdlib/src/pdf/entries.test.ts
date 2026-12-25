import { describe, expect, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, type PDFObject, PDFRawStream, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { type PdfFile, type PdfNotice, pdf } from ".";
import { ENTRIES } from "./entries";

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
const SCRIPT = "<< /S /JavaScript /JS (mark) >>";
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
    expect(await run("OpenAction", ({ page }) => `<< /S /GoTo /D [${page} 0 R /Fit] /Next ${SCRIPT} >>`)).toHaveLength(1);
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
  const links = actions.map((action) =>
    draft.pdf.add(`<< /Type /Annot /Subtype /Link /Rect [20 300 140 315] /A << /Type /Action ${action} >> >>`),
  );
  draft.page({ annotations: [...links, field].map((number) => `${number} 0 R`) });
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
});
