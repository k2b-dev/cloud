import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFString } from "@cantoo/pdf-lib";
import { Draft, layerPages, MEMBERSHIPS, PRINTED, REVERSED, readable } from "../../test/pdf/collection";
import { readPdfjs } from "../../test/pdf/readers";
import { MISREAD, marked, missing } from "../../test/pdf/walk";
import { type PdfAppendNotice, pdf } from ".";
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
  for (const { name, bytes } of readable().filter((sample) => !MISREAD.has(sample.name)))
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
  const removed = (...entries: string[]): PdfAppendNotice[] =>
    entries.map((entry) => ({ code: "document_entry_removed", document: 1, entry }));
  const lost: PdfAppendNotice[] = [{ code: "links_removed", document: 1, count: 1 }];
  const nothing = () => "";
  const CASES: Record<string, { first?: Uint8Array; file: Uint8Array; notices: PdfAppendNotice[] }> = {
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
  const message = "Something in the file cannot be kept, and no notice can name it: AcroForm.Fields.";
  expect(await pdf.append([file, plain])).toMatchObject({ error: { code: "UNSUPPORTED", message, document: 0 } });
  for (const result of [await pdf.rotatePages(file, { degrees: 90 }), await pdf.reorderPages(file, [1])])
    expect(result.ok ? "ok" : result.error).toEqual({ code: "UNSUPPORTED", status: 422, message });
});

describe("one list for all files", () => {
  const layered = readable().find(({ name }) => name === "layers")!.bytes;
  /** Viewers show everything in a file that lacks the list of layers or the view. */
  const WITHOUT: Record<string, (groups: readonly string[]) => string> = {
    "no list of layers": () => "",
    "a view without a list": () => "/OCProperties << /D << /BaseState /OFF >> >>",
    "a list without a view": (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] >>`,
    "a list with some of the layers, without a view": (groups) => `/OCProperties << /OCGs [${groups[1]}] >>`,
  };
  for (const [label, catalog] of Object.entries(WITHOUT)) {
    test(`content of layers stays: ${label}`, async () => {
      const file = layerPages("open", catalog);
      for (const files of [[file], [file, plain], [file, layered], [layered, file], [file, layered, file], [plain, file, layered]]) {
        const result = await pdf.append(files);
        if (!result.ok) throw new Error(result.error.message);
        expect(await missing(files, result.data)).toEqual([]);
        const { layers } = await readPdfjs(result.data.bytes);
        if (files.includes(layered))
          expect(layers).toMatchObject({
            "open content": true,
            "open form": true,
            "open comment": true,
            "open pattern": true,
            "layers hidden": false,
          });
      }
    });
    for (const [rule, make] of Object.entries(REVERSED))
      test(`content that needs a layer to be off is refused next to other layers: ${label}, ${rule}`, async () => {
        const file = layerPages("open", catalog, { memberships: { [rule]: make } });
        expect(await check(file)).toEqual([]);
        expect(await check(plain, file)).toEqual([]);
        for (const [files, document] of [
          [[file, layered], 0],
          [[layered, file], 1],
        ] as const)
          expect(await pdf.append([...files])).toMatchObject({
            error: { code: "UNSUPPORTED", document, message: expect.stringContaining("layer (OCMD)") },
          });
      });
  }
  test("a layer that is off for some use stays visible, and a notice says that this is gone", async () => {
    const use: PdfAppendNotice[] = [{ code: "document_entry_removed", document: 1, entry: "OCProperties.OCGs.Usage" }];
    for (const usage of [PRINTED, "/Usage << /Print << /PrintState /OFF >> >>"])
      for (const [label, catalog] of Object.entries(WITHOUT)) {
        const file = layerPages("open", catalog, { usage });
        for (const [first, notices] of [
          [layered, use],
          // With this view, the list of the file starts to count.
          [layerPages("view", () => "/OCProperties << /D << >> >>"), label.startsWith("a list") ? use : []],
        ] as const) {
          const result = await pdf.append([first, file]);
          if (!result.ok) throw new Error(result.error.message);
          expect({ label, notices: result.data.notices }).toEqual({ label, notices: [...notices] });
          expect(await missing([first, file], result.data)).toEqual([]);
          expect(
            Object.entries((await readPdfjs(result.data.bytes)).layers).filter(([name, on]) => name.startsWith("open") && !on),
          ).toEqual([]);
        }
      }
  });
  test("content of layers in a file that switches them stays as it was", async () => {
    for (const state of ["/ON", "/OFF"]) {
      const file = layerPages("own", (groups) => `/OCProperties << /OCGs [${groups.join(" ")}] /D << ${state} [${groups[0]}] >> >>`, {
        memberships: { ...MEMBERSHIPS, ...REVERSED },
      });
      for (const files of [
        [file, layered],
        [layered, file],
        [file, layerPages("open")],
      ])
        expect(await check(...files)).toEqual([]);
    }
  });
  test("the comparison finds content of a layer that is not in the list", async () => {
    const file = layerPages("open");
    const spy = spyOn(Copier.prototype, "copied").mockImplementation(() => new Map().keys());
    try {
      expect(await check(file, layered)).toStartWith("UNSUPPORTED");
      expect(await check(layered, file)).toStartWith("UNSUPPORTED");
    } finally {
      spy.mockRestore();
    }
  });

  test("an odd entry in the list of layers does not reach the layers of another file", async () => {
    const odd = (list: string, view: string) => {
      const draft = new Draft("odd");
      const [known, unknown] = [draft.pdf.add("<< /Type /OCG /Name (known) >>"), draft.pdf.add("<< /Type /OCG /Name (unknown) >>")];
      draft.page();
      const fill = (text: string) => text.replaceAll("KNOWN", `${known} 0 R`).replaceAll("OTHER", `${unknown} 0 R`);
      return draft.build(`/OCProperties << /OCGs [${fill(list)}] /D << ${fill(view)} >> >>`);
    };
    for (const [list, view, entries] of [
      ["null KNOWN 999 0 R", "/OFF [null KNOWN] /ON [999 0 R]", []],
      ["KNOWN", "/OFF [OTHER KNOWN] /ON [OTHER]", ["OCProperties.D.ON", "OCProperties.D.OFF"]],
    ] as const) {
      const file = odd(list, view);
      for (const files of [
        [file, layered],
        [layered, file],
      ]) {
        const result = await pdf.append(files);
        if (!result.ok) throw new Error(result.error.message);
        const document = files.indexOf(file);
        expect(result.data.notices.filter((notice) => "entry" in notice && /\.O(N|FF)$/.test(notice.entry))).toEqual(
          entries.map((entry) => ({ code: "document_entry_removed", document, entry })),
        );
        const { catalog, context } = await PDFDocument.load(result.data.bytes, { updateMetadata: false });
        const layers = catalog.lookup(PDFName.of("OCProperties"), PDFDict);
        const all = layers.lookup(PDFName.of("OCGs"), PDFArray).asArray();
        expect(all.map((layer) => context.lookup(layer) instanceof PDFDict)).toEqual([true, true, true]);
        const states = ["ON", "OFF"].flatMap((key) => layers.lookup(PDFName.of("D"), PDFDict).lookup(PDFName.of(key), PDFArray).asArray());
        expect(states.toSorted()).toEqual(all.toSorted());
        expect((await readPdfjs(result.data.bytes)).layers).toEqual({ known: false, "layers shown": true, "layers hidden": false });
      }
    }
    for (const list of ["5 KNOWN", "<< /Type /OCG /Name (direct) >> KNOWN"])
      expect(await check(odd(list, ""), layered)).toStartWith("DAMAGED");
  });

  const labelled = (list: string) => {
    const draft = new Draft("labels");
    for (let page = 0; page < 2; page++) draft.page();
    return draft.build(`/PageLabels << /Nums [${list}] >>`);
  };
  test("a wrong page label does not reach the labels of another file", async () => {
    const good = labelled("0 << /P (A-) /S /D >>");
    for (const [list, labels, entry] of [
      ["0 << /S /D >> 0.5 << /S /D >>", ["1", "2"]],
      ["-1 << /S /r >> 1 << /S /D >>", ["", "1"]],
      ["0 << /S /D /St 0 >>", ["1", "2"], "PageLabels.St"],
      ["0 << /S /D /St 1.5 >>", ["1", "2"], "PageLabels.St"],
      ["0 << /S /D /St -3 >>", ["1", "2"], "PageLabels.St"],
      ["0 << /S /Words /P (p) >>", ["p", "p"], "PageLabels.S"],
      ["0 ()", ["", ""], "PageLabels.Nums"],
    ] as const)
      for (const last of [true, false]) {
        const files = last ? [good, labelled(list)] : [labelled(list), good];
        const result = await pdf.append(files);
        if (!result.ok) throw new Error(result.error.message);
        const own = ["A-1", "A-2"];
        expect((await readPdfjs(result.data.bytes)).labels).toEqual(last ? [...own, ...labels] : [...labels, ...own]);
        expect(result.data.notices).toEqual(entry ? [{ code: "document_entry_removed", document: last ? 1 : 0, entry }] : []);
        expect(await missing(files, result.data)).toEqual([]);
      }
  });
  test("the comparison finds a wrong number in the page labels", async () => {
    // The second page has the number 4322, which stands nowhere in the file.
    const file = labelled("0 << /S /D /St 4321 >>");
    for (const wrong of [0, 1.5, 9]) {
      const { of } = PDFNumber;
      const spy = spyOn(PDFNumber, "of").mockImplementation((value) => of(value === 4322 ? wrong : value));
      try {
        const result = await pdf.reorderPages(file, [2, 1]);
        expect(result.ok ? "ok" : result.error.message).toContain("no notice can name it: PageLabels");
      } finally {
        spy.mockRestore();
      }
    }
  });

  test("odd bookmarks, places and attached files take nothing from another file", async () => {
    const good = ["bookmarks", "attachments"].map((name) => readable().find((sample) => sample.name === name)!.bytes);
    const bookmark = (entries: string) => (draft: Draft, page: number) => {
      const [root, item] = [draft.pdf.reserve(), draft.pdf.reserve()];
      draft.pdf.set(root, `<< /First ${item} 0 R /Last ${item} 0 R /Count 1.5 >>`);
      draft.pdf.set(item, `<< /Parent ${root} 0 R /Dest [${page} 0 R /Fit] ${entries} >>`);
      return `/Outlines ${root} 0 R`;
    };
    for (const catalog of [
      bookmark("/Count 0.5"),
      bookmark("/Title 5 /C [1 (x)] /F (x)"),
      bookmark("/Title (odd) /A 5"),
      () => "/Names << /EmbeddedFiles << /Names [(a) 5 (b) null (c) << >>] >> >>",
      () => "/Names << /Dests << /Names [(a) 5 (b) null (c) << /D 1 >>] >> >> /Dests << /d 5 /e [] >>",
      () => "/AF [5 null << >>]",
    ]) {
      const odd = withEntries(catalog);
      for (const file of good) {
        const before = await readPdfjs(file);
        for (const files of [
          [file, odd],
          [odd, file],
        ]) {
          const result = await pdf.append(files);
          if (!result.ok) throw new Error(result.error.message);
          const after = await readPdfjs(result.data.bytes);
          expect(after.attachments).toEqual(expect.arrayContaining(before.attachments));
          expect(after.bookmarks.map((line) => line.replace(/\d+$/, ""))).toEqual(
            expect.arrayContaining(before.bookmarks.map((line) => line.replace(/\d+$/, ""))),
          );
        }
      }
    }
  });
});
