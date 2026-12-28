import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfFile, type PdfLeftOutNotice, type PdfPart, type PdfResult, pdf } from ".";
import { ENTRIES, PAGE_ENTRIES } from "./entries";

setDefaultTimeout(60_000);

const data = (result: PdfResult<PdfPart>): PdfPart => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
/** Every function that writes a file. */
const FUNCTIONS: Record<string, (file: Uint8Array) => Promise<PdfResult<PdfPart>>> = {
  "move pages": (file) => pdf.reorderPages(file, [2, 1]),
  "turn pages": (file) => pdf.rotatePages(file, { degrees: 90 }),
  "leave out a page": (file) => pdf.extractPages(file, [1]),
};
const removed = (entry: string): PdfLeftOutNotice => ({ code: "document_entry_removed", entry });

/**
 * One value of each kind, with a mark in it. A program can write any of them under any key, and the standard allows only some.
 * The error class: code asks for one kind, gets nothing for another one, and goes on as if the file did not have the entry.
 */
const MARK = "the mark of this value";
const VALUES: Record<string, (draft: Draft) => string> = {
  text: () => `(${MARK})`,
  "a name": () => `/${MARK.replaceAll(" ", "_")}`,
  "a number": () => "20260704",
  "a list": () => `[(${MARK})]`,
  "a list with a dictionary": () => `[<< /Mark (${MARK}) >>]`,
  "a dictionary": () => `<< /Mark (${MARK}) >>`,
  "a stream": (draft) => `${draft.pdf.stream(`/Mark (${MARK})`, "x")} 0 R`,
  "an object": (draft) => `${draft.pdf.add(`<< /Mark (${MARK}) >>`)} 0 R`,
};
const hasMark = (file: Pick<PdfFile, "bytes">) => {
  const text = Buffer.from(file.bytes).toString("latin1");
  return [MARK, MARK.replaceAll(" ", "_"), "20260704"].some((mark) => text.includes(mark));
};
/**
 * The standard asks for this kind here, and the result says the same in another way: as part of another number, at the start of
 * the file, or by the order in which it writes the bookmarks.
 */
const RIGHT = [
  ...["AcroForm.SigFlags as a number", "Page.Rotate as a number", "Pages.Rotate as a number", "Outlines.Count as a number"],
  ...["Trailer.ID as a list", "Outlines.Last as a dictionary", "Outlines.Last as an object"],
  ...["Outlines.Prev as a dictionary", "Outlines.Prev as an object"],
];
/** The parts of articles on a page have the name of the whole. */
const ARTICLES: Record<string, string> = { "Page.B": "Threads" };
/** Notices that tell of a loss in this entry. Links, bookmarks and named places have notices of their own. */
const names = (notices: readonly PdfLeftOutNotice[], entry: string) =>
  notices.some((notice) =>
    notice.code === "document_entry_removed"
      ? // Tags with a wrong entry go as a whole.
        (notice.entry === "StructTreeRoot" && entry.startsWith("StructElem.")) ||
        notice.entry
          .split(".")
          .some((part) =>
            `.${(ARTICLES[entry] ?? entry).replace("DPartRoot", "DPart")}.`.includes(`.${part.replace("DPartRoot", "DPart")}.`),
          )
      : [
          "xfa_removed",
          "links_removed",
          "bookmarks_removed",
          "destinations_removed",
          "attachments_removed",
          "layers_removed",
          "form_fields_removed",
        ].includes(notice.code),
  );

type Place = { catalog?: string; page?: string; annotation?: string; trailer?: string; tree?: string };
/** Where an entry can stand, with everything around it that makes the code read it. */
const PLACES: [entry: string, place: (value: string, draft: Draft) => Place][] = [
  ...[...ENTRIES.keys(), "Unknown", "Names.Unknown", "AcroForm.Unknown"]
    .filter((entry) => !["Type", "Pages"].includes(entry))
    .map((entry): [string, (value: string) => Place] => {
      const [part, key] = entry.split(".");
      return [entry, (value) => ({ catalog: key ? `/${part} << /${key} ${value} >>` : `/${part} ${value}` })];
    }),
  ...[...PAGE_ENTRIES, "Unknown"]
    .filter((entry) => !["Type", "Parent", "Resources", "Contents", "MediaBox"].includes(entry))
    .map((entry): [string, (value: string) => Place] => [`Page.${entry}`, (value) => ({ page: `/${entry} ${value}` })]),
  ...["XObject", "Font", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties", "ProcSet"].map(
    (key): [string, (value: string) => Place] => [`Pages.Resources.${key}`, (value) => ({ tree: `/Resources << /${key} ${value} >>` })],
  ),
  ...["Resources", "MediaBox", "CropBox", "Rotate"].map((key): [string, (value: string) => Place] => [
    `Pages.${key}`,
    (value) => ({ tree: `/${key} ${value}` }),
  ]),
  ...["Info", "ID", "Unknown"].map((key): [string, (value: string) => Place] => [
    `Trailer.${key}`,
    (value) => ({ trailer: `/${key} ${value}` }),
  ]),
  ...["Names", "Nums", "Kids", "Limits"].flatMap((key) =>
    ["Names.Dests", "Names.EmbeddedFiles", "Names.JavaScript", "PageLabels"].map((tree): [string, (value: string) => Place] => [
      `${tree}.${key}`,
      (value) => {
        const node = `<< /${key} ${value} >>`;
        const [part, below] = tree.split(".");
        return { catalog: `/${part} ${below ? `<< /${below} ${node} >>` : node}` };
      },
    ]),
  ),
  ...["S", "P", "St"].map((key): [string, (value: string) => Place] => [
    `PageLabels.${key}`,
    (value) => ({ catalog: `/PageLabels << /Nums [0 << /${key} ${value} >>] >>` }),
  ]),
  ...["OCGs", "D", "Configs"].map((key): [string, (value: string) => Place] => [
    `OCProperties.${key}`,
    (value) => ({ catalog: `/OCProperties << /${key} ${value} >>` }),
  ]),
  ...["ON", "OFF", "Order", "AS", "RBGroups", "Locked", "BaseState", "Intent", "Name"].map(
    (key): [string, (value: string, draft: Draft) => Place] => [
      `OCProperties.D.${key}`,
      (value, draft) => {
        const layer = `${draft.pdf.add("<< /Type /OCG /Name (layer) >>")} 0 R`;
        return { catalog: `/OCProperties << /OCGs [${layer}] /D << /${key} ${value} >> >>` };
      },
    ],
  ),
  ...["K", "ParentTree", "IDTree", "RoleMap", "ClassMap", "Namespaces", "AF"].map((key): [string, (value: string) => Place] => [
    `StructTreeRoot.${key}`,
    (value) => ({ catalog: `/StructTreeRoot << /Type /StructTreeRoot /${key} ${value} >>` }),
  ]),
  ...["K", "A", "C", "Ref", "AF", "Pg", "NS"].map((key): [string, (value: string) => Place] => [
    `StructElem.${key}`,
    (value) => ({ catalog: `/StructTreeRoot << /Type /StructTreeRoot /K << /S /P /${key} ${value} >> >>` }),
  ]),
  ...["Dest", "A", "SE", "C", "F", "Count", "First", "Next", "Last", "Prev"].map(
    (key): [string, (value: string, draft: Draft) => Place] => [
      `Outlines.${key}`,
      (value, draft) => {
        const [root, item] = [draft.pdf.reserve(), draft.pdf.reserve()];
        draft.pdf.set(root, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
        draft.pdf.set(item, `<< /Title (bookmark) /Parent ${root} 0 R /${key} ${value} >>`);
        return { catalog: `/Outlines ${root} 0 R` };
      },
    ],
  ),
  ...["A", "AA", "Dest", "PA", "AP", "MK", "BS", "FS", "OC", "AF", "Popup", "IRT", "QuadPoints", "Kids", "DR", "V", "FT", "T"].map(
    (key): [string, (value: string) => Place] => [
      `Annot.${key}`,
      (value) => ({ annotation: `<< /Type /Annot /Subtype /Widget /Rect [9 9 20 20] /${key} ${value} >>` }),
    ],
  ),
  ...["D", "Next", "F", "T", "Fields", "URI", "JS", "OCGs", "State", "R", "AN"].flatMap((key) =>
    ["GoTo", "GoToE", "Hide", "ResetForm", "SetOCGState", "JavaScript", "URI", "Rendition"].map(
      (kind): [string, (value: string) => Place] => [
        `Action.${kind}.${key}`,
        (value) => ({ annotation: `<< /Type /Annot /Subtype /Link /Rect [9 9 20 20] /A << /S /${kind} /${key} ${value} >> >>` }),
      ],
    ),
  ),
];
const fileWith = (place: (typeof PLACES)[number][1], value: (draft: Draft) => string) => {
  const draft = new Draft("kinds");
  const { catalog = "", page = "", annotation, trailer, tree = "" } = place(value(draft), draft);
  const annotations = annotation ? [annotation] : [];
  draft.page({ entries: page, annotations });
  draft.page();
  return draft.build(catalog, { trailer }, tree);
};

describe("an entry of another kind than the standard asks for is kept, named or refused", () => {
  for (const [name, run] of Object.entries(FUNCTIONS))
    test(name, async () => {
      const silent: string[] = [];
      let kept = 0;
      for (const [entry, place] of PLACES)
        for (const [kind, value] of Object.entries(VALUES)) {
          const result = await run(fileWith(place, value));
          if (!result.ok) {
            if (!["DAMAGED", "UNSUPPORTED"].includes(result.error.code)) silent.push(`${entry} as ${kind}: ${result.error.code}`);
            continue;
          }
          if (hasMark(result.data)) kept++;
          else if (!names(result.data.notices, entry) && !RIGHT.includes(`${entry} as ${kind}`)) silent.push(`${entry} as ${kind}`);
        }
      expect(silent).toEqual([]);
      expect(kept).toBeGreaterThan(500);
    });
  test("an empty value in the place of a list says nothing, so the file is fine", async () => {
    for (const catalog of [
      "/Outlines []",
      "/Names []",
      "/AcroForm << /Fields << >> >>",
      "/OCProperties << /OCGs [] /D << >> >>",
      "/AF << >>",
    ]) {
      const draft = new Draft("empty");
      draft.page();
      draft.page();
      for (const run of Object.values(FUNCTIONS))
        expect({ catalog, notices: data(await run(draft.build(catalog))).notices }).toEqual({ catalog, notices: [] });
    }
  });
  test("one attached file in the place of a list stays that file", async () => {
    const draft = new Draft("one file");
    draft.page();
    draft.page();
    const file = draft.file("data.xml", "<data/>");
    const bytes = draft.build(`/AF ${file} 0 R`);
    const info = await pdf.inspect(bytes);
    expect(info).toMatchObject({ ok: true, data: { attachments: [{ name: "data.xml" }] } });
    for (const run of Object.values(FUNCTIONS)) {
      const result = data(await run(bytes));
      expect(result.notices).toEqual([]);
      const { catalog } = await PDFDocument.load(result.bytes, { updateMetadata: false });
      expect(String(catalog.lookup(PDFName.of("AF"), PDFDict).get(PDFName.of("F")))).toBe("(data.xml)");
    }
  });
  test("a layer that is off stays off behind an empty place in the list of layers", async () => {
    for (const gap of ["null", "deleted"]) {
      const draft = new Draft("gap");
      const layer = draft.pdf.add("<< /Type /OCG /Name (hidden) >>");
      draft.page({ content: "/OC /Hidden BDC 0 0 90 90 re f EMC", entries: "" });
      const page = draft.pdf.objects[draft.pages[0]!]!;
      page.body = page.body.replace("/Resources <<", `/Resources << /Properties << /Hidden ${layer} 0 R >>`);
      draft.page();
      const empty = gap === "null" ? "null" : `${draft.pdf.reserve()} 0 R`;
      const bytes = draft.build(`/OCProperties << /OCGs [${empty} ${layer} 0 R] /D << /OFF [${empty} ${layer} 0 R] >> >>`);
      for (const run of Object.values(FUNCTIONS)) {
        const { bytes: result, notices } = data(await run(bytes));
        expect({ gap, notices }).toEqual({ gap, notices: [] });
        const { catalog } = await PDFDocument.load(result, { updateMetadata: false });
        const layers = catalog.lookup(PDFName.of("OCProperties"), PDFDict);
        const lists = [
          layers.lookup(PDFName.of("OCGs"), PDFArray),
          layers.lookup(PDFName.of("D"), PDFDict).lookup(PDFName.of("OFF"), PDFArray),
        ];
        for (const list of lists) expect(String(catalog.context.lookup(list.get(1), PDFDict).get(PDFName.of("Name")))).toBe("(hidden)");
      }
    }
  });
});

describe("the lists of pictures and fonts on the levels above a page", () => {
  const withLists = (own: string, above: string) => {
    const draft = new Draft("levels");
    draft.page();
    draft.page();
    const page = draft.pdf.objects[draft.pages[0]!]!;
    page.body = page.body.replace(/\/Resources << .*? >> >>/, own && `/Resources << /Font << /F1 ${draft.font} 0 R >> ${own} >>`);
    const state = `${draft.pdf.add("<< /Type /ExtGState /ca 0.5 >>")} 0 R`;
    return draft.build(
      "",
      undefined,
      above ? `/Resources << ${above.replaceAll("FONT", `${draft.font} 0 R`).replaceAll("STATE", state)} >>` : "",
    );
  };
  test("what only a level above has is named: some viewers show it, the standard does not", async () => {
    for (const above of ["/Font << /F1 FONT /F2 FONT >>", "/ExtGState << /G STATE >>", "/Font << /F1 FONT >> /ProcSet [/PDF]"])
      for (const run of Object.values(FUNCTIONS))
        expect({ above, notices: data(await run(withLists("/ProcSet [/Text]", above.replace(" /ProcSet", " /Mine")))).notices }).toEqual({
          above,
          notices: [removed("Page.Resources")],
        });
  });
  test("a list above that has nothing more says nothing, and neither does a page without a list of its own", async () => {
    for (const [own, above] of [
      ["/ProcSet [/Text]", "/Font << /F1 FONT >>"],
      ["/ProcSet [/Text]", "/Font << /F1 FONT /F2 null >> /ExtGState << >>"],
    ] as const)
      for (const run of Object.values(FUNCTIONS)) {
        const file = withLists(own, above);
        const { bytes, notices } = data(await run(file));
        expect({ above, notices }).toEqual({ above, notices: [] });
        const [before, after] = [await readPdfjs(file), await readPdfjs(bytes)];
        const texts = before.pages.map(({ text }) => text);
        for (const { text } of after.pages) expect(texts).toContain(text);
      }
  });
});
