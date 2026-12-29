import { describe, expect, setDefaultTimeout, test } from "bun:test";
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
    // What leaving out pages refuses is refused here, for the same reason.
    const { code, document } = result.error;
    expect(document).toBeNumber();
    const alone = await pdf.extractPages(files[document!]!.bytes, [1]);
    expect(alone).toMatchObject({ ok: false, error: { code } });
    return;
  }
  const { bytes, notices } = result.data;
  const found = await readPdfjs(bytes);
  const want = expectedJoined(await Promise.all(files.map(read)), notices, found);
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
