import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mixed } from "../../test/pdf/random";
import { compareJoined, compareObjects } from "../../test/pdf/walk";
import { type PdfPart, type PdfResult, pdf } from ".";

setDefaultTimeout(120_000);

/**
 * The error class: each form is right on its own, but not together with another one. Each group has files of its own, always the same
 * ones. To look for new faults, change `FIRST` and run the test. The message names the number of the file.
 */
const FIRST = 0;
const GROUP = 100;

const wrong = async (seed: number, exchange = false): Promise<string[]> => {
  const { bytes, pages } = mixed(seed, exchange);
  const compare = async (result: PdfResult<PdfPart>, picks: number[]) => {
    // The one reason to refuse such a file: a button without a text, which would get that of another one.
    if (!result.ok)
      return result.error.message.includes("A button has no text of its own") ? [] : [`${seed}: refused, ${result.error.message}`];
    const { bytes: written, notices } = result.data;
    const problems = await compareObjects(
      bytes,
      written,
      picks.map((page) => page - 1),
      notices,
    );
    return problems.map((problem) => `${seed}: ${problem}`);
  };
  return [
    ...(await compare(await pdf.extractPages(bytes, pages), pages)),
    ...(await compare(await pdf.reorderPages(bytes, [3, 1, 2]), [3, 1, 2])),
  ];
};

/** Each file in front of the two last ones without fields. */
const wrongJoined = async (seeds: readonly number[]): Promise<string[]> => {
  const problems: string[] = [];
  let later: { seed: number; bytes: Uint8Array }[] = [];
  for (const seed of seeds) {
    const { bytes } = mixed(seed);
    if (later.length > 0) {
      const files = [bytes, ...later.map((file) => file.bytes)];
      const result = await pdf.append(files);
      const from = [seed, ...later.map((file) => file.seed)].join(" + ");
      if (result.ok)
        problems.push(...(await compareJoined(files, result.data.bytes, result.data.notices)).map((text) => `${from}: ${text}`));
      else if (!result.error.message.includes("A button has no text of its own"))
        problems.push(`${from}: refused, ${result.error.message}`);
    }
    const info = await pdf.inspect(bytes);
    if (info.ok && info.data.protection === "none" && info.data.fields.length === 0) later = [{ seed, bytes }, ...later].slice(0, 2);
  }
  return problems;
};

describe("files that mix many forms by chance", () => {
  for (let group = 0; group < 4; group++)
    test(`group ${group + 1}`, async () => {
      const problems: string[] = [];
      for (let at = 0; at < GROUP; at++) problems.push(...(await wrong(FIRST + group * GROUP + at)));
      expect(problems).toEqual([]);
    });
  test("several of them joined", async () => {
    expect(await wrongJoined(Array.from({ length: 200 }, (_, at) => FIRST + at))).toEqual([]);
  });
  // What a value in the tags looks like does not say what it is. Here, one of them is any other object of the file.
  for (let group = 0; group < 4; group++)
    test(`one value in the tags is another object of the file, group ${group + 1}`, async () => {
      const problems: string[] = [];
      for (let at = 0; at < GROUP; at++) problems.push(...(await wrong(FIRST + group * GROUP + at, true)));
      expect(problems).toEqual([]);
    });
});
