import { describe, expect, test } from "bun:test";
import { type ObjectVerifyEntry, verifyObjects } from "./object-store-verify";

/** A listing in pages of `size`, like S3: UTF-8 byte order, opaque continuation tokens. */
const pagedListing = (objects: { key: string; size: number }[], size = 2) => {
  const sorted = [...objects].sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
  const calls: (string | undefined)[] = [];
  const listPage = async (prefix: string, token: string | undefined) => {
    calls.push(token);
    const matching = sorted.filter((object) => object.key.startsWith(prefix));
    const start = token ? Number(token.slice(5)) : 0;
    const contents = matching.slice(start, start + size);
    const more = start + size < matching.length;
    return { contents, isTruncated: more, nextContinuationToken: more ? `page-${start + size}` : undefined };
  };
  return { listPage, calls };
};

describe("object verification", () => {
  test("finds missing objects and other sizes across listing pages and counts unexpected objects", async () => {
    const { listPage, calls } = pagedListing([
      { key: "a/1", size: 1 },
      { key: "a/2", size: 9 },
      { key: "a/4", size: 4 },
      { key: "a/5", size: 5 },
      { key: "b/1", size: 1 },
    ]);
    const expected: ObjectVerifyEntry[] = [
      { key: "a/1", size: 1 },
      { key: "a/2", size: 2 },
      { key: "a/3", size: 3 },
      { key: "a/5", size: 5 },
      { key: "a/6", size: 6 },
    ];
    expect(await verifyObjects(expected, listPage, { prefix: "a/" })).toEqual({
      checked: 5,
      problems: 3,
      findings: [
        { key: "a/2", problem: "size", expectedSize: 2, actualSize: 9 },
        { key: "a/3", problem: "missing", expectedSize: 3 },
        { key: "a/6", problem: "missing", expectedSize: 6 },
      ],
      unexpected: 1,
    });
    expect(calls).toEqual([undefined, "page-2"]);
  });

  test("compares in UTF-8 byte order, as S3 lists, not in JavaScript string order", async () => {
    // UTF-16 sorts the emoji (surrogate D83D) before U+FF01; UTF-8 sorts it after (F0 > EF).
    const keys = ["Z", "a", "é", "！", "😀"];
    const { listPage } = pagedListing(keys.map((key) => ({ key, size: 1 })));
    const result = await verifyObjects(
      keys.map((key) => ({ key, size: 1 })),
      listPage,
    );
    expect(result).toMatchObject({ checked: 5, problems: 0, unexpected: 0 });
    await expect(
      verifyObjects(
        [...keys].sort().map((key) => ({ key, size: 1 })),
        listPage,
      ),
    ).rejects.toThrow("UTF-8 byte order");
  });

  test("rejects duplicates, keys outside the prefix and invalid sizes", async () => {
    const { listPage } = pagedListing([]);
    await expect(
      verifyObjects(
        [
          { key: "a", size: 1 },
          { key: "a", size: 1 },
        ],
        listPage,
      ),
    ).rejects.toThrow("unique");
    await expect(verifyObjects([{ key: "b/1", size: 1 }], listPage, { prefix: "a/" })).rejects.toThrow("prefix");
    await expect(verifyObjects([{ key: "a", size: -1 }], listPage)).rejects.toThrow("byte counts");
    await expect(verifyObjects([], listPage, { maxFindings: 0 })).rejects.toThrow("maxFindings");
  });

  test("keeps at most maxFindings but counts every problem, and streams the expected entries", async () => {
    const { listPage } = pagedListing([]);
    async function* expected() {
      for (let index = 0; index < 50; index++) yield { key: `k/${String(index).padStart(3, "0")}`, size: 1 };
    }
    const result = await verifyObjects(expected(), listPage, { maxFindings: 3 });
    expect(result.problems).toBe(50);
    expect(result.findings.map((finding) => finding.key)).toEqual(["k/000", "k/001", "k/002"]);
  });

  test("stops between listing pages when the signal aborts", async () => {
    const caller = new AbortController();
    const { listPage, calls } = pagedListing(
      Array.from({ length: 6 }, (_, index) => ({ key: `k${index}`, size: 1 })),
      2,
    );
    const pages = async (prefix: string, token: string | undefined) => {
      const page = await listPage(prefix, token);
      caller.abort(new Error("request closed"));
      return page;
    };
    const expected = Array.from({ length: 6 }, (_, index) => ({ key: `k${index}`, size: 1 }));
    await expect(verifyObjects(expected, pages, { signal: caller.signal })).rejects.toThrow("request closed");
    expect(calls).toHaveLength(1);
  });

  test("stops between expected entries when the signal aborts, also inside one listing page", async () => {
    const caller = new AbortController();
    const stored = Array.from({ length: 6 }, (_, index) => ({ key: `k${index}`, size: 1 }));
    const { listPage, calls } = pagedListing(stored, 10);
    let read = 0;
    async function* expected() {
      for (const entry of stored) {
        if (++read === 3) caller.abort(new Error("request closed"));
        yield entry;
      }
    }
    await expect(verifyObjects(expected(), listPage, { signal: caller.signal })).rejects.toThrow("request closed");
    expect([read, calls.length]).toEqual([3, 1]);
  });
});
