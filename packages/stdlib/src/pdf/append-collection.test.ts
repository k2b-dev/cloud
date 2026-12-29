import { describe, expect, setDefaultTimeout, test } from "bun:test";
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

describe("every file of the collection beside a file with everything in it", () => {
  for (const sample of samples) {
    test(`${sample.name}, first`, () => check([sample, partner]));
    test(`${sample.name}, later`, () => check([partner, sample]));
    test(`${sample.name}, twice`, () => check([sample, sample]));
  }
});
