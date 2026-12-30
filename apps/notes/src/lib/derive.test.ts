import { describe, expect, test } from "bun:test";
import { deriveLines, deriveMeta } from "./derive";

test("removed markup keeps words separated in titles and excerpts", () => {
  const meta = deriveMeta("# first<br>second\n\nleft</p><p>right");
  expect(meta.title).toBe("first second");
  expect(meta.excerpt).toBe("left right");
});

describe("deriveMeta", () => {
  test("title, ordered unicode tags, headings and code exclusions", () => {
    const text =
      "# **Titel**\n#Äpfel #tag #ÄPFEL\nProsa mit `#inline` und #tag.\n## Zweite\n# Weitere\n```md\n#falsch\n## Nein\n```\n    #auchfalsch\n~~~\n#falsch\n~~~";
    const meta = deriveMeta(text);
    expect(meta.title).toBe("Titel");
    expect(meta.tags).toEqual(["äpfel", "tag"]);
    expect(meta.headings).toEqual(["Zweite", "Weitere"]);
    expect(meta.excerpt).toBe("Prosa mit und.");
    expect(meta.length).toBe(text.length);
    expect(deriveLines(text)).not.toContain("falsch");
  });
  test("first nonempty line, tasks, excerpt limit, file reference", () => {
    const meta = deriveMeta(
      "\nEin **Titel**\n" +
        "a".repeat(300) +
        "\n- [ ] **Aufgabe** [Link](https://example.com)\n- [x] Fertig\n- [ ] zwei\n- [ ] drei\n- [ ] vier\n![Bild](file:ABC123)",
    );
    expect(meta.title).toBe("Ein Titel");
    expect(meta.excerpt.length).toBe(240);
    expect(meta.tasks).toEqual([
      { done: false, text: "Aufgabe Link" },
      { done: false, text: "zwei" },
      { done: false, text: "drei" },
    ]);
    expect(meta.image).toBe("ABC123");
    expect(deriveMeta("").title).toBe("");
  });
  test("first numeric table column with German decimal values and chart fence", () => {
    const table = "# Umsatz\n| Monat | Wert |\n| --- | ---: |\n| Jan | 1.234,56 |\n| Feb | -2,5 |\n";
    expect(deriveMeta(table).chart).toEqual({ kind: "bar", values: [1234.56, -2.5] });
    expect(deriveMeta(table + "```chart\ntype: area\n```\n").chart?.kind).toBe("line");
    expect(deriveMeta("# N\n```\n" + table + "```").chart).toBeNull();
    expect(deriveMeta("# N\n| A | B |\n|---|---|\n| x | no |\n\n" + table).chart?.values).toEqual([1234.56, -2.5]);
  });
});

test("chart fences must be actual fences; German grouped integers are numeric", () => {
  const table = "# Table\n| Name | Wert |\n| --- | --- |\n| A | 1.234.567 |\n| B | 1.000 |\n";
  expect(deriveMeta(table).chart?.values).toEqual([1234567, 1000]);
  expect(deriveMeta(table + "````md\n```chart\ntype: line\n```\n````").chart?.kind).toBe("bar");
});

test("Notebooks chart blocks give the preview and stay out of the excerpt", () => {
  const markdown =
    "# Kaffee\n\nVorher.\n\n:::chart\ntype: line\ntitle: Tassen\ncolumns: [Monat, Tassen]\nrows:\n  - [Juli, 48]\n  - [August, 61]\n:::\n\n:::note\nNur ein Hinweis.\n:::\n";
  const meta = deriveMeta(markdown);
  expect(meta.chart).toEqual({ kind: "line", values: [48, 61] });
  expect(meta.excerpt).toBe("Vorher. Nur ein Hinweis.");
});

test("a notice in the form of a quote reads like its title and its text, without its signs", () => {
  const meta = deriveMeta(
    "# Kaffee\n\n> [!recipe] Eiskaffee\n> Kalt #sommer\n>\n> ## Zutaten\n>\n> - [ ] Eis kaufen\n\n> [!tip]\n> Mit Sahne.\n\n> Zitat",
  );
  expect(meta).toMatchObject({ headings: ["Zutaten"], tags: ["sommer"], tasks: [{ done: false, text: "Eis kaufen" }] });
  expect(meta.excerpt).toBe("Eiskaffee Kalt Mit Sahne. Zitat");
  expect(deriveLines("> [!recipe] Eiskaffee\n> Kalt")).toEqual(["Eiskaffee", "Kalt"]);
});

test("long runs of Markdown punctuation derive in linear time", () => {
  // Shared notes come from strangers, so a pattern that backtracks would freeze the overview of whoever opens one.
  const n = 200_000;
  for (const text of ["`".repeat(n), `a${" ".repeat(n)}x`, "[".repeat(n), "](".repeat(n), "<".repeat(n), "![".repeat(n)]) {
    const start = performance.now();
    deriveMeta(text);
    expect(performance.now() - start).toBeLessThan(1_000);
  }
});

test.each([
  ["notices only", "> [!a]\n\n"],
  ["words between notices", "word\n\n> [!a] t\n> b\n\n"],
])("notices derive in time proportional to the length: %s", (_name, part) => {
  const time = (count: number) =>
    Math.min(
      ...Array.from({ length: 5 }, () => {
        const start = performance.now();
        deriveMeta(part.repeat(count));
        return performance.now() - start;
      }),
    );
  time(1_000);
  // Four times the text takes about four times as long, and sixteen times if each notice copies the whole text.
  expect(time(16_000) / time(4_000)).toBeLessThan(9);
});

test.each([
  ["signs of notices", (count: number) => "> [!a]\n".repeat(count)],
  ["words", (count: number) => `> [!a] Title\n${"> word\n".repeat(count)}`],
  ["a notice above it", (count: number) => `> [!a] Title\n\n${"> word\n".repeat(count)}`],
  ["text below it", (count: number) => `${"> [!a]\n".repeat(count)}\n${"word\n".repeat(count)}`],
  ["lines without a sign", (count: number) => "> [!a]\nword\n".repeat(count / 2)],
])("one long quotation derives in time proportional to its length: %s", (_name, text) => {
  const time = (count: number) => {
    const note = text(count);
    return Math.min(
      ...Array.from({ length: 3 }, () => {
        const start = performance.now();
        deriveMeta(note);
        return performance.now() - start;
      }),
    );
  };
  time(1_000);
  // Four times the text takes about four times as long.
  expect(time(60_000) / Math.max(time(15_000), 1)).toBeLessThan(9);
});

test("plain text keeps no tag, also where removing one joins two halves", () => {
  expect(deriveMeta("# Hallo <b>Welt</b>\n").title).toBe("Hallo Welt");
  expect(deriveMeta("# <scr<script>ipt>alert(1)</script>\n").title).not.toContain("<");
  expect(deriveMeta("# Weg -> Ziel\n").title).toBe("Weg -> Ziel");
});
