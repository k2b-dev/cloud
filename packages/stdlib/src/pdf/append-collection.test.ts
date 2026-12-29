import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isDeepStrictEqual } from "node:util";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "@cantoo/pdf-lib";
import { readable, type Sample } from "../../test/pdf/collection";
import { expectedJoined } from "../../test/pdf/compare";
import { everything, joinable } from "../../test/pdf/joinable";
import { type ReadPdf, readPdfjs, withoutIds } from "../../test/pdf/readers";
import { compareJoined } from "../../test/pdf/walk";
import { pdf } from ".";

setDefaultTimeout(60_000);

/**
 * Puts every file of the collection together with a file that has something of everything, as the first and as the later one, and
 * with itself. pdf.js reads the result, and a comparison that knows nothing of the code goes through all objects.
 */
const partner: Sample = { name: "partner", bytes: everything("partner") };
const samples = [...readable(), ...joinable()];
/** The library that the comparison of objects reads with cannot read these files right. */
const UNCOMPARED: ReadonlySet<string> = new Set(["packed-without-space"]);
/** Viewers do not agree which layers of these files are off, so nobody can say how they look beside another file. */
const REFUSED: ReadonlySet<string> = new Set(["layers-with-a-gap-and-one-off"]);

/** pdf.js does not read a start that is a name. The result names the page itself, and that is this one. */
const STARTS: Readonly<Record<string, number>> = { "start-name": 2 };

const reads = new Map<string, Promise<ReadPdf>>();
const read = ({ name, bytes }: Sample) => {
  const known = reads.get(name) ?? readPdfjs(bytes);
  reads.set(name, known);
  return known;
};
const check = async (files: readonly Sample[]) => {
  const inputs = files.map(({ bytes }) => bytes.slice());
  const infos = await Promise.all(files.map(({ bytes }) => pdf.inspect(bytes)));
  const withFields = infos.flatMap((info, at) =>
    info.ok && info.data.protection !== "password" && info.data.fields.length > 0 ? [at] : [],
  );
  const result = await pdf.append(inputs);
  for (const [at, input] of inputs.entries()) expect(Buffer.from(input).equals(files[at]!.bytes)).toBe(true);
  const later = withFields.find((at) => at > 0);
  if (later !== undefined) {
    const code = withFields[0] === 0 ? "SEVERAL_FORMS" : "FORM_NOT_FIRST";
    expect(result).toMatchObject({ ok: false, error: { code, status: 422, document: later } });
    return;
  }
  if (!result.ok) {
    const { code, document } = result.error;
    expect(document).toBeNumber();
    if (REFUSED.has(files[document!]!.name)) return void expect(code).toBe("UNSUPPORTED");
    // What leaving out pages refuses is refused here, for the same reason.
    const alone = await pdf.extractPages(files[document!]!.bytes, [1]);
    expect(alone).toMatchObject({ ok: false, error: { code } });
    return;
  }
  const { bytes, notices } = result.data;
  const found = await readPdfjs(bytes);
  const want = expectedJoined(await Promise.all(files.map(read)), notices, found);
  want.start = STARTS[files[0]!.name] ?? want.start;
  const objects = files.some(({ name }) => UNCOMPARED.has(name))
    ? []
    : await compareJoined(
        files.map((file) => file.bytes),
        bytes,
        notices,
      );
  expect({ ...withoutIds(found), objects }).toEqual({ ...want, objects: [] });
  const info = await pdf.inspect(bytes);
  expect(info).toMatchObject({ ok: true, data: { protection: "none" } });
};

describe("the comparison sees when a result is wrong", () => {
  const files = [everything("first"), everything("other one")];
  const name = (text: string) => PDFName.of(text);
  /** Every action of this kind on the pages from `from` on. */
  const actions = (document: PDFDocument, kind: string, from = 0) =>
    document
      .getPages()
      .slice(from)
      .flatMap((page) => page.node.lookupMaybe(name("Annots"), PDFArray)?.asArray() ?? [])
      .flatMap((value) => document.context.lookup(value, PDFDict).lookupMaybe(name("A"), PDFDict) ?? [])
      .filter((action) => action.lookup(name("S")) === name(kind));
  const places = ({ catalog }: PDFDocument) =>
    catalog.lookup(name("Names"), PDFDict).lookup(name("Dests"), PDFDict).lookup(name("Names"), PDFArray);
  const DAMAGES: Record<string, (document: PDFDocument) => void> = {
    "a named place is gone": (document) => {
      const list = places(document);
      list.remove(3);
      list.remove(2);
    },
    "a named place leads elsewhere": (document) => places(document).lookup(3, PDFArray).set(0, document.getPages()[0]!.ref),
    "a jump opens the file of another document": (document) => {
      const [jump] = actions(document, "GoToE", 3);
      jump!.lookup(name("T"), PDFDict).set(name("N"), PDFString.of("data.csv"));
    },
    "a jump looks for its file on another page": (document) => {
      const jump = actions(document, "GoToE", 3)[1]!;
      jump.lookup(name("T"), PDFDict).set(name("P"), PDFNumber.of(1));
    },
    "the start is gone": ({ catalog }) => void catalog.delete(name("OpenAction")),
    "the start is another page": (document) => document.catalog.lookup(name("OpenAction"), PDFArray).set(0, document.getPages()[0]!.ref),
    "a bookmark does not lead back": (document) => {
      const last = document.catalog.lookup(name("Outlines"), PDFDict).lookup(name("Last"), PDFDict);
      last.delete(name("Prev"));
    },
    "a reference leads to nothing": ({ catalog, context }) => catalog.set(name("OpenAction"), context.nextRef()),
    "an attached file is gone": ({ catalog }) => catalog.lookup(name("AF"), PDFArray).remove(1),
  };
  const saved = async (damage?: (document: PDFDocument) => void) => {
    const joined = await pdf.append(files);
    if (!joined.ok) throw new Error(joined.error.message);
    const document = await PDFDocument.load(joined.data.bytes, { updateMetadata: false });
    damage?.(document);
    return compareJoined(files, await document.save({ useObjectStreams: false, updateFieldAppearances: false }), joined.data.notices);
  };
  /** One damage for each thing that pdf.js finds in a file. */
  const page = (document: PDFDocument) => document.getPages()[3]!;
  const lying = (document: PDFDocument, kind: string, from = 0) =>
    document
      .getPages()
      .slice(from)
      .flatMap(({ node }) => node.lookupMaybe(name("Annots"), PDFArray)?.asArray() ?? [])
      .map((value) => document.context.lookup(value, PDFDict))
      .find((item) => item.lookup(name("Subtype")) === name(kind))!;
  const part = ({ catalog }: PDFDocument, ...keys: string[]) =>
    keys.reduce((from, key) => from.lookup(name(key), PDFDict), catalog as PDFDict);
  const content = (text: string) => (document: PDFDocument) =>
    page(document).node.set(name("Contents"), document.context.register(document.context.stream(text)));
  const READ: Record<string, (document: PDFDocument) => void> = {
    text: content("BT /F1 10 Tf 25 100 Td (other) Tj ET"),
    drawn: content("0 0 9 9 re f"),
    width: (document) => page(document).setMediaBox(0, 0, 100, 400),
    height: (document) => page(document).setMediaBox(0, 0, 300, 100),
    rotation: (document) => page(document).node.set(name("Rotate"), PDFNumber.of(90)),
    visible: (document) => part(document, "OCProperties", "D").delete(name("OFF")),
    kind: (document) => lying(document, "Link", 3).set(name("Subtype"), name("Square")),
    rect: (document) => lying(document, "Link", 3).lookup(name("Rect"), PDFArray).set(0, PDFNumber.of(1)),
    target: (document) => lying(document, "Link", 3).lookup(name("Dest"), PDFArray).set(0, document.getPages()[0]!.ref),
    field: (document) => lying(document, "Widget").set(name("T"), PDFString.of("another")),
    value: (document) => lying(document, "Widget").set(name("V"), PDFString.of("another")),
    contents: (document) => lying(document, "FileAttachment", 3).set(name("Contents"), PDFString.of("another")),
    file: (document) => lying(document, "FileAttachment", 3).lookup(name("FS"), PDFDict).set(name("UF"), PDFString.of("another")),
    attachments: (document) => part(document, "Names", "EmbeddedFiles").lookup(name("Names"), PDFArray).remove(0),
    start: (document) => document.catalog.lookup(name("OpenAction"), PDFArray).set(0, page(document).ref),
    bookmarks: (document) => part(document, "Outlines", "Last").set(name("Title"), PDFString.of("another")),
    labels: (document) =>
      part(document, "PageLabels").lookup(name("Nums"), PDFArray).lookup(1, PDFDict).set(name("P"), PDFString.of("another")),
    layers: (document) => part(document, "OCProperties", "D").delete(name("OFF")),
    fields: (document) => lying(document, "Widget").set(name("V"), PDFString.of("another")),
  };
  for (const [title, damage] of Object.entries(READ))
    test(`pdf.js reads another ${title}`, async () => {
      const both = [everything("first", { form: true }), files[1]!];
      const joined = await pdf.append(both);
      if (!joined.ok) throw new Error(joined.error.message);
      const document = await PDFDocument.load(joined.data.bytes, { updateMetadata: false });
      const { notices } = joined.data;
      const sources = await Promise.all(both.map((bytes) => readPdfjs(bytes)));
      /** The things of this kind, wherever they stand. */
      const differs = async () => {
        const bytes = await document.save({ useObjectStreams: false, updateFieldAppearances: false });
        const found = await readPdfjs(bytes);
        const [is, want] = [withoutIds(found), expectedJoined(sources, notices, found)].map((read) =>
          [read, ...read.pages, ...read.pages.flatMap((page) => page.annotations)].map((from) => (from as Record<string, unknown>)[title]),
        );
        return !isDeepStrictEqual(is, want);
      };
      expect(await differs()).toBe(false);
      damage(document);
      expect(await differs()).toBe(true);
    });
  test("a good one", async () => expect(await saved()).toEqual([]));
  for (const [title, damage] of Object.entries(DAMAGES)) test(title, async () => expect(await saved(damage)).not.toEqual([]));
  test("a notice is missing", async () => {
    const list = joinable().filter((sample) => ["layers-with-a-gap", "bookmarks-with-more"].includes(sample.name));
    for (const { bytes } of list) {
      const joined = await pdf.append([partner.bytes, bytes]);
      if (!joined.ok) throw new Error(joined.error.message);
      const [all, own] = [joined.data.notices, joined.data.notices.filter(({ document }) => document !== 1)];
      expect(await compareJoined([partner.bytes, bytes], joined.data.bytes, all)).toEqual([]);
      expect(await compareJoined([partner.bytes, bytes], joined.data.bytes, own)).not.toEqual([]);
    }
  });
});

describe("every file of the collection beside a file with everything in it", () => {
  for (const sample of samples) {
    test(`${sample.name}, first`, () => check([sample, partner]));
    test(`${sample.name}, later`, () => check([partner, sample]));
    test(`${sample.name}, twice`, () => check([sample, sample]));
  }
});
