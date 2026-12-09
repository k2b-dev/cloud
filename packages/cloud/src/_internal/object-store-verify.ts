/** One object an application's records say must exist, with its size in bytes. */
export type ObjectVerifyEntry = { key: string; size: number };
export type ObjectVerifyFinding =
  | { key: string; problem: "missing"; expectedSize: number }
  | { key: string; problem: "size"; expectedSize: number; actualSize: number };
export type ObjectVerifyOptions = {
  /** Only keys below this prefix are listed and expected. */
  prefix?: string;
  /** Findings kept in the result, 1–10,000 (default 1,000). Counting continues past it. */
  maxFindings?: number;
  signal?: AbortSignal;
};
export type ObjectVerifyResult = {
  /** Expected entries compared. */
  checked: number;
  /** Expected entries that are missing or have another size. */
  problems: number;
  /** The first `maxFindings` problems, in key order. */
  findings: ObjectVerifyFinding[];
  /** Objects in the store that no expected entry names; usually harmless leftovers. */
  unexpected: number;
};

type Page = { contents?: { key: string; size?: number }[]; isTruncated?: boolean; nextContinuationToken?: string };

/** S3 lists keys in UTF-8 byte order; compare the same way (Postgres: `ORDER BY key COLLATE "C"`). */
const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * Compare an application's expected objects with one listing of the store, page by page. Memory stays at one
 * listing page plus the kept findings, whatever the number of objects.
 */
export const verifyObjects = async (
  expected: Iterable<ObjectVerifyEntry> | AsyncIterable<ObjectVerifyEntry>,
  listPage: (prefix: string, continuationToken: string | undefined) => Promise<Page>,
  options: ObjectVerifyOptions = {},
): Promise<ObjectVerifyResult> => {
  const prefix = options.prefix ?? "";
  const maxFindings = options.maxFindings ?? 1000;
  if (!Number.isInteger(maxFindings) || maxFindings < 1 || maxFindings > 10_000) throw new RangeError("maxFindings must be 1–10,000.");
  const result: ObjectVerifyResult = { checked: 0, problems: 0, findings: [], unexpected: 0 };
  const problem = (finding: ObjectVerifyFinding) => {
    result.problems++;
    if (result.findings.length < maxFindings) result.findings.push(finding);
  };

  let page: { key: string; size?: number }[] = [];
  let index = 0;
  let token: string | undefined;
  let exhausted = false;
  /** The next stored object, or undefined after the last page. */
  const peek = async () => {
    while (index >= page.length && !exhausted) {
      options.signal?.throwIfAborted();
      const next = await listPage(prefix, token);
      page = next.contents ?? [];
      index = 0;
      token = next.nextContinuationToken;
      exhausted = !next.isTruncated || !token;
    }
    return page[index];
  };

  let previous: string | undefined;
  for await (const entry of expected) {
    options.signal?.throwIfAborted();
    if (typeof entry.key !== "string" || !entry.key.startsWith(prefix)) throw new TypeError("Expected keys must start with the prefix.");
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new TypeError("Expected sizes must be byte counts.");
    if (previous !== undefined && byteOrder(previous, entry.key) >= 0)
      throw new TypeError("Expected keys must be unique and in UTF-8 byte order.");
    previous = entry.key;
    result.checked++;
    for (;;) {
      const stored = await peek();
      if (!stored || byteOrder(stored.key, entry.key) > 0) {
        problem({ key: entry.key, problem: "missing", expectedSize: entry.size });
        break;
      }
      index++;
      if (stored.key !== entry.key) {
        result.unexpected++;
        continue;
      }
      if (stored.size !== entry.size) problem({ key: entry.key, problem: "size", expectedSize: entry.size, actualSize: stored.size ?? -1 });
      break;
    }
  }
  while (await peek()) {
    index++;
    result.unexpected++;
  }
  return result;
};
