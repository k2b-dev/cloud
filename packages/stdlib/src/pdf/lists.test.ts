import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { Draft } from "../../test/pdf/collection";
import { type PdfFile, type PdfResult, pdf } from ".";
import { NAME_LISTS } from "./source";

/** Everything in the code that can be a key of a PDF. A key that somebody adds later is in this list as well. */
const KEYS = [
  ...new Set(
    readdirSync(import.meta.dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) => [...readFileSync(`${import.meta.dir}/${file}`, "utf8").matchAll(/"([A-Z][A-Za-z0-9]*)"/g)].map(([, key]) => key!)),
  ),
].sort();

/**
 * A file that uses `key` as a freely chosen name in every list that allows such names: once written inside the object that
 * has the list, and once, with `apart`, as an object of its own. Many of the named objects have an attached file.
 */
const withName = (key: string, apart: boolean): Uint8Array => {
  const draft = new Draft("lists");
  const { pdf } = draft;
  const dict = (entries: string) => (apart ? `${pdf.add(`<< ${entries} >>`)} 0 R` : `<< ${entries} >>`);
  /** `own`: keys that have a fixed meaning in this list, so nobody can choose them. */
  const list = (value: string, own: readonly string[] = [], entries = "") =>
    dict(`/${own.includes(key) ? "Z".repeat(key.length) : key} ${value} /Beside ${value} ${entries}`);
  const files = (text: string) => `/AF [${draft.file(`${text}.txt`, text)} 0 R]`;
  const stream = (entries: string, content = "") => `${pdf.stream(entries, content)} 0 R`;
  const add = (entries: string) => `${pdf.add(`<< ${entries} >>`)} 0 R`;

  /** Data in which a program chooses all keys, also on the levels below. One of them leads to an attached file. */
  const data = (text: string, own = "", fixed: readonly string[] = []) =>
    list(
      "(mark)",
      ["Below", "Items", ...fixed],
      `${own} /Below << /${key} << /S /Mark >> /Beside << /S /Mark >> >> /Items [<< /${key} ${draft.file(`data ${text}.txt`, text)} 0 R /Beside (mark) >>]`,
    );

  const picture = (text: string) =>
    stream(
      `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /StructParent 1 /PTEX.InfoDict ${list("(mark)")} ${files(text)}`,
      "x",
    );
  const drawing = (text: string) =>
    stream(`/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Resources ${dict(`/XObject ${list(picture(text))}`)}`, `/${key} Do /Beside Do`);
  const tint = stream("/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1 0 1]", "{ 0 0 0 }");
  const glyph = stream("", `9 0 0 0 9 9 d1 /${key} Do`);
  const font = add(
    `/Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /CharProcs ${list(glyph)} /Encoding << /Differences [97 /${key}] >> /FirstChar 97 /LastChar 97 /Widths [9] /Resources ${dict(`/XObject ${list(picture("glyph"))}`)} /ToUnicode ${stream("", "map")}`,
  );
  const styled = add(
    `/Type /Font /Subtype /Type0 /BaseFont /Wide /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Wide /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /Wide /Flags 4 /FD ${list("<< /StemV 80 >>")} >> >>]`,
  );
  const halftone = add("/Type /Halftone /HalftoneType 1 /Frequency 60 /Angle 45 /SpotFunction /Round");
  const halftones = list(
    halftone,
    ["Type", "HalftoneType", "HalftoneName", "Default"],
    `/Type /Halftone /HalftoneType 5 /Default ${halftone}`,
  );
  const color = `${pdf.add(
    `[/DeviceN [/${key} /Beside] /DeviceCMYK ${tint} << /Subtype /DeviceN /Colorants ${list(`[/Separation /${key} /DeviceCMYK ${tint}]`)} /MixingHints << /Solidities ${list("0.5")} /DotGain ${list(tint)} >> >>]`,
  )} 0 R`;
  const resources = (text: string) =>
    dict(
      [
        `/Font ${list(font, [], `/wide ${styled}`)}`,
        `/XObject ${list(drawing(text))}`,
        `/Pattern ${list(stream(`/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9 9] /XStep 9 /YStep 9 /Resources << >> ${files(`pattern ${text}`)}`))}`,
        `/ExtGState ${list(add(`/Type /ExtGState /CA 0.5 /HT ${halftones}`))}`,
        `/Shading ${list(add(`/ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 9 9] /Function ${tint}`))}`,
        `/Properties ${list(data(text, `/Note (${text}) ${files(`note ${text}`)}`, ["Note", "AF"]))}`,
        `/ColorSpace ${list(color)}`,
      ].join(" "),
    );
  const stored = (text: string) => list(`<< /LastModified (D:20261226) /Private ${data(text)} >>`);

  const [one, two, note, pin] = [pdf.reserve(), pdf.reserve(), pdf.reserve(), pdf.reserve()];
  const states = ["N", "R", "D"].map((kind) => `/${kind} ${list(drawing(`state ${kind}`))}`).join(" ");
  pdf.set(note, `<< /Type /Annot /Subtype /Stamp /Rect [0 0 9 9] /P ${one} 0 R /AS /${key} /AP ${dict(states)} >>`);
  const item = list("(mark)", ["Type"], "/Type /CollectionItem");
  pdf.set(
    pin,
    `<< /Type /Annot /Subtype /FileAttachment /Rect [0 0 9 9] /FS ${draft.file("pin.txt", "pin", { entries: `/CI ${item}` })} 0 R >>`,
  );
  const content = stream("", `/${key} Do /${key} sh BT /${key} 9 Tf (a) Tj ET`);
  pdf.set(
    one,
    `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox [0 0 99 99] /Contents ${content} /Resources ${resources("own")} /PieceInfo ${stored("page")} /Annots [${note} 0 R ${pin} 0 R] >>`,
  );
  // This page takes its lists from the level above.
  pdf.set(two, `<< /Type /Page /Parent ${draft.tree} 0 R /MediaBox [0 0 99 99] /Contents ${content} >>`);
  draft.pages.push(one, two);

  const part = pdf.reserve();
  const parts = pdf.add(`<< /Type /DPartRoot /DPartRootNode ${part} 0 R >>`);
  pdf.set(
    part,
    `<< /Type /DPart /Parent ${parts} 0 R /Start ${one} 0 R /End ${two} 0 R /DPM ${data("mailing", `/Deep ${add(`/${key} (mark) /Beside (mark)`)}`, ["Deep"])} >>`,
  );
  const tags = pdf.reserve();
  pdf.set(
    tags,
    `<< /Type /StructTreeRoot /RoleMap ${list("/P")} /ClassMap ${list("<< /O /Layout /SpaceAfter 9 >>")} /K << /Type /StructElem /S /Sect /P ${tags} 0 R /A ${data("tag", "/O /Mark", ["O"])} >> /Namespaces [<< /Type /Namespace /NS (mark) /RoleMapNS ${list("/P")} >>] >>`,
  );
  const article = pdf.reserve();
  const bead = pdf.reserve();
  pdf.set(article, `<< /Type /Thread /F ${bead} 0 R /I ${list("(mark)")} >>`);
  pdf.set(bead, `<< /Type /Bead /T ${article} 0 R /N ${bead} 0 R /V ${bead} 0 R /P ${one} 0 R /R [0 0 9 9] >>`);
  const intent = `<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier (mark) /SpectralData ${list(stream("", "colors"))} >>`;
  const catalog = [
    `/Dests ${list(`[${two} 0 R /Fit]`)}`,
    `/AcroForm << /Fields [] /DR ${resources("form")} >>`,
    `/StructTreeRoot ${tags} 0 R`,
    `/DPartRoot ${parts} 0 R`,
    `/PieceInfo ${stored("document")}`,
    `/Extensions ${list("<< /BaseVersion /1.7 /ExtensionLevel 1 >>")}`,
    `/Collection << /Type /Collection /Schema ${list("<< /Subtype /S /N (mark) >>", ["Type"], "/Type /CollectionSchema")} /Navigator << /InitialFields ${list("<< /Subtype /S /N (mark) >>", ["Type"], "/Type /CollectionSchema")} >> >>`,
    `/OutputIntents [${intent}]`,
    `/Threads [${article} 0 R]`,
  ];
  const info = pdf.add(`<< /${key} (mark) /Beside (mark) >>`);
  return draft.build(catalog.join(" "), { trailer: `/Info ${info} 0 R` }, `/Resources ${resources("level")}`);
};
const plain = (() => {
  const draft = new Draft("plain");
  draft.page();
  return draft.build();
})();

/** What every function says about the file and makes of it, in each place that it can have. */
const results = async (file: Uint8Array, order = [2, 1]) => {
  const text = (result: PdfResult<PdfFile>) => {
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    // The number of the file is made from its bytes.
    const written = Buffer.from(result.data.bytes)
      .toString("latin1")
      .replace(/\/ID ?\[ ?<[^\]]*\]/g, "");
    return { notices: result.data.notices, written };
  };
  const info = await pdf.inspect(file);
  if (!info.ok) throw new Error(info.error.message);
  return {
    info: info.data,
    first: text(await pdf.append([file, plain])),
    second: text(await pdf.append([plain, file])),
    twice: text(await pdf.append([file, file])),
    moved: text(await pdf.reorderPages(file, order)),
    turned: text(await pdf.rotatePages(file, { degrees: 90 })),
  };
};
/** The results for a name of the same length that means nothing anywhere. */
const neutral = new Map<string, ReturnType<typeof results>>();
const usual = (length: number, apart: boolean) => {
  const id = `${length} ${apart}`;
  const known = neutral.get(id) ?? results(withName("q".repeat(length), apart));
  neutral.set(id, known);
  return known;
};

describe("a name that somebody chose never means what the same key means elsewhere", () => {
  test("the keys come from the code, and the file has every list", () => {
    for (const key of ["SE", "StructParent", "P", "B", "EF", "JS", "S", "D", "Dest", "Type", "Kids", "AA", "Next"])
      expect(KEYS).toContain(key);
    const text = Buffer.from(withName("Mine", false)).toString("latin1");
    const lists = [...NAME_LISTS].flatMap(([key, inside]) => (inside.length > 0 ? inside : [key]));
    for (const key of [...lists, "Dests", "HT"]) expect(text).toMatch(new RegExp(`/${key} <<[^<]*?/Mine `));
  });
  for (const apart of [false, true]) {
    const where = apart ? "lists that are objects of their own" : "lists inside other objects";
    test(`nothing is lost with a usual name in ${where}`, async () => {
      const { info, first, second, moved, turned } = await usual(4, apart);
      if (info.protection !== "none") throw new Error("the file is not protected");
      // What a page uses, the lists of the level above the second page, and the file of a comment. The form shows nothing.
      const own = (page: number, ...names: string[]) => names.map((name) => ({ name: `${name}.txt`, page }));
      const names = (list: readonly { name: string; page?: number }[]) => list.map(({ name, page }) => `${page} ${name}`).sort();
      const pages = [
        ...own(1, "own", "pattern own", "note own", "data own", "data page", "glyph", "state N", "state R", "state D", "pin"),
        ...own(2, "level", "pattern level", "note level", "data level", "glyph"),
      ];
      expect(names(info.attachments.filter(({ page }) => page !== undefined))).toEqual(names(pages));
      for (const { notices } of [first, second, moved, turned]) expect(notices.map(({ code }) => code)).not.toContain("links_removed");
      const lost = ({ notices }: typeof first) => notices.filter(({ code }) => code === "attachments_removed");
      expect([first, turned].flatMap(lost)).toEqual([]);
      // The data of a mailing goes when pages move, with the file in it.
      expect(lost(moved)).toEqual([{ code: "attachments_removed", document: 0, files: ["data mailing.txt"] }]);
      expect(turned.notices).toEqual([]);
      for (const { written } of [first, second, moved, turned]) expect(written.match(/\/qqqq /g)!.length).toBeGreaterThan(20);
    });
    for (const key of KEYS)
      test(`${key} in ${where}`, async () => {
        const [found, expected] = [await results(withName(key, apart)), await usual(key.length, apart)];
        const named = (text: string) => text.replace(/\/q+(?!\w)/g, `/${key}`).replaceAll(`/${"Z".repeat(key.length)} `, `/${key} `);
        const compare = ({ info, ...files }: typeof found) => ({
          info,
          ...Object.fromEntries(Object.entries(files).map(([name, file]) => [name, { ...file, written: named(file.written) }])),
        });
        expect(compare(found)).toEqual(compare(expected));
      });
  }
});

test("a file that private data describes stays a file", async () => {
  for (const kind of ["/Type /Filespec", ""])
    for (const place of ["/PieceInfo << /Mark << /Private FILE >> >>", "/PieceInfo << /Mark << /Private << /Mine [FILE] >> >> >>"]) {
      const draft = new Draft("private");
      const stream = draft.pdf.stream("/Type /EmbeddedFile", "private");
      draft.page({ entries: place.replace("FILE", `<< ${kind} /F (private.txt) /EF << /F ${stream} 0 R >> >>`) });
      const file = draft.build();
      const { info, second, turned } = await results(file, [1]);
      expect(info).toMatchObject({ attachments: [{ name: "private.txt", page: 1 }] });
      for (const { notices } of [second, turned]) expect(notices).toEqual([]);
    }
});

test("a link that private data names still leads to its own page", async () => {
  for (const data of ["[LINK]", "<< /Mine LINK >>", "<< /Mine [LINK] >>"]) {
    const draft = new Draft("link");
    const link = `${draft.pdf.add("<< /Subtype /Link /Rect [0 0 9 9] /Dest (place) >>")} 0 R`;
    const page = draft.page({ annotations: [link], entries: `/PieceInfo << /Mark << /Private ${data.replace("LINK", link)} >> >>` });
    const { second } = await results(draft.build(`/Names << /Dests << /Names [(place) [${page} 0 R /Fit]] >> >>`), [1]);
    // The name could mean a place of the first file, so the link gets the place itself.
    expect(second.written).toMatch(/\/Dest \[ ?\d+ 0 R \/Fit/);
  }
});

test("a page that stands in a list of fonts is still damage, whatever names the list has", async () => {
  for (const key of ["Bad", "Type", "SE"]) {
    const draft = new Draft("damaged");
    const other = draft.pdf.reserve();
    const page = draft.page();
    draft.page({}, other);
    const object = draft.pdf.objects[page]!;
    object.body = object.body.replace("/Font <<", `/Font << /${key} ${other} 0 R /${key === "Type" ? "SE" : "Type"} ${draft.font} 0 R`);
    const result = await pdf.rotatePages(draft.build(), { degrees: 90 });
    expect(result).toMatchObject({ ok: false, error: { code: "DAMAGED" } });
  }
});
