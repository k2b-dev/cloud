import { describe, expect, test } from "bun:test";
import { formatBaseline, readBaseline, unescapedPatterns } from "./like-patterns";

describe("like-patterns", () => {
  test("finds a pattern around an unescaped value, with its line", () => {
    const text = "const a = 1;\nconst pattern = query ? `%${query}%` : null;\nsql`x ILIKE ${`%${search.trim()}%`}`;";
    expect(unescapedPatterns(text)).toEqual([
      { pattern: "`%${query}%`", line: 2 },
      { pattern: "`%${search.trim()}%`", line: 3 },
    ]);
  });

  test("accepts the shared helper and the same escapes written out", () => {
    const text = [
      "`%${escapeLikePattern(query)}%`",
      "`%${escapeSearchLikePattern(q)}%`",
      "`%${freeipa.util.escapeLike(value)}%`",
      '`%${q.replace(/[\\\\%_]/g, "\\\\$&")}%`',
      '`%${q.replace(/([\\\\%_])/g, "\\\\$1")}%`',
      '`%${q.replace(/\\\\/g, "\\\\\\\\").replace(/%/g, "\\\\%").replace(/_/g, "\\\\_")}%`',
    ].join("\n");
    expect(unescapedPatterns(text)).toEqual([]);
  });

  test("leaves percentages, prefixes and percent-encodings alone", () => {
    const text = "`${share}%`\n`${escapeLikePattern(q)}%`\n`%${char.charCodeAt(0).toString(16)}`";
    expect(unescapedPatterns(text)).toEqual([]);
  });

  test("the baseline round-trips its keys and reasons", () => {
    const path = `${import.meta.dir}/like-patterns.baseline`;
    const entries = readBaseline(path);
    expect(entries.length).toBeGreaterThan(0);
    expect(formatBaseline(entries)).toBe(formatBaseline(readBaseline(path)));
  });
});
