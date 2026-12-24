import { describe, expect, test } from "bun:test";
import { readAtOneVersion } from "./one-version";

// A schema change between the read of a table's fields and the read of its rules: the page reads both again.

describe("readAtOneVersion", () => {
  test("parts of different versions are read again until they agree", async () => {
    const answers: [number, number][] = [
      [7, 8],
      [8, 8],
    ];
    let reads = 0;
    const read = await readAtOneVersion(
      async () => answers[reads++]!,
      ([fields, rules]) => [fields, rules],
    );
    expect([read, reads]).toEqual([[8, 8], 2]);
  });

  test("parts that never agree give no answer; a part without a version does not count", async () => {
    let reads = 0;
    expect(
      await readAtOneVersion(
        async () => [reads++, reads + 5] as const,
        ([a, b]) => [a, b],
      ),
    ).toBeUndefined();
    expect(reads).toBe(3);
    expect(
      await readAtOneVersion(
        async () => [4, undefined] as const,
        ([a, b]) => [a, b],
      ),
    ).toEqual([4, undefined]);
  });
});
