import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
import { drawPoppler, hasPoppler, popplerLabels } from "../../test/pdf/poppler";
import { readPdfjs } from "../../test/pdf/readers";
import { type PdfFile, type PdfResult, pdf } from ".";

setDefaultTimeout(60_000);

/**
 * Some viewers throw away a whole list, or hide what belongs to it, when one value in it is wrong or the list is empty. The
 * file itself may look fine, because viewers do not read a value that means nothing in it.
 */
const data = (result: PdfResult<PdfFile>) => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
/** Two pages, turned and in the opposite order. */
const changed = async (bytes: Uint8Array) => ({
  rotated: data(await pdf.rotatePages(bytes, { degrees: 90 })),
  reversed: data(await pdf.reorderPages(bytes, [2, 1])),
});

const labelled = (list: string) => {
  const draft = new Draft("labels");
  for (let page = 0; page < 2; page++) draft.page();
  return draft.build(`/PageLabels << /Nums [${list}] >>`);
};

describe("page labels with a value that no label can have", () => {
  for (const [list, labels, lost] of [
    ["0 << /S /D >> 0.5 << /S /D >>", ["1", "2"]],
    ["-1 << /S /r >> 1 << /S /D >>", ["", "1"]],
    ["0 << /S /D >> 7 << /S /D /St 0 >>", ["1", "2"]],
    // Viewers do not read an entry that a later one for the same page replaces, so nothing in it counts.
    ["0 << /S (D) /St 0 >> 0 << /S /r >>", ["i", "ii"]],
    ["0 << /S /D /St 0 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St 1.5 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St -3 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St /Two >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St 99999999999 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /Words /P (p) >> 1 << /S /r /St 4 >>", ["p", "iv"], "PageLabels.S"],
    ["0 () 1 << /S /D >>", ["", "1"], "PageLabels.Nums"],
    ["0 << /S /D >> 1 null", ["1", ""], "PageLabels.Nums"],
    ["0 << /S /D >> 1 999 0 R", ["1", ""], "PageLabels.Nums"],
  ] as const)
    test(list, async () => {
      const { rotated, reversed } = await changed(labelled(list));
      expect((await readPdfjs(rotated.bytes)).labels).toEqual([...labels]);
      expect((await readPdfjs(reversed.bytes)).labels).toEqual(labels.toReversed());
      for (const { notices } of [rotated, reversed])
        expect(notices).toMatchObject(lost ? [{ code: "document_entry_removed", entry: lost }] : []);
    });
});

/**
 * A file with one fault shows in the result what the file without the fault shows. Poppler reads only its comments of
 * PostScript and its pictures here, so the continuous integration, which has neither tool, checks only pdf.js.
 */
describe("labels of a faulty file show what those of a clean file show", () => {
  const file = (tree: (draft: Draft) => string) => {
    const draft = new Draft("labels");
    for (let page = 0; page < 3; page++) draft.page();
    return draft.build(`/PageLabels ${tree(draft)}`);
  };
  const flat = (list: string) => file(() => `<< /Nums [${list}] >>`);
  const levels = (first: string) =>
    file(({ pdf: raw }) => {
      const low = raw.add(`<< /Limits [0 1] /Nums [${first} 1 << /S /r /St 4 >>] >>`);
      const high = raw.add("<< /Limits [2 2] /Nums [2 << /S /A >>] >>");
      const middle = raw.add(`<< /Limits [0 1] /Kids [${low} 0 R] >>`);
      return `<< /Kids [${middle} 0 R ${high} 0 R] >>`;
    });
  const CASES = {
    "a wrong start number": [flat("0 << /S /D /St 0 >> 2 << /S /r /St 4 >>"), flat("0 << /S /D >> 2 << /S /r /St 4 >>")],
    "an empty text as a label": [flat("0 () 1 << /S /D >>"), flat("0 << >> 1 << /S /D >>")],
    "an empty label beside a wrong one": [flat("0 << >> 1 << /S /D /St 0 >>"), flat("0 << >> 1 << /S /D >>")],
    "a style that no viewer knows": [flat("0 << /S /Words /P (p) >> 2 << /S /r >>"), flat("0 << /P (p) >> 2 << /S /r >>")],
    "two labels for one page": [flat("0 << /S /D /St 0 >> 0 << /S /r >> 2 << /S /D >>"), flat("0 << /S /r >> 2 << /S /D >>")],
    "a tree with several levels": [levels("0 << /S /D /St 0 >>"), levels("0 << /S /D >>")],
    "labels in a wrong order": [flat("2 << /S /D /St 0 >> 0 << /S /r >>"), flat("0 << /S /r >> 2 << /S /D >>")],
  };
  const results = async (bytes: Uint8Array) => [
    data(await pdf.rotatePages(bytes, { degrees: 90 })).bytes,
    data(await pdf.reorderPages(bytes, [3, 1, 2])).bytes,
  ];
  for (const [label, [faulty, clean]] of Object.entries(CASES)) {
    test(`${label}, in pdf.js`, async () => {
      const [got, want] = await Promise.all([results(faulty!), results(clean!)]);
      for (const [index, bytes] of got.entries()) {
        const labels = (await readPdfjs(want[index]!)).labels;
        expect(labels).not.toBeNull();
        expect((await readPdfjs(bytes)).labels).toEqual(labels);
      }
    });
    test.skipIf(!hasPoppler)(`${label}, in Poppler`, async () => {
      const [got, want] = await Promise.all([results(faulty!), results(clean!)]);
      for (const [index, bytes] of got.entries()) {
        const labels = await popplerLabels(want[index]!);
        expect(labels).toHaveLength(3);
        expect(await popplerLabels(bytes)).toEqual(labels);
      }
    });
  }
});

describe("the list of layers", () => {
  /** Both lists of layers, with the number of their places. `undefined`: there is no such list. */
  const lists = async (bytes: Uint8Array) => {
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    const layers = document.catalog.lookup(PDFName.of("OCProperties"), PDFDict);
    const view = layers.lookup(PDFName.of("D"));
    const size = (list: unknown) => (list instanceof PDFArray ? list.size() : undefined);
    return {
      all: size(layers.lookup(PDFName.of("OCGs"))),
      off: view instanceof PDFDict ? size(view.lookup(PDFName.of("OFF"))) : "no view",
    };
  };
  // Poppler hides content that belongs to layers when there is an empty list, and stops reading at an empty place.
  for (const entries of [
    "/D << >>",
    "/D << /BaseState /OFF >>",
    "/OCGs null /D << >>",
    "/OCGs [] /D << >>",
    "/OCGs [LAYER]",
    "/OCGs [null LAYER] /D << /OFF [null LAYER] >>",
  ])
    test(`is there only if the file has it, with all its places: ${entries}`, async () => {
      const draft = new Draft("layers");
      for (let page = 0; page < 2; page++) draft.page();
      const layer = draft.pdf.add("<< /Type /OCG /Name (layer) >>");
      const bytes = draft.build(`/OCProperties << ${entries.replaceAll("LAYER", `${layer} 0 R`)} >>`);
      const before = await lists(bytes);
      const { rotated, reversed } = await changed(bytes);
      expect([await lists(rotated.bytes), await lists(reversed.bytes)]).toEqual([before, before]);
    });

  for (const entries of ["/D << >>", "/OCGs [null LAYER] /D << /OFF [LAYER] >>"])
    test.skipIf(!hasPoppler)(`Poppler draws the same pages as before: ${entries}`, async () => {
      const draft = new Draft("layers");
      const layer = draft.pdf.add("<< /Type /OCG /Name (layer) >>");
      // Poppler hides content only here, where the page names a group of layers and not the layer itself.
      const group = draft.pdf.add(`<< /Type /OCMD /OCGs [${layer} 0 R] >>`);
      for (let page = 0; page < 2; page++) {
        const number = draft.page({ content: "/OC /Layer BDC 0 g 150 200 60 60 re f EMC" });
        const object = draft.pdf.objects[number]!;
        object.body = object.body.replace("/Resources <<", `/Resources << /Properties << /Layer ${group} 0 R >>`);
      }
      const bytes = draft.build(`/OCProperties << ${entries.replaceAll("LAYER", `${layer} 0 R`)} >>`);
      const result = data(await pdf.reorderPages(bytes, [2, 1]));
      expect(await drawPoppler(result.bytes)).toEqual((await drawPoppler(bytes)).toReversed());
    });
});
