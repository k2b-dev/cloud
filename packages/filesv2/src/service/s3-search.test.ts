import { describe, expect, test } from "bun:test";
import { compareBytes, compareRelevance, NameQuery, osaPrefix, relevance, typoToken } from "./s3-search";

// Cases carried over from Filegate's domain/match_test.go, search_relevance_test.go and search_path_test.go.
const nameQuery = (query: string, fuzzy = true) => new NameQuery(query, { pathSearch: false, fuzzy, base: "" });
const pathQuery = (query: string, fuzzy = true, base = "") => new NameQuery(query, { pathSearch: true, fuzzy, base });

describe("name matching follows Filegate's tiers", () => {
  const cases: [label: string, query: string, name: string, fuzzy: boolean, want: Partial<Record<string, number | boolean>> | null][] = [
    ["equal", "TEST", "test", false, { tier: 1, wordStart: true }],
    ["prefix", "test", "testtest.ods", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["word", "test", "my_test.pdf", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["substring", "bericht", "Quartalsbericht.pdf", false, { tier: 1, exactRank: 3 }],
    ["later word", "test", "mytest_test.pdf", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["order", "2026 bericht", "Quartalsbericht 2026.pdf", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["all required", "2026 missing", "Quartalsbericht 2026.pdf", false, null],
    ["unicode whitespace", "\t2026 bericht\n", "Quartalsbericht_2026.pdf", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["NFC", "Ä", "Äpfel.txt", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["decomposed query", "Ä", "Äpfel.txt", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["full fold", "strasse", "Straße.pdf", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["unicode case", "ДОКУМЕНТ", "Документ.pdf", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["final sigma", "οδος", "ΟΔΟΣ.TXT", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["final sigma in the name", "ΟΔΟΣ", "οδος.txt", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["accent", "muller", "Müller.docx", false, { tier: 1, exactRank: 1, wordStart: true, accentFolded: true }],
    ["accent query", "müller", "Muller.docx", false, { tier: 1, exactRank: 1, wordStart: true, accentFolded: true }],
    ["same accent", "müller", "Müller.docx", false, { tier: 1, exactRank: 1, wordStart: true }],
    [
      "prefix outranks unaccented word",
      "muller",
      "Müller_muller.docx",
      false,
      { tier: 1, exactRank: 1, wordStart: true, accentFolded: true },
    ],
    ["unaccented same rank", "muller", "x_Müller_muller.docx", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["gapless", "quartalsbericht", "Quartals_Bericht.xlsx", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["all gaps", "quartalsbericht", "Quartals - .\t Bericht.xlsx", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["query separator", "quartals-bericht", "Quartals_Bericht.xlsx", false, { tier: 1, exactRank: 1, wordStart: true }],
    ["separator token", "--", "x---", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["gapless word rank", "testtest", "my_test-test.pdf", false, { tier: 1, exactRank: 2, wordStart: true }],
    ["gapless typo", "taxfrom", "tax-form.pdf", true, { tier: 2, distance: 1, wordStart: true }],
    ["gapless typo word rank", "taxfrom", "my_tax-form.pdf", true, { tier: 2, distance: 1, wordStart: true }],
    ["gapless loose word rank", "ab", "q_a---x---b", true, { tier: 3, span: 3, wordStart: true }],
    ["folded gapless word rank", "testtest", "q_tést-test.pdf", false, { tier: 1, exactRank: 2, wordStart: true, accentFolded: true }],
    ["gapless query typo", "tax-frm", "taxform.pdf", true, { tier: 2, distance: 1, wordStart: true }],
    ["gapless loose", "ab", "a---x---b", true, { tier: 3, span: 3, wordStart: true }],
    ["folded gapless typo", "taxfrom", "täx-form.pdf", true, { tier: 2, distance: 1, wordStart: true, accentFolded: true }],
    ["gapless query loose", "ab-cd", "a1b2c3d", true, { tier: 3, span: 7, wordStart: true }],
    ["exact no typo", "tsettest", "testtest.ods", false, null],
    ["transpose first", "tsettest", "testtest.ods", true, { tier: 2, distance: 1, wordStart: true }],
    ["transpose last", "testtets", "testtest.ods", true, { tier: 2, distance: 1, wordStart: true }],
    ["insertion", "testest", "testtest.ods", true, { tier: 2, distance: 1, wordStart: true }],
    ["delete first", "xabcd", "abcd.txt", true, { tier: 2, distance: 1, wordStart: true }],
    ["delete last", "abcdx", "abcd", true, { tier: 2, distance: 1, wordStart: true }],
    ["substitution", "abcd", "abxd.txt", true, { tier: 2, distance: 1, wordStart: true }],
    ["two edits eight runes", "abcdefgh", "bacdefhg", true, { tier: 2, distance: 2, wordStart: true }],
    ["two substitutions eight", "abcdefgh", "abxdefxh", true, { tier: 2, distance: 2, wordStart: true }],
    ["two edits seven runes", "abcdefg", "abxdefx", true, null],
    ["three edits eight runes", "abcdefgh", "abxdyfxh", true, null],
    ["short no substitution", "abc", "abd", true, null],
    ["short no transpose", "abc", "acb", true, null],
    ["short no insertion", "abc", "axbc", true, { tier: 3, span: 4, wordStart: true }],
    ["typo example tete", "tete", "testtest.ods", true, { tier: 2, distance: 1 }],
    ["loose example tst", "tst", "testtest.ods", true, { tier: 3, span: 4, wordStart: true }],
    ["loose one rune exact only", "a", "b", true, null],
    ["loose two runes", "ab", "axxxxb", true, { tier: 3, span: 6, wordStart: true }],
    ["loose span limit", "ab", "axxxxxb", true, null],
    ["loose word preferred", "ab", "xaxb_aqqb", true, { tier: 3, span: 4, wordStart: true }],
    ["loose best word span", "ab", "xaxb_aqqb_axb", true, { tier: 3, span: 3, wordStart: true }],
    ["loose smaller interior span", "ab", "xaxxxbxaxb", true, { tier: 3, span: 3 }],
    ["empty name", "abcd", "", true, null],
    ["32 rune typo", `${"ä".repeat(31)}b`, `${"Ä".repeat(31)}c`, true, { tier: 2, distance: 1, wordStart: true }],
    ["33 rune no typo", `${"a".repeat(32)}b`, `${"a".repeat(32)}c`, true, null],
    ["long no typo", `${"ä".repeat(64)}b`, `${"Ä".repeat(64)}c`, true, null],
    ["repeated prefix no typo", `${"a".repeat(128)}b`, "a".repeat(255), true, null],
    ["long exact", "a".repeat(33), "a".repeat(33), true, { tier: 1, wordStart: true }],
    ["long loose", "a".repeat(33), "ax".repeat(33), true, { tier: 3, span: 65, wordStart: true }],
    ["compact improves typo distance", "abcdefgh", "abcd_efgx", true, { tier: 2, distance: 1, wordStart: true }],
    ["accent improves typo distance", "abcdefgx", "äbcdefgh", true, { tier: 2, distance: 1, wordStart: true, accentFolded: true }],
    ["compact accent improves typo distance", "abcdefgx", "äbcd_efgh", true, { tier: 2, distance: 1, wordStart: true, accentFolded: true }],
  ];
  for (const [label, query, name, fuzzy, want] of cases)
    test(label, () => {
      const q = nameQuery(query, fuzzy);
      const found = q.match(name);
      if (want === null) return expect(found).toBeNull();
      expect(found?.tier).toBe(want.tier as number);
      expect(found?.tokens[0]).toEqual({ tier: 0, exactRank: 0, distance: 0, span: 0, wordStart: false, accentFolded: false, ...want });
      // Every hit highlights something, in ascending, disjoint ranges of original runes.
      const ranges = q.highlights(name);
      expect(ranges.length).toBeGreaterThan(0);
      let previous = -1;
      for (const [start, end] of ranges) {
        expect(start > previous && start < end && end <= Array.from(name).length).toBe(true);
        previous = end;
      }
    });

  test("an empty query matches everything; the worst word decides the tier", () => {
    expect(nameQuery("").match("anything")?.tier).toBe(1);
    const found = nameQuery("2026 tst").match("testtest_2026.ods");
    expect([found?.tier, found?.tokens[0]?.tier, found?.tokens[1]?.tier]).toEqual([3, 1, 3]);
  });

  test("a query has at most eight words and 8 KiB", () => {
    expect(nameQuery("word ".repeat(8)).tokens).toHaveLength(8);
    expect(() => nameQuery("word ".repeat(9))).toThrow(RangeError);
    expect(() => nameQuery("a".repeat(8193))).toThrow(RangeError);
  });

  test("typo distances equal full optimal string alignment over every fragment", () => {
    const osa = (a: string[], b: string[]) => {
      const d = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
      );
      for (let i = 1; i <= a.length; i++)
        for (let j = 1; j <= b.length; j++) {
          d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
          if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
        }
      return d[a.length]![b.length]!;
    };
    const names = [""];
    let level = [""];
    for (let length = 1; length <= 5; length++) {
      level = level.flatMap((prefix) => ["a", "b", "_"].map((suffix) => prefix + suffix));
      names.push(...level);
    }
    for (let length = 2; length <= 5; length++)
      for (let bits = 0; bits < 1 << length; bits++) {
        const token = Array.from({ length }, (_, i) => String.fromCharCode(97 + ((bits >> i) & 1)));
        for (const name of names) {
          const runes = Array.from(name);
          let best = length;
          for (let start = 0; start < runes.length; start++)
            for (let end = start + 1; end <= runes.length; end++) best = Math.min(best, osa(token, runes.slice(start, end)));
          for (const budget of [1, 2]) {
            const score = typoToken(runes, token, budget, 0, null);
            const want = best <= budget && runes.length > 0;
            expect([score.tier !== 0, want ? score.distance : 0]).toEqual([want, want ? best : 0]);
            if (best > 0) expect(typoToken(runes, token, budget, 1, null)).toEqual(score);
          }
        }
      }
    expect(osaPrefix(Array.from("abcd"), 0, Array.from("abcd"), 0, 1)).toBe(0);
  });
});

describe("highlights name original runes, as Filegate reports them", () => {
  const cases: [query: string, name: string, want: [number, number][]][] = [
    ["report", "Annual_Report.pdf", [[7, 13]]],
    [
      "quartalsbericht",
      "Quartals_Bericht.xlsx",
      [
        [0, 8],
        [9, 16],
      ],
    ],
    ["tsettest", "testtest.ods", [[0, 8]]],
    ["tete", "testtest.ods", [[3, 6]]],
    ["abcdx", "abcd", [[0, 4]]],
    [
      "tst",
      "testtest.ods",
      [
        [0, 1],
        [2, 4],
      ],
    ],
    ["muller", "Müller.docx", [[0, 6]]],
    ["müller", "Muller.docx", [[0, 6]]],
    ["strasse", "Straße.pdf", [[0, 6]]],
    ["ss", "Straße.pdf", [[4, 5]]],
    ["ffi", "ﬃ.txt", [[0, 1]]],
    ["report", "📄_Report.pdf", [[2, 8]]],
    ["café", "Café.txt", [[0, 5]]],
    ["cafe", "Café.txt", [[0, 5]]],
    ["e", "é.txt", [[0, 1]]],
    ["οδος", "ΟΔΟΣ.TXT", [[0, 4]]],
    ["σ", "ΟΔΟΣ.TXT", [[3, 4]]],
    ["report port", "report.pdf", [[0, 6]]],
    [
      "2026 bericht",
      "Quartalsbericht 2026.pdf",
      [
        [8, 15],
        [16, 20],
      ],
    ],
    [
      "ab",
      "a---x---b",
      [
        [0, 1],
        [8, 9],
      ],
    ],
  ];
  for (const [query, name, want] of cases) test(`${query} in ${name}`, () => expect(nameQuery(query).highlights(name)).toEqual(want));

  const paths: [query: string, path: string, want: [number, number][]][] = [
    [
      "muller 2026",
      "Müller/2026/scan.pdf",
      [
        [0, 6],
        [7, 11],
      ],
    ],
    [
      "cafe strasse",
      "📄/Café/Straße.pdf",
      [
        [2, 7],
        [8, 14],
      ],
    ],
    [
      "quartalsbericht",
      "Quartals/Bericht.pdf",
      [
        [0, 8],
        [9, 16],
      ],
    ],
    ["tsettest", "x/testtest.pdf", [[2, 10]]],
    [
      "tst",
      "x/testtest.pdf",
      [
        [2, 3],
        [4, 6],
      ],
    ],
    ["report", "report/z/myreport.pdf", [[11, 17]]],
    ["rechnung", "Archiv/Alte Rechnung.pdf", [[12, 20]]],
    ["muller", "muller/Müller.pdf", [[7, 13]]],
    ["tsettest", "testtest/é/testtest.pdf", [[11, 19]]],
    [
      "tst",
      "testtest/é/testtest.pdf",
      [
        [11, 12],
        [13, 15],
      ],
    ],
    ["tsettest", "é/testtest/scan.pdf", [[2, 10]]],
    [
      "tst",
      "é/testtest/scan.pdf",
      [
        [2, 3],
        [4, 6],
      ],
    ],
  ];
  for (const [query, path, want] of paths) test(`path ${query} in ${path}`, () => expect(pathQuery(query).highlights(path)).toEqual(want));
});

describe("path search", () => {
  test("words match across folders below the base, never the base itself", () => {
    const below = (query: string) => {
      const q = pathQuery(query, false, "docs");
      return q.match(q.subject("docs/Rechnungen/2026/scan01.pdf"));
    };
    for (const query of ["rechnung 2026", "scan01 rechnung", "rechnungen2026", "rechnungen/2026"]) expect(below(query)).not.toBeNull();
    for (const query of ["2026rechnungen", "docs scan01"]) expect(below(query)).toBeNull();
    expect(nameQuery("rechnung 2026", false).match("scan01.pdf")).toBeNull();
  });

  test("a match in the name scores before one in a parent folder", () => {
    for (const [query, candidate, rank, accent] of [
      ["report", "report/z/myreport.pdf", 3, false],
      ["muller", "muller/Müller.pdf", 1, true],
    ] as const) {
      const found = pathQuery(query, false).match(candidate);
      expect([found?.parentOnly, found?.tokens[0]?.exactRank, found?.tokens[0]?.accentFolded]).toEqual([0, rank, accent]);
    }
  });
});

describe("relevance orders hits like Filegate", () => {
  const ranked = (query: string, names: string[], pathSearch = false) => {
    const q = new NameQuery(query, { pathSearch, fuzzy: true, base: "" });
    return names
      .toReversed()
      .flatMap((path) => {
        const found = q.match(q.subject(path));
        return found ? [{ path, score: relevance(path, found) }] : [];
      })
      .sort(compareRelevance)
      .map((hit) => hit.path);
  };
  const cases: [label: string, query: string, names: string[]][] = [
    ["exact ranks", "report", ["report", "report.pdf", "annual_report.pdf", "annualreport.pdf"]],
    ["tiers", "report", ["report.pdf", "reprot.pdf", "r1e2p3o4r5t.pdf"]],
    ["typo distance", "abcdefgh", ["abxdefgh.txt", "abxdefxh.txt"]],
    ["loose starts then spans", "ab", ["axb.txt", "aqqb.txt", "xaxb.txt"]],
    ["accent before length", "muller", ["Muller.docx", "Müller.pdf"]],
    ["shorter name", "report", ["report.txt", "report-annual.txt"]],
    ["segments then path bytes", "report", ["report", "a/report", "z/report", "a/b/report"]],
    ["summed exact subranks", "annual report", ["annual-report", "report-annual.txt", "xannualreport.txt"]],
    ["exact plus typo before two typos", "annual report", ["annual-reprot", "annula-reprot"]],
    ["worst tier before summed distances", "annual abcdefgh", ["annula-abxdefxh", "annual-axbxcxdxexfxgxh"]],
    ["only worst tier contributes subranks", "annual report", ["xannualx-reprot", "annula-reportxxx", "annula-reprot"]],
    ["one loose token before two", "ab cd", ["axb-cd", "axb-cxd"]],
  ];
  for (const [label, query, names] of cases) test(label, () => expect(ranked(query, names)).toEqual(names));

  const paths: [query: string, a: string, b: string][] = [
    ["muller", "x/Müller-long.pdf", "x/muller/a"],
    ["rechnung", "Archiv/Alte Rechnung.pdf", "Rechnungen/x.pdf"],
    ["report", "x/report.pdf", "report/z/myreport.pdf"],
    ["report", "report/notes.pdf", "notes/reprot.pdf"],
    ["tsettest", "x/testtest-long.pdf", "x/testtest/a"],
    ["tst", "x/testtest-long.pdf", "x/testtest/a"],
    ["2026 tst", "x/2026-testtest-long.pdf", "2026/x/testtest-a"],
  ];
  for (const [query, a, b] of paths) test(`path ${query}: ${a} first`, () => expect(ranked(query, [a, b], true)).toEqual([a, b]));
});

test("paths compare in UTF-8 byte order like Postgres' C collation", () => {
  const sorted = ["\u{1F4C4}", "ﬃ", "z", "é"].sort(compareBytes);
  expect(sorted).toEqual(["z", "é", "ﬃ", "\u{1F4C4}"]);
  expect(sorted.map((text) => Buffer.from(text))).toEqual([...sorted.map((text) => Buffer.from(text))].sort(Buffer.compare));
});
