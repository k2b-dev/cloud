import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mixed } from "../../test/pdf/random";
import { compareObjects } from "../../test/pdf/walk";
import { type PdfPart, type PdfResult, pdf } from ".";

setDefaultTimeout(120_000);

/**
 * The error class: each form is right on its own, but not together with another one. Each group has files of its own, always the same
 * ones. To look for new faults, change `FIRST` and run the test. The message names the number of the file.
 */
const FIRST = 0;
const GROUP = 40;
/** These found faults in the product or in the comparison. */
const KNOWN = [1491, 2136, 2983, 3008];

const wrong = async (seed: number): Promise<string[]> => {
  const { bytes, pages } = mixed(seed);
  const compare = async (result: PdfResult<PdfPart>, picks: number[]) => {
    if (!result.ok) return [`${seed}: refused, ${result.error.message}`];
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

describe("files that mix many forms by chance", () => {
  for (let group = 0; group < 4; group++)
    test(`group ${group + 1}`, async () => {
      const problems: string[] = [];
      for (let at = 0; at < GROUP; at++) problems.push(...(await wrong(FIRST + group * GROUP + at)));
      expect(problems).toEqual([]);
    });
  test("files that found a fault before", async () => {
    const problems: string[] = [];
    for (const seed of KNOWN) problems.push(...(await wrong(seed)));
    expect(problems).toEqual([]);
  });
});
