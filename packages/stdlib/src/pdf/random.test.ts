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
const GROUP = 100;

const wrong = async (seed: number, exchange = false): Promise<string[]> => {
  const { bytes, pages, odd } = mixed(seed, exchange);
  const compare = async (result: PdfResult<PdfPart>, picks: number[]) => {
    if (!result.ok) return exchange ? [] : [`${seed}: refused, ${result.error.message}`];
    const { bytes: written, notices } = result.data;
    if (!odd && !exchange && notices.some((notice) => notice.code === "document_entry_removed" && notice.entry === "StructTreeRoot"))
      return [`${seed}: lost ordinary tags`];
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
  // What a value in the tags looks like does not say what it is. Here, one of them is any other object of the file.
  for (let group = 0; group < 4; group++)
    test(`one value in the tags is another object of the file, group ${group + 1}`, async () => {
      const problems: string[] = [];
      for (let at = 0; at < GROUP; at++) problems.push(...(await wrong(FIRST + group * GROUP + at, true)));
      expect(problems).toEqual([]);
    });
});
