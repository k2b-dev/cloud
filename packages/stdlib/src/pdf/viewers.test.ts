import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { Draft } from "../../test/pdf/collection";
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
    ["0 << /S /D /St 0 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St 1.5 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St -3 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St /Two >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /D /St 99999999999 >>", ["1", "2"], "PageLabels.St"],
    ["0 << /S /Words /P (p) >> 1 << /S /r /St 4 >>", ["p", "iv"], "PageLabels.S"],
  ] as const)
    test(list, async () => {
      const { rotated, reversed } = await changed(labelled(list));
      expect((await readPdfjs(rotated.bytes)).labels).toEqual([...labels]);
      expect((await readPdfjs(reversed.bytes)).labels).toEqual(labels.toReversed());
      for (const { notices } of [rotated, reversed])
        expect(notices).toMatchObject(lost ? [{ code: "document_entry_removed", entry: lost }] : []);
    });
  test("a label that is no dictionary is damage", async () => {
    expect(await pdf.rotatePages(labelled("0 (one)"), { degrees: 90 })).toMatchObject({ error: { code: "DAMAGED" } });
  });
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
});
