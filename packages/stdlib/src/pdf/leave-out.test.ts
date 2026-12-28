import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFRef } from "@cantoo/pdf-lib";
import {
  ACTION_PLACES,
  ACTIONS,
  Draft,
  LONG_LISTS,
  large,
  longList,
  MANY_PAGES,
  manyPages,
  markedPicture,
  markOf,
  readable,
  withAction,
} from "../../test/pdf/collection";
import { RawPdf } from "../../test/pdf/raw-pdf";
import { readPdfjs } from "../../test/pdf/readers";
import { compareObjects } from "../../test/pdf/walk";
import { type PdfError, type PdfLeftOutNotice, type PdfPart, type PdfResult, pdf } from ".";

// What `extractPages` and `split` leave out. `pdf.test.ts` runs them on every file of the collection as well.
setDefaultTimeout(60_000);

const data = <T>(result: PdfResult<T>): T => {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
};
const refused = (result: PdfResult<unknown>): PdfError => {
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
};
const files = new Map(readable().map((sample) => [sample.name, sample.bytes]));
const file = (name: string) => files.get(name)!;
const notices = async (result: Promise<PdfResult<PdfPart>>): Promise<PdfLeftOutNotice[]> => data(await result).notices;
/** Everything that the file holds, unpacked. */
const contents = (bytes: Uint8Array) => {
  const text = Buffer.from(bytes).toString("latin1");
  let all = text;
  for (const { index } of text.matchAll(/stream\r?\n/g)) {
    try {
      all += inflateSync(bytes.subarray(text.indexOf("\n", index) + 1)).toString("latin1");
    } catch {
      // not packed
    }
  }
  // Every page of the file `marked` names all marks in data of its own.
  return all.replaceAll([1, 2, 3].map(markOf).join(" "), "");
};
describe("what goes with a page", () => {
  test("fields, bookmarks, links and places of pages that are left out", async () => {
    expect(await notices(pdf.extractPages(file("form"), [1, 2]))).toEqual([
      { code: "form_fields_removed", count: 1, fields: ["address.note"] },
    ]);
    expect(await notices(pdf.extractPages(file("bookmarks"), [1]))).toEqual([
      { code: "bookmarks_removed", count: 3 },
      { code: "destinations_removed", count: 2 },
      { code: "links_removed", count: 3 },
    ]);
    // Bookmarks above one that stays keep their title and lose their target.
    expect(await notices(pdf.extractPages(file("bookmarks"), [4]))).toEqual([
      { code: "bookmarks_removed", count: 3 },
      { code: "destinations_removed", count: 2 },
    ]);
  });
  test("a page that does not say what it is", async () => {
    const draft = new RawPdf();
    const [catalog, tree, outlines] = [draft.reserve(), draft.reserve(), draft.reserve()];
    const one = draft.reserve();
    const two = draft.add(`<< /Parent ${tree} 0 R >>`);
    const link = `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /Dest [${two} 0 R /Fit] >>`;
    draft.set(one, `<< /Type /Page /Parent ${tree} 0 R /Annots [${link}] >>`);
    const item = draft.add(`<< /Title (two) /Parent ${outlines} 0 R /Dest (two) >>`);
    draft.set(outlines, `<< /Type /Outlines /First ${item} 0 R /Last ${item} 0 R /Count 1 >>`);
    draft.set(tree, `<< /Type /Pages /Count 2 /Kids [${one} 0 R ${two} 0 R] /MediaBox [0 0 99 99] >>`);
    draft.set(
      catalog,
      `<< /Type /Catalog /Pages ${tree} 0 R /Outlines ${outlines} 0 R /Names << /Dests << /Names [(two) [${two} 0 R /Fit]] >> >> >>`,
    );
    const bytes = draft.build(catalog);
    expect(await notices(pdf.extractPages(bytes, [1]))).toEqual([
      { code: "bookmarks_removed", count: 1 },
      { code: "destinations_removed", count: 1 },
      { code: "links_removed", count: 1 },
    ]);
    expect(await notices(pdf.extractPages(bytes, [2]))).toEqual([]);
  });
  test("files attached to a page that is left out", async () => {
    expect(await notices(pdf.extractPages(file("attachments"), [1, 3]))).toEqual([
      { code: "attachments_removed", count: 1, files: ["memo.txt"] },
    ]);
    // One file belongs to the first two pages. It stays as long as one of them does.
    expect(await notices(pdf.extractPages(file("page-files"), [2]))).toEqual([
      { code: "attachments_removed", count: 1, files: ["alone.txt"] },
    ]);
    expect(data(await pdf.inspect(file("page-files")))).toMatchObject({
      attachments: [
        { name: "shared.txt", page: 1 },
        { name: "shared.txt", page: 2 },
        { name: "alone.txt", page: 3 },
      ],
    });
  });
  test("a file that a comment shows belongs to its page, although the document lists it", async () => {
    const listed = file("page-files-listed");
    const marks = [1, 2, 3].map((page) => `${markOf(page)}.txt`);
    expect(data(await pdf.inspect(listed))).toMatchObject({
      attachments: [
        { name: "document.txt" },
        { name: marks[0], page: 1 },
        { name: "two pages.txt", page: 1 },
        { name: marks[1], page: 2 },
        { name: marks[2], page: 3 },
        { name: "two pages.txt", page: 3 },
      ],
    });
    const parts = data(await pdf.split(listed, [[1], [2], [3]]));
    const names = [[marks[0]!, "two pages.txt"], [marks[1]!], [marks[2]!, "two pages.txt"]].map((own) => ["document.txt", ...own]);
    for (const [index, { bytes, notices }] of parts.entries()) {
      const info = data(await pdf.inspect(bytes));
      expect(info.protection !== "password" && info.attachments.map(({ name }) => name)).toEqual(names[index]!);
      const gone = [...marks, "two pages.txt"].filter((name) => !names[index]!.includes(name));
      expect(notices).toEqual([{ code: "attachments_removed", count: expect.any(Number), files: expect.any(Array) }]);
      expect(notices.flatMap((notice) => ("files" in notice ? notice.files : [])).sort()).toEqual(gone.sort());
      expect(contents(bytes)).toContain("a file of the document");
      expect(contents(bytes).includes("a file of two pages")).toBe(index !== 1);
    }
  });
  for (const [kind, action] of Object.entries(ACTIONS))
    test(`an action that loses its target: ${kind}`, async () => {
      for (const place of ACTION_PLACES)
        for (const target of [2, 3] as const) {
          const { bytes, notices } = data(await pdf.extractPages(withAction(action, place, target), [1, 3]));
          const said = notices.filter(({ code }) => code === "links_removed" || code === "bookmarks_removed");
          // No page of an article or of a mailing can be told apart, so these two parts go with any page.
          const lost = target === 2 || kind === "Thread" || kind === "GoToDp";
          expect({ place, target, said }).toEqual({
            place,
            target,
            said: lost ? [{ code: place === "bookmark" ? "bookmarks_removed" : "links_removed", count: 1 }] : [],
          });
          expect(contents(bytes)).not.toContain(markOf(2));
          // What comes before the action still works.
          if (place.startsWith("next")) expect(contents(bytes)).toContain("https://example.com");
        }
    });
  test("the page that lists a comment or a field has it, whatever page the comment names itself", async () => {
    const draft = new Draft("wrong page");
    const [one, two] = [draft.pdf.reserve(), draft.pdf.reserve()];
    const field = draft.pdf.add(`<< /Type /Annot /Subtype /Widget /P ${one} 0 R /Rect [9 9 20 20] /FT /Tx /T (city) /V (Ulm on page 2) >>`);
    const comment = draft.pdf.add(`<< /Type /Annot /Subtype /Text /P ${one} 0 R /Rect [9 30 20 40] /Contents (comment on page 2) >>`);
    draft.page({}, one);
    draft.page({ annotations: [`${field} 0 R`, `${comment} 0 R`] }, two);
    const bytes = draft.build(`/AcroForm << /Fields [${field} 0 R] >>`);
    const [first, second] = data(await pdf.split(bytes, [[1], [2]]));
    expect(first!.notices).toEqual([{ code: "form_fields_removed", count: 1, fields: ["city"] }]);
    expect(contents(first!.bytes)).not.toContain("on page 2)");
    expect(second!.notices).toEqual([]);
    for (const text of ["(Ulm on page 2)", "(comment on page 2)"]) expect(contents(second!.bytes)).toContain(text);
  });
  test("an action with several targets keeps those that are left", async () => {
    const run = async (action: string, place: "link" | "next" = "link") => {
      const { bytes, notices } = data(
        await pdf.extractPages(
          withAction(() => action, place, 2),
          [1, 3],
        ),
      );
      return { text: contents(bytes), count: notices.flatMap((notice) => (notice.code === "links_removed" ? [notice.count] : []))[0] ?? 0 };
    };
    const [gone, kept] = [markOf(2), markOf(3)];
    const both = await run(`/S /Hide /T [(${gone}) (${kept})]`);
    expect(both.count).toBe(1);
    expect(both.text).toContain(`/T [ (${kept}) ]`);
    // These fields are the ones that the action spares. It lost their names and still does the same.
    const spared = await run(`/S /ResetForm /Flags 1 /Fields [(${gone})]`);
    expect(spared.count).toBe(1);
    expect(spared.text).toContain("/ResetForm");
    // What a lost action starts afterwards still runs.
    const chain = await run(`/S /Hide /T (${gone}) /Next << /S /URI /URI (https://example.org) >>`);
    expect(chain.count).toBe(1);
    expect(chain.text).toContain("https://example.org");
    expect(chain.text).not.toContain("/Hide");
  });
});

describe("nothing of a page that is left out stays hidden in the result", () => {
  // Every page of the collection says its number, and what belongs to one page only has a mark with it.
  const foreign = (bytes: Uint8Array, kept: readonly number[]) => {
    const text = contents(bytes);
    // Attached files of the document stay, and one of them is a PDF.
    const drawn = [...text.matchAll(/\((?!.* inner page)[^()]* page (\d+)\) Tj/g)].map((match) => Number(match[1]));
    const marks = [...text.matchAll(/mark-of-page-(\d+)-only/g)].map((match) => Number(match[1]));
    return [...new Set([...drawn, ...marks])].filter((page) => !kept.includes(page));
  };
  for (const [name, bytes] of files)
    test(name, async () => {
      const info = data(await pdf.inspect(bytes));
      if (info.protection === "password") throw new Error("unreachable");
      // These files show the content of one page on other pages too.
      if (["revised", "same-page-twice", "names-like-keys"].includes(name)) return;
      const pages = info.pages.map((page) => page.number);
      const parts = [...pages.map((page) => [page]), pages.slice(1), pages.toReversed().slice(1)].filter((part) => part.length > 0);
      for (const [index, part] of data(await pdf.split(bytes, parts)).entries())
        expect({ pages: parts[index], foreign: foreign(part.bytes, parts[index]!) }).toEqual({ pages: parts[index], foreign: [] });
    });
  test("fields, tags and files", async () => {
    const text = (name: string, gone: string[], kept: string[], result: string) => {
      for (const word of gone) expect(`${name}: ${result.includes(word)} ${word}`).toBe(`${name}: false ${word}`);
      for (const word of kept) expect(result).toContain(word);
    };
    text("form", ["Ada note", "form page 3"], ["Ada city"], contents(data(await pdf.extractPages(file("form"), [1])).bytes));
    text(
      "tagged",
      ["tagged text 1", "tagged text 3"],
      ["tagged text 2"],
      contents(data(await pdf.extractPages(file("tagged"), [2])).bytes),
    );
    text("attachments", ["memo on a page"], ["files page 1"], contents(data(await pdf.extractPages(file("attachments"), [1])).bytes));
  });
  test("each page keeps the pictures that it shows", async () => {
    const list = file("shared-list");
    for (let page = 1; page <= 9; page++) {
      const { bytes, notices } = data(await pdf.extractPages(list, [page]));
      expect(notices).toEqual(page === 7 ? [] : [{ code: "form_fields_removed", count: 1, fields: ["push"] }]);
      expect([...contents(bytes).matchAll(/mark-of-page-(\d+)-only/g)].map((match) => Number(match[1]))).toEqual(page === 9 ? [] : [page]);
    }
    // All pages together keep the list as it is, with the picture that no page shows.
    expect(contents(data(await pdf.rotatePages(list, { degrees: 90 })).bytes)).toContain(markOf(9));
  });
  test("scripts and tags of the document stay when they stand in objects of their own", async () => {
    const { bytes, notices } = data(await pdf.extractPages(file("tangled"), [2]));
    expect(contents(bytes)).toContain("var kept = 1;");
    // Nobody knows one of the entries that the tree of this file has.
    expect(contents(bytes)).not.toContain("/StructTreeRoot");
    expect(contents(data(await pdf.extractPages(file("marked"), [2])).bytes)).toMatch(/\/ParentTree \d+ 0 R/);
    expect(notices).toContainEqual({ code: "document_entry_removed", entry: "Page.Unknown" });
    expect(notices).toContainEqual({ code: "document_entry_removed", entry: "Outlines.Unknown" });
  });
  test("a picture finds in the list of the page what its own list lacks", async () => {
    const { bytes, notices } = data(await pdf.extractPages(file("nested-lists"), [1]));
    expect(notices).toEqual([]);
    for (const key of ["F9", "Dots", "State", "Tiles", "Blend", "Colors", "Base", "Layer"])
      expect(contents(bytes)).toMatch(new RegExp(`/${key} [^D ]`));
    expect(contents(bytes)).toContain("/Helvetica-Bold");
  });
  test("a tag that covers two pages keeps its part of each", async () => {
    const draft = new Draft("tags");
    const { pdf: raw } = draft;
    draft.page();
    draft.page();
    const { pages } = draft;
    const [root, top, first, second, both] = [raw.reserve(), raw.reserve(), raw.reserve(), raw.reserve(), raw.reserve()];
    raw.set(first, `<< /Type /StructElem /S /P /P ${top} 0 R /Pg ${pages[0]} 0 R /K [0] >>`);
    raw.set(second, `<< /Type /StructElem /S /P /P ${top} 0 R /Pg ${pages[1]} 0 R /K [0] >>`);
    raw.set(top, `<< /Type /StructElem /S /Document /P ${root} 0 R /K [${first} 0 R ${second} 0 R ${both} 0 R] >>`);
    raw.set(both, `<< /Type /StructElem /S /H1 /P ${top} 0 R /Pg ${pages[0]} 0 R /K [77 << /Type /MCR /Pg ${pages[1]} 0 R /MCID 8 >>] >>`);
    raw.set(root, `<< /Type /StructTreeRoot /K [${top} 0 R] >>`);
    const bytes = draft.build(`/StructTreeRoot ${root} 0 R /MarkInfo << /Marked true >>`);
    for (const page of [0, 1]) {
      const result = data(await pdf.extractPages(bytes, [page + 1]));
      expect(result.notices).toEqual([]);
      expect(await compareObjects(bytes, result.bytes, [page], [])).toEqual([]);
      const all = (await PDFDocument.load(result.bytes)).context.enumerateIndirectObjects().map(([, value]) => String(value));
      const kids = (kind: string) => all.find((text) => text.includes(kind))?.match(/\/K \[([^\]]*)\]/)?.[1];
      expect(kids("/S /Document")?.match(/ R/g)).toHaveLength(2);
      expect(kids("/S /H1")?.includes("77")).toBe(page === 0);
      expect(kids("/S /H1")?.includes("MCID 8")).toBe(page === 1);
    }
  });
  test("a font keeps everything that a viewer needs to draw it, and a picture what pdfTeX says about it", async () => {
    const draft = new Draft("font");
    const { pdf: raw } = draft;
    const system = raw.add("<< /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>");
    const map = (text: string, more = "") =>
      raw.stream(`/Type /CMap /CMapName /${text} /CIDSystemInfo ${system} 0 R ${more}`, `the map ${text}`);
    const descriptor = raw.add(
      `<< /Type /FontDescriptor /FontName /Mine /Flags 4 /FontFile2 ${raw.stream("/Length1 13", "the font file")} 0 R /CIDSet ${raw.stream("", "the set")} 0 R >>`,
    );
    const inner = raw.add(
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Mine /CIDSystemInfo ${system} 0 R /FontDescriptor ${descriptor} 0 R /CIDToGIDMap ${raw.stream("", "the glyphs")} 0 R /W ${raw.add("[0 [500]]")} 0 R >>`,
    );
    const font = raw.add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /Mine /DescendantFonts [${inner} 0 R] /Encoding ${map("One", `/UseCMap ${map("Two")} 0 R`)} 0 R /ToUnicode ${map("Three")} 0 R >>`,
    );
    const picture = raw.stream(
      `/Type /XObject /Subtype /Form /BBox [0 0 9 9] /PTEX.InfoDict ${raw.add("<< /Producer (a program) >>")} 0 R`,
      "0 0 9 9 re f",
    );
    draft.page({ content: "BT /Mine 12 Tf <0000> Tj ET /Drawing Do" });
    draft.page();
    const page = raw.objects[draft.pages[0]!]!;
    page.body = page.body.replace("/Font <<", `/XObject << /Drawing ${picture} 0 R >> /Font << /Mine ${font} 0 R`);
    const bytes = draft.build();
    const result = data(await pdf.extractPages(bytes, [1]));
    expect(result.notices).toEqual([]);
    expect(await compareObjects(bytes, result.bytes, [0], [])).toEqual([]);
    for (const text of ["font file", "set", "glyphs", "map One", "map Two", "map Three"])
      expect(contents(result.bytes)).toContain(`the ${text}`);
    expect(contents(result.bytes)).toContain("(a program)");
  });
  /** Two pages with one list. The content of the first page comes from the caller. */
  const pair = (write: (pdf: RawPdf) => string) => {
    const pdf = new RawPdf();
    const [catalog, tree, list, one, two] = [1, 2, 3, 4, 5].map(() => pdf.reserve()) as [number, number, number, number, number];
    const pictures = [1, 2].map((page) =>
      pdf.stream(
        `/Type /XObject /Subtype /Image /Width ${markOf(page).length} /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8`,
        markOf(page),
      ),
    );
    pdf.set(list, `<< /XObject << /Im1 ${pictures[0]} 0 R /Im2 ${pictures[1]} 0 R >> >>`);
    const page = (contents: string) =>
      `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 99 99] /Resources ${list} 0 R /Contents ${contents} >>`;
    pdf.set(one, page(write(pdf)));
    pdf.set(two, page(`${pdf.stream("", "/Im2 Do")} 0 R`));
    pdf.set(tree, `<< /Type /Pages /Count 2 /Kids [${one} 0 R ${two} 0 R] >>`);
    pdf.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
    return pdf.build(catalog);
  };
  test("a page whose content cannot be read is refused: nobody knows what it shows", async () => {
    const damagedContent = new Uint8Array([120, 156, 1, 2, 3, 4, 5]);
    for (const write of [
      (pdf: RawPdf) => `${pdf.stream("/Filter /FlateDecode", damagedContent)} 0 R`,
      (pdf: RawPdf) => `[${pdf.stream("", "/Im1 Do")} 0 R ${pdf.stream("/Filter /Unknown", "abc")} 0 R]`,
    ]) {
      expect(["DAMAGED", "UNSUPPORTED"]).toContain(refused(await pdf.extractPages(pair(write), [1])).code);
      expect(await notices(pdf.extractPages(pair(write), [2]))).toEqual([]);
      expect((await pdf.rotatePages(pair(write), { degrees: 90 })).ok).toBe(true);
    }
  });
  test("content in parts, packed in unusual ways", async () => {
    const rows = (text: string) => {
      // One row of 16 bytes at a time, each as the difference to the row above it.
      const plain = Buffer.from(text.padEnd(Math.ceil(text.length / 16) * 16));
      const out: number[] = [];
      for (let row = 0; row < plain.length; row += 16)
        out.push(2, ...plain.subarray(row, row + 16).map((byte, i) => byte - (row > 0 ? plain[row + i - 16]! : 0)));
      return new Uint8Array(out);
    };
    for (const write of [
      // The name is cut in two. Some readers put it together.
      (pdf: RawPdf) => `[${pdf.stream("", "q /I")} 0 R ${pdf.stream("", "m1 Do Q")} 0 R]`,
      (pdf: RawPdf) => `${pdf.stream("/Filter /ASCIIHexDecode", `${Buffer.from("/Im1 Do").toString("hex")}>`)} 0 R`,
      (pdf: RawPdf) =>
        `${pdf.stream("/DecodeParms << /Predictor 12 /Columns 16 >>", rows("q 1 0 0 1 0 0 cm /Im1 Do Q q Q q Q"), true)} 0 R`,
    ]) {
      const { bytes, notices } = data(await pdf.extractPages(pair(write), [1]));
      expect(notices).toEqual([]);
      expect(contents(bytes)).toContain(markOf(1));
      expect(contents(bytes)).not.toContain(markOf(2));
    }
  });
  test("a large file with one list can be split", async () => {
    // Every part would hold all pictures otherwise, and all parts together would be larger than allowed.
    const list = file("shared-list");
    const parts = data(
      await pdf.split(
        list,
        Array.from({ length: 9 }, (_, i) => [i + 1]),
        { maxBytes: list.length },
      ),
    );
    expect(parts).toHaveLength(9);
  });
});

/** The same file with one more entry in every object that is not a page, the page tree or the catalog. */
const withEntry = async (bytes: Uint8Array, key: string, value: (document: PDFDocument) => PDFRef | PDFDict) => {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const target = value(document);
  const page = [PDFName.of("Page"), PDFName.of("Pages"), PDFName.of("Catalog")];
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFRawStream ? object.dict : object;
    if (dict instanceof PDFDict && !page.some((kind) => dict.get(PDFName.of("Type")) === kind)) dict.set(PDFName.of(key), target);
  }
  return document.save({ useObjectStreams: false, updateFieldAppearances: false });
};
/** Finds an object of page 2 by a text or a content that only it has. */
const findMarked = (document: PDFDocument, wanted: (dict: PDFDict, content: string) => boolean): PDFRef => {
  for (const [ref, object] of document.context.enumerateIndirectObjects()) {
    const [dict, content] = object instanceof PDFRawStream ? [object.dict, Buffer.from(object.contents).toString("latin1")] : [object, ""];
    if (dict instanceof PDFDict && wanted(dict, content)) return ref;
  }
  throw new Error("the file has no such object");
};
describe("an entry that nobody knows never brings along something of another page, and a notice names it", () => {
  const secret = markOf(2);
  const TARGETS: Record<string, (document: PDFDocument) => PDFRef | PDFDict> = {
    "a picture": (document) => findMarked(document, (_, content) => content === secret),
    "a comment": (document) => {
      const comments = document.getPage(1).node.Annots()!;
      const ref = document.context.register(comments.lookup(0, PDFDict));
      comments.set(0, ref);
      return ref;
    },
    "data of a program with a page in it": (document) => {
      const data = document.context.obj({ Page: document.getPage(1).ref, Private: document.context.obj({}) });
      return document.context.register(data);
    },
    "a dictionary in the same object": (document) =>
      document.context.obj({ Deep: [{ Picture: findMarked(document, (_, content) => content === secret) }] }) as unknown as PDFDict,
  };
  for (const [kind, target] of Object.entries(TARGETS))
    for (const name of ["marked", "tangled"])
      test(`${kind}, in every object of the file ${name}`, async () => {
        const bytes = await withEntry(file(name), "Vendor", target);
        for (const pages of [[1], [3, 1]]) {
          const result = data(await pdf.extractPages(bytes, pages));
          expect(contents(result.bytes)).not.toContain(secret);
          expect(contents(result.bytes)).not.toContain("/Vendor");
          expect(
            result.notices.filter((notice) => notice.code === "document_entry_removed" && /Vendor/.test(notice.entry)).length,
          ).toBeGreaterThan(3);
          const picks = pages.map((page) => page - 1);
          expect(await compareObjects(bytes, result.bytes, picks, result.notices)).toEqual([]);
        }
      });
  /** Lists that a result writes anew, each with a picture that only page 2 shows, in the place of what belongs there. */
  const WRONG: Record<string, (picture: string) => { catalog?: string; page?: string; trailer?: string }> = {
    "named places": (picture) => ({ catalog: `/Names << /Dests << /Names [(a) ${picture}] >> >>` }),
    "a list as a named place": (picture) => ({ catalog: `/Names << /Dests << /Names [(a) [${picture} /Fit]] >> >>` }),
    "old named places": (picture) => ({ catalog: `/Dests << /a ${picture} >>` }),
    "attached files": (picture) => ({ catalog: `/Names << /EmbeddedFiles << /Names [(a) ${picture}] >> >>` }),
    "files of the document": (picture) => ({ catalog: `/AF [${picture}]` }),
    scripts: (picture) => ({ catalog: `/Names << /JavaScript << /Names [(a) ${picture}] >> >>` }),
    "page labels": (picture) => ({ catalog: `/PageLabels << /Nums [0 ${picture}] >>` }),
    fields: (picture) => ({ catalog: `/AcroForm << /Fields [${picture}] >>` }),
    "order of fields": (picture) => ({ catalog: `/AcroForm << /Fields [] /CO [${picture}] >>` }),
    "default fonts": (picture) => ({ catalog: `/AcroForm << /Fields [] /DR << /Font << /A ${picture} >> >> >>` }),
    layers: (picture) => ({ catalog: `/OCProperties << /OCGs [${picture}] /D << >> >>` }),
    "order of layers": (picture) => ({ catalog: `/OCProperties << /OCGs [] /D << /Order [[${picture}]] >> >>` }),
    tags: (picture) => ({ catalog: `/StructTreeRoot << /Type /StructTreeRoot /K [${picture}] >>` }),
    "tags by number": (picture) => ({ catalog: `/StructTreeRoot << /K [] /ParentTree << /Nums [0 ${picture} 1 [${picture}]] >> >>` }),
    "tags by name": (picture) => ({ catalog: `/StructTreeRoot << /K [] /IDTree << /Names [(a) ${picture}] >> >>` }),
    "the start": (picture) => ({ catalog: `/OpenAction ${picture}` }),
    "a place as the start": (picture) => ({ catalog: `/OpenAction [${picture} /Fit]` }),
    "the description of the file": (picture) => ({ trailer: `/Info ${picture}` }),
    "comments of a page": (picture) => ({ page: `/Annots [${picture}]` }),
    "the order of comments": (picture) => ({ page: `/Tabs ${picture}` }),
  };
  for (const [kind, place] of Object.entries(WRONG))
    test(`the picture of page 2 in the place of ${kind}`, async () => {
      const draft = new Draft("wrong");
      const picture = `${markedPicture(draft, 2)} 0 R`;
      const { catalog = "", page = "", trailer } = place(picture);
      draft.page({ entries: page });
      draft.page({ content: "q 60 0 0 60 150 100 cm /Own Do Q" });
      const second = draft.pdf.objects[draft.pages[1]!]!;
      second.body = second.body.replace("/Resources <<", `/Resources << /XObject << /Own ${picture} >>`);
      const result = await pdf.extractPages(draft.build(catalog, { trailer }), [1]);
      // Some of these lists have no way to go on without the entry.
      if (!result.ok) return expect(["DAMAGED", "UNSUPPORTED"]).toContain(result.error.code);
      expect(contents(result.data.bytes)).not.toContain(secret);
      // No field asks for this font, so nothing is lost.
      if (kind !== "default fonts") expect(result.data.notices).not.toEqual([]);
    });
  test("numbers, names and texts of a program stay", async () => {
    const bytes = await withEntry(file("marked"), "Vendor", (document) => document.context.obj({ Size: [1, 2], Kind: "Mine" }) as PDFDict);
    const result = data(await pdf.extractPages(bytes, [1]));
    // Lists by name or number are written anew. Every other object keeps the entry.
    const anew = /^(PageLabels|Names(\.\w+)?|StructTreeRoot\.\w+Tree)\.Vendor$/;
    expect(
      result.notices.filter(
        (notice) => notice.code === "document_entry_removed" && /Vendor/.test(notice.entry) && !anew.test(notice.entry),
      ),
    ).toEqual([]);
    expect(contents(result.bytes)).toContain("/Kind /Mine");
  });
});

describe("calls, limits and time", () => {
  test("impossible calls", async () => {
    const plain = file("plain");
    for (const pages of [[], [0], [6], [1.5], [1, 1]]) {
      expect(refused(await pdf.extractPages(plain, pages))).toMatchObject({ code: "INVALID_INPUT", status: 400 });
      expect(refused(await pdf.split(plain, [[1], pages]))).toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(refused(await pdf.split(plain, []))).toMatchObject({ code: "INVALID_INPUT" });
  });
  test("a page can stand in several parts, in any order", async () => {
    const parts = data(await pdf.split(file("plain"), [[2, 1], [1], [5, 1, 3]]));
    const texts = await Promise.all(parts.map(async ({ bytes }) => (await readPdfjs(bytes)).pages.map(({ text }) => text)));
    expect(texts).toEqual([["plain page 2", "plain page 1"], ["plain page 1"], ["plain page 5", "plain page 1", "plain page 3"]]);
  });
  test("a part is the same file that `extractPages` makes", async () => {
    for (const name of ["marked", "form", "tagged", "layers", "shared-list"]) {
      const parts = data(await pdf.split(file(name), [[2], [1], [2]]));
      for (const [index, page] of [2, 1, 2].entries()) expect(parts[index]).toEqual(data(await pdf.extractPages(file(name), [page])));
    }
  });
  test("a field that belongs to pages on both sides and lies on one that is left out", async () => {
    const draft = new Draft("nested field");
    const { pdf: raw } = draft;
    const [top, below] = [raw.reserve(), raw.reserve()];
    const look = draft.look("top on page 1");
    raw.set(
      top,
      `<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /FT /Tx /T (top) /TU (help) /AP << /N ${look} 0 R >> /Kids [${below} 0 R] >>`,
    );
    raw.set(below, `<< /Type /Annot /Subtype /Widget /Rect [0 0 9 9] /T (below) /Parent ${top} 0 R >>`);
    draft.page({ annotations: [`${top} 0 R`] });
    draft.page({ annotations: [`${below} 0 R`] });
    const bytes = draft.build(`/AcroForm << /Fields [${top} 0 R] >>`);
    const second = data(await pdf.extractPages(bytes, [2]));
    expect(second.notices).toEqual([]);
    expect(Object.keys((await readPdfjs(second.bytes)).fields)).toContain("top.below");
    // The field stays for the one below it, without its place and its look.
    expect(contents(second.bytes)).toContain("/TU (help)");
    expect(contents(second.bytes).match(/\/Rect/g)).toHaveLength(1);
    expect(contents(second.bytes)).not.toContain("top on page 1");
    expect(data(await pdf.extractPages(bytes, [1])).notices).toEqual([{ code: "form_fields_removed", count: 1, fields: ["top.below"] }]);
  });
  test("all parts together have a limit", async () => {
    const plain = file("plain");
    const parts = Array.from({ length: 40 }, () => [1, 2, 3, 4, 5]);
    expect(refused(await pdf.split(plain, parts, { maxBytes: plain.length }))).toMatchObject({ code: "TOO_LARGE" });
  });
  test("500 pages, one by one", async () => {
    const { bytes } = large();
    const each = Array.from({ length: 500 }, (_, index) => [index + 1]);
    const parts = data(await pdf.split(bytes, each));
    expect(parts).toHaveLength(500);
    expect((await readPdfjs(parts[499]!.bytes)).pages.map((page) => page.text)).toEqual(["large page 500"]);
    const control = new AbortController();
    const work = pdf.split(bytes, each, { signal: control.signal });
    setTimeout(() => control.abort(), 20);
    expect(refused(await work).code).toBe("ABORTED");
  });
  const splitAll = async (bytes: Uint8Array, count: number) => {
    const start = performance.now();
    const parts = data(
      await pdf.split(
        bytes,
        Array.from({ length: count }, (_, index) => [index + 1]),
      ),
    );
    expect(parts).toHaveLength(count);
    return performance.now() - start;
  };
  for (const kind of MANY_PAGES)
    test(`${kind} on many pages: the time to split them all grows with the file`, async () => {
      const small = await splitAll(manyPages(kind, 125, 60), 125);
      const large = await splitAll(manyPages(kind, 500, 60), 500);
      // Four times as many. When every part reads the whole document again, it is sixteen times as long.
      expect(large).toBeLessThan(small * 8 + 1000);
    }, 120_000);
  for (const kind of LONG_LISTS)
    test(`many ${kind}: the time to extract a page grows with their number`, async () => {
      const work = async (count: number) => {
        const bytes = longList(kind, count);
        const start = performance.now();
        data(await pdf.extractPages(bytes, [1]));
        return performance.now() - start;
      };
      const small = await work(2000);
      expect(await work(8000)).toBeLessThan(small * 8 + 1000);
    });
});
