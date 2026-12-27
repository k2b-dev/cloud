import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { type PDFDict, PDFName, PDFNull, PDFString } from "@cantoo/pdf-lib";
import { Draft, readable } from "../../test/pdf/collection";
import { marked, missing } from "../../test/pdf/walk";
import { type PdfNotice, pdf } from ".";
import { Copier } from "./copy";

setDefaultTimeout(60_000);

const plain = (() => {
  const draft = new Draft("plain");
  for (let page = 0; page < 3; page++) draft.page();
  return draft.build();
})();
const FORMS = ["FORM_NOT_FIRST", "SEVERAL_FORMS"];
/** What is gone after appending the files, or the reason why there is no result. */
const check = async (...files: Uint8Array[]) => {
  const result = await pdf.append(files);
  return result.ok ? missing(files, result.data) : `${result.error.code}: ${result.error.message}`;
};
const forms = async (file: Uint8Array) => {
  const info = await pdf.inspect(file);
  return info.ok && info.data.protection !== "password" && info.data.fields.length > 0;
};

describe("nothing disappears without a notice", () => {
  // The library that reads the files for this test takes two numbers of this one for a single number.
  for (const { name, bytes } of readable().filter((sample) => sample.name !== "packed-without-space"))
    for (const kind of ["as it is", "with an unknown entry in every dictionary"])
      test(`${name}, ${kind}`, async () => {
        const file = kind === "as it is" ? bytes : await marked(bytes);
        expect(await check(file, plain)).toEqual([]);
        if (await forms(file)) {
          for (const files of [
            [plain, file],
            [file, file],
          ] as const)
            expect(String(await check(...files)).split(":")[0]!).toBeOneOf(FORMS);
          return;
        }
        expect(await check(plain, file)).toEqual([]);
        expect(await check(file, file)).toEqual([]);
      });
});

/** Appends the files while the copy leaves out or changes something and tells nobody. */
const sabotaged = async (files: readonly Uint8Array[], spoil: (out: PDFDict, original: PDFDict) => void) => {
  const { dictionary } = Copier.prototype;
  const spy = spyOn(Copier.prototype, "dictionary").mockImplementation(function (this: Copier, original, skip) {
    const out = dictionary.call(this, original, skip);
    if (this.appended) spoil(out, original);
    return out;
  });
  try {
    const result = await pdf.append(files);
    return result.ok ? "ok" : result.error.code;
  } finally {
    spy.mockRestore();
  }
};

describe("a loss that nobody named ends the call", () => {
  const samples = readable().filter(({ name }) => ["notes-and-scripts", "layers", "bookmarks", "attachments", "file-links"].includes(name));
  for (const { name, bytes } of samples)
    test(name, async () => {
      const file = await marked(bytes);
      let copied = 0;
      const mark = PDFName.of("Mark");
      expect(
        await sabotaged([plain, file], (out) => {
          if (out.has(mark)) copied++;
        }),
      ).toBe("ok");
      expect(copied).toBeGreaterThan(5);
      for (let at = 0; at < copied; at++)
        for (const change of ["gone", "null", "another text"]) {
          let next = 0;
          const code = await sabotaged([plain, file], (out) => {
            if (!out.has(mark) || next++ !== at) return;
            if (change === "gone") out.delete(mark);
            else out.set(mark, change === "null" ? PDFNull : PDFString.of("other"));
          });
          expect({ at, change, code }).toEqual({ at, change, code: "UNSUPPORTED" });
        }
    });
});

/** One page and what `entries` puts into the catalog. */
const withEntries = (entries: (draft: Draft, page: number) => string, page: (draft: Draft) => string = () => "", link = "") => {
  const draft = new Draft("small");
  const number = draft.pdf.reserve();
  const catalog = entries(draft, number);
  draft.page({ entries: page(draft), annotations: link ? [`<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] ${link} >>`] : [] }, number);
  return draft.build(catalog);
};
const LAYERS = (more: string, view: string) =>
  withEntries((draft) => `/OCProperties << /OCGs [${draft.pdf.add("<< /Type /OCG /Name (layer) >>")} 0 R] /D << ${view} >> ${more} >>`);

describe("small things of an appended file", () => {
  const removed = (...entries: string[]): PdfNotice[] => entries.map((entry) => ({ code: "document_entry_removed", document: 1, entry }));
  const lost: PdfNotice[] = [{ code: "links_removed", document: 1, count: 1 }];
  const nothing = () => "";
  const CASES: Record<string, { first?: Uint8Array; file: Uint8Array; notices: PdfNotice[] }> = {
    "the name of the list of layers and how it is shown": {
      first: LAYERS("", ""),
      file: LAYERS("", "/Name (view) /Creator (program) /ListMode /VisiblePages"),
      notices: removed("OCProperties.D.Name", "OCProperties.D.Creator", "OCProperties.D.ListMode"),
    },
    "other views of the layers": {
      first: LAYERS("", ""),
      file: LAYERS("/Configs [<< /Name (other) >>]", ""),
      notices: removed("OCProperties.Configs"),
    },
    "no other view of the layers": { first: LAYERS("", ""), file: LAYERS("/Configs []", ""), notices: [] },
    "fonts and settings of a form without fields": {
      file: withEntries(({ font }) => `/AcroForm << /Fields [] /DR << /Font << /F ${font} 0 R >> >> /DA (/F 9 Tf) /SigFlags 2 >>`),
      notices: removed("AcroForm.DR", "AcroForm.DA"),
    },
    "a link to a name that the file does not have": { file: withEntries(nothing, nothing, "/Dest (nowhere)"), notices: lost },
    "a jump to a name that the file does not have": {
      file: withEntries(nothing, nothing, "/A << /S /GoTo /D (nowhere) >>"),
      notices: lost,
    },
    "a target with more values than its kind needs": {
      file: withEntries((_, page) => `/Names << /Dests << /Names [(place) [${page} 0 R /XYZ 1 2 3 4 5 6 7 (more)]] >> >>`),
      notices: [],
    },
    "the number of a page for tags that the file does not have": {
      file: withEntries(nothing, () => "/StructParents 0 /Tabs /S"),
      notices: [],
    },
    "the number of a page for its tags": {
      file: withEntries(
        () => "/StructTreeRoot << /Type /StructTreeRoot >>",
        () => "/StructParents 0",
      ),
      notices: [{ code: "tags_removed", document: 1 }],
    },
    "data that names an older catalog": {
      file: withEntries(
        nothing,
        ({ pdf: raw }) => `/PieceInfo << /App << /Private ${raw.add("<< /Type /Catalog /Pages 999 0 R >>")} 0 R >> >>`,
      ),
      notices: removed("Private"),
    },
    "data that names the form, which has no fields": {
      file: (() => {
        const draft = new Draft("form");
        const form = draft.pdf.add("<< /Fields [] >>");
        draft.page({ entries: `/PieceInfo << /App << /Private [${form} 0 R] >> >>` });
        return draft.build(`/AcroForm ${form} 0 R`);
      })(),
      notices: removed("Private"),
    },
    "an unknown entry of the catalog and the page": {
      file: withEntries(
        () => "/Mark (catalog)",
        () => "/Mark (page)",
      ),
      notices: removed("Page.Mark", "Mark"),
    },
  };
  for (const [label, { first = plain, file, notices }] of Object.entries(CASES))
    test(label, async () => {
      const result = await pdf.append([first, file]);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.data.notices).toEqual(notices);
      expect(await missing([first, file], result.data)).toEqual([]);
    });
});

test("a form that lists a field below another one, which does not know it", async () => {
  const draft = new Draft("form");
  const [parent, known, unknown] = [draft.pdf.reserve(), draft.pdf.reserve(), draft.pdf.reserve()];
  draft.pdf.set(parent, `<< /T (parent) /FT /Tx /Kids [${known} 0 R] >>`);
  draft.pdf.set(known, `<< /T (known) /Parent ${parent} 0 R >>`);
  draft.pdf.set(unknown, `<< /T (unknown) /Parent ${parent} 0 R >>`);
  draft.page();
  const file = draft.build(`/AcroForm << /Fields [${parent} 0 R ${unknown} 0 R] >>`);
  for (const result of [await pdf.append([file, plain]), await pdf.rotatePages(file, { degrees: 90 }), await pdf.reorderPages(file, [1])])
    expect(result.ok ? "ok" : result.error).toMatchObject({
      code: "UNSUPPORTED",
      message: "Something in the file cannot be kept, and no notice can name it: AcroForm.Fields.",
      document: 0,
    });
});
