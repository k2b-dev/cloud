/**
 * One rule for formulas in tables, on every page that draws one: `&` and JOIN write what the cell shows, and a
 * condition or a search reads a number as the plain comparison of the same two cells does.
 *
 * The tables are random, German and English, with cells that take their value from other cells over several steps.
 * What a cell shows is read from the finished page, and the number behind each amount is known from the start, so
 * neither comes from the formulas under test.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { markdown as chat } from "@k2b/cloud/shared";
import { applyLigatures } from "@k2b/editor/markdown";
import { renderPrettyTableHtml } from "@k2b/editor/markdown/pretty-table";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { renderNotebookBook } from "./book-renderer";

useUnitClients();

type Language = "de" | "en";
/** `amount`: the number a person reads in the cell. A cell without one is a text or a date. */
type Cell = { source: string; amount?: number };

/** Mulberry32: the same tables in every run. */
const randomFrom = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return { below, pick: <Item>(items: readonly Item[]): Item => items[below(items.length)]! };
};
type Random = ReturnType<typeof randomFrom>;

const ROWS = 8;
const FIRST = 2;
const LAST = FIRST + ROWS - 1;
const LETTERS = "ABCDEF";
const SIGNS = ["=", "<>", ">", ">=", "<", "<="] as const;
/** The signs that somebody can type for one of them. */
const SPELLINGS: Record<(typeof SIGNS)[number], readonly string[]> = {
  "=": ["=", "=="],
  "<>": ["<>", "!=", "≠"],
  ">": [">"],
  ">=": [">=", "≥"],
  "<": ["<"],
  "<=": ["<=", "≤"],
};
const letterOf = (column: number) =>
  column < 26
    ? String.fromCharCode(65 + column)
    : `${String.fromCharCode(64 + Math.floor(column / 26))}${String.fromCharCode(65 + (column % 26))}`;

const written = (amount: number, decimals: number, language: Language) =>
  new Intl.NumberFormat(language, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(amount);

const typedAmount = (random: Random, language: Language): Cell => {
  const decimals = random.pick([0, 0, 1, 2, 3]);
  const size = random.pick([10, 100, 10_000]);
  const amount = Math.round((random.below(size) + random.pick([0, 0.5, 0.375, 0.25])) * 10 ** decimals) / 10 ** decimals;
  const number = written(amount, decimals, language);
  return {
    source: random.pick([
      number,
      number,
      `${number} €`,
      `${number} kg`,
      `${number} %`,
      `-${number}`,
      language === "en" ? `€${number}` : `${number} EUR`,
    ]),
    amount,
  };
};
const signed = (cell: Cell): Cell => (cell.source.startsWith("-") ? { ...cell, amount: -cell.amount! } : cell);

const NAMES = [
  "Oak",
  "**Oak**",
  "~~Oak~~ Ash",
  "`Elm`",
  "Fir -> Pine",
  "[Ash](https://example.org/ash)",
  "[Birch](/app/files)",
  "[x] Larch",
  "Tom & Ada",
  "a < b",
  "&copy; Yew",
  "Caf&eacute; &Omega;",
  "&check; done &approx; 5",
  "2026-10-12T09:30:00Z",
  "2026-10-12",
  "from 1.000",
];

const shownDigits = (amount: number) => Number(amount.toFixed(6));

/** A formula that hands on an amount, or makes a new one of it. */
const amountStep = (random: Random, from: string, row: number, amount: number): Cell => {
  const cell = `${from}${row}`;
  const text = shownDigits(amount);
  return random.pick<Cell>([
    { source: `=${cell}`, amount },
    { source: `=IF(1, ${cell}, "")`, amount },
    { source: `=IFS(0, 1, ${cell})`, amount },
    { source: `=IFERROR(${cell}, 0)`, amount },
    { source: `=LOOKUP(A${row}, A${FIRST}:A${LAST}, ${from}${FIRST}:${from}${LAST})`, amount },
    { source: `=TRIM(${cell})`, amount },
    { source: `=${cell} * 1.5`, amount: amount * 1.5 },
    { source: `=${cell} * 4.95`, amount: amount * 4.95 },
    { source: `=${cell} / 3`, amount: amount / 3 },
    { source: `=${cell} + 0.125`, amount: amount + 0.125 },
    { source: `=CONCAT(${cell} * 4.95, " kg")`, amount: amount * 4.95 },
    // An eighth often has exactly three decimals, which can also be read as thousands.
    { source: `=CONCAT(${cell} / 8, " kg")`, amount: amount / 8 },
    { source: `=TRIM(${cell} / 8)`, amount: amount / 8 },
    { source: `=REPLACE(CONCAT(${cell} / 8, " kg"), "kg", "m")`, amount: amount / 8 },
    { source: `=TRIM(${cell} * 2.5)`, amount: amount * 2.5 },
    { source: `=REPLACE(CONCAT(${cell} * 2.5, " kg"), " kg", " m")`, amount: amount * 2.5 },
    { source: `=${cell} & " kg"`, amount: text },
    { source: `="" & ${cell}`, amount: text },
    { source: `=JOIN(${cell}:${cell})`, amount: text },
    { source: `=UPPER(${cell} & " m")`, amount: text },
    { source: `=LEFT(${cell} & " kg", 60)`, amount: text },
    { source: `=REPLACE(${cell} & " box", "box", "bag")`, amount: text },
    { source: `=RIGHT("ab" & ${cell}, LEN("ab" & ${cell}) - 2)`, amount: text },
    { source: `=CONCAT(${cell} & " kg", " net")`, amount: text },
  ]);
};

const textStep = (random: Random, from: string, row: number): Cell => {
  const cell = `${from}${row}`;
  return {
    source: random.pick([
      `=${cell}`,
      `=IF(1, ${cell}, "")`,
      `=LOOKUP(A${row}, A${FIRST}:A${LAST}, ${from}${FIRST}:${from}${LAST})`,
      `=TRIM(${cell})`,
      `=UPPER(${cell})`,
      `=CONCAT(${cell}, "!")`,
      `=${cell} & "!"`,
      `=JOIN(${from}${FIRST}:${cell}, " / ")`,
      "=PROGRESS(1.5, 4)",
      "=PROGRESS(0.25)",
    ]),
  };
};

/** Names in A, amounts in B and C, and three columns of formulas that take their values from the columns before. */
const randomTable = (random: Random, language: Language): Cell[][] => {
  const columns: Cell[][] = [[], [], []];
  for (let index = 0; index < ROWS; index++) {
    const name = random.pick(NAMES);
    // Dates stay dates; every other name is there once, so that LOOKUP finds its own row.
    columns[0]!.push({ source: /^2026/.test(name) ? `2026-1${index % 3}-1${index}${name.slice(10)}` : `${name} ${"abcdefgh"[index]}` });
    // The first number of each column shows how the column writes decimals.
    for (const column of [1, 2])
      columns[column]!.push(index ? signed(typedAmount(random, language)) : { source: written(1234.5, 2, language), amount: 1234.5 });
  }
  for (let column = 3; column < LETTERS.length; column++)
    columns.push(
      Array.from({ length: ROWS }, () => {
        const from = random.below(column);
        const row = random.below(ROWS);
        const { amount } = columns[from]![row]!;
        const letter = LETTERS[from]!;
        return amount === undefined ? textStep(random, letter, row + FIRST) : amountStep(random, letter, row + FIRST, amount);
      }),
    );
  return columns;
};

type Page = { name: string; draw: (headers: string[], rows: string[][], locale: Language) => string };
const source = (headers: string[], rows: string[][]) =>
  [headers, headers.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");
const PAGES: Page[] = [
  { name: "editor", draw: (headers, rows, locale) => applyLigatures(renderPrettyTableHtml({ headers, rows }, { locale })) },
  {
    name: "Book",
    draw: (headers, rows, locale) => renderNotebookBook({ markdown: source(headers, rows), notebookId: "ABC123", locale }).html,
  },
  { name: "chat", draw: (headers, rows) => chat.renderSync(source(headers, rows)) },
];

type Shown = { text: string; failed: boolean };
/** What a person reads in each cell of the finished page. */
const readPage = (html: string): { titles: string[]; rows: Shown[][] } => {
  document.body.innerHTML = html;
  const textOf = (cell: Element) => {
    for (const hidden of cell.querySelectorAll('[aria-hidden="true"], button')) hidden.remove();
    for (const line of cell.querySelectorAll("br")) line.replaceWith(" ");
    // A picture counts as its text, which its caption already shows.
    for (const picture of cell.querySelectorAll("img"))
      picture.replaceWith(picture.nextElementSibling?.matches("figcaption") ? "" : (picture.getAttribute("alt") ?? ""));
    return (cell.textContent ?? "").trim();
  };
  return {
    titles: [...document.querySelectorAll("thead th")].map(textOf),
    rows: [...document.querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => ({ failed: cell.querySelector(".md-formula-error") !== null, text: textOf(cell) })),
    ),
  };
};

const compare = (sign: (typeof SIGNS)[number], a: number, b: number) =>
  sign === "=" ? a === b : sign === "<>" ? a !== b : sign === ">" ? a > b : sign === ">=" ? a >= b : sign === "<" ? a < b : a <= b;

const checkTable = (random: Random, language: Language, page: Page, locale: Language) => {
  const columns = randomTable(random, language);
  const headers = ["Name", written(1000, 0, language), "**Second**", "Step", "Next", "Last", "Weight"];
  const rows = Array.from({ length: ROWS }, (_, row) => [...columns.map((cells) => cells[row]!.source), String(2 ** row)]);
  const probe = (title: string, formulas: (index: number) => string) => {
    headers.push(title);
    rows.forEach((row, index) => row.push(formulas(index)));
    return headers.length - 1;
  };

  // Each cell of the table once as a text, and each amount once as a number and once read again from its text.
  const texts = [...LETTERS].map((letter) => probe(`Text ${letter}`, (index) => `=${letter}${index + FIRST} & ""`));
  const joined = probe("Joined", (index) => (LETTERS[index] ? `=JOIN(${LETTERS[index]}${FIRST}:${LETTERS[index]}${LAST})` : ""));
  const titles = probe("Titles", (index) => (LETTERS[index] ? `=${LETTERS[index]}1 & ""` : ""));
  const close = (column: number, index: number, read: (cell: string) => string) => {
    const { amount } = columns[column]![index]!;
    return amount === undefined ? "1" : `=IF(ABS(${read(`${LETTERS[column]}${index + FIRST}`)} - (${amount.toFixed(9)})) < 0.00001, 1, 0)`;
  };
  const amounts = columns.flatMap((_, column) => [
    probe(`Amount ${column}`, (index) => close(column, index, (cell) => cell)),
    probe(`Amount in the text ${column}`, (index) => close(column, index, (cell) => `(${cell} & "")`)),
    probe(`Amount in a longer text ${column}`, (index) => close(column, index, (cell) => `(${cell} & " / each")`)),
  ]);

  // The same two cells once in a plain comparison and once in every function that has a condition.
  const conditions = Array.from({ length: 8 }, () => {
    // Mostly a typed column of amounts against a cell that a formula wrote.
    const searched = random.pick([1, 2, random.below(LETTERS.length)]);
    const limitColumn = random.pick([3, 4, 5, random.below(LETTERS.length)]);
    const limitRow = random.below(ROWS);
    const limit = columns[limitColumn]![limitRow]!;
    const sign = random.pick(limit.amount === undefined ? (["=", "<>"] as const) : SIGNS);
    const y = `${LETTERS[limitColumn]}${limitRow + FIRST}`;
    const range = `${LETTERS[searched]}${FIRST}:${LETTERS[searched]}${LAST}`;
    const weights = `G${FIRST}:G${LAST}`;
    const plain = probe("Plain", (index) => `=${LETTERS[searched]}${index + FIRST} ${sign} ${y}`);
    const letters = letterOf(headers.length);
    const formulas = [
      `=SUMIFS(${weights}, ${range}, "${sign}" & ${y})`,
      `=SUMIFS(${weights}, ${range}, CONCAT("${sign}", ${y}))`,
      `=SUMIFS(${weights}, ${range}, "${sign}" & "" & ${y} & "")`,
      `="${sign}" & ${y}`,
      `=SUMIFS(${weights}, ${range}, ${letters}${FIRST + 3})`,
      `=COUNTIFS(${range}, "${sign}" & ${y})`,
      `=LOOKUP(${y}, ${range}, ${weights})`,
      `=SUMIFS(${weights}, ${range}, ${y})`,
    ];
    const found = probe("Found", (index) => formulas[index]!);
    // The same condition once more, with the sign in a cell. A cell that starts with `=` is a formula.
    const spelling = random.pick(SPELLINGS[sign]);
    const s = `${letterOf(headers.length)}${FIRST}`;
    probe("Sign", (index) => (index ? "" : spelling.startsWith("=") ? `="${spelling}"` : spelling));
    const own = letterOf(headers.length);
    const bySign = [
      `=SUMIFS(${weights}, ${range}, ${s} & ${y})`,
      `=SUMIFS(${weights}, ${range}, "" & ${s} & ${y})`,
      `=SUMIFS(${weights}, ${range}, CONCAT(${s}, ${y}))`,
      `=${s} & ${y}`,
      `=SUMIFS(${weights}, ${range}, ${own}${FIRST + 3})`,
      `=SUMIFS(${weights}, ${range}, IF(1, ${s}, "") & " " & ${y})`,
      `=SUMIFS(${weights}, ${range}, JOIN(${s}:${s}) & ${y} & "")`,
      `=SUMIFS(${weights}, ${range}, "${spelling}" & ${y})`,
    ];
    return { searched, limit, sign, y, formulas, plain, found, bySign, foundBySign: probe("Found by a sign", (index) => bySign[index]!) };
  });

  const read = readPage(page.draw(headers, rows, locale));
  const faults: unknown[] = [];
  const fault = (what: string, formula: string, shown: unknown, wanted: unknown) => faults.push({ what, formula, shown, wanted });
  const cell = (column: number, index: number) => read.rows[index]![column]!;

  columns.forEach((cells, column) => {
    cells.forEach(({ source }, index) => {
      if (cell(column, index).failed) fault("a cell fails", source, cell(column, index).text, "a value");
      if (cell(texts[column]!, index).text !== cell(column, index).text)
        fault("& writes another text", source, cell(texts[column]!, index).text, cell(column, index).text);
    });
    const all = cells.map((_, index) => cell(column, index).text).filter((text) => text !== "");
    if (cell(joined, column).text !== all.join(", "))
      fault("JOIN writes another text", LETTERS[column]!, cell(joined, column).text, all.join(", "));
    if (cell(titles, column).text !== read.titles[column])
      fault("& writes another title", headers[column]!, cell(titles, column).text, read.titles[column]);
  });
  for (const column of amounts)
    read.rows.forEach((_, index) => {
      if (cell(column, index).text !== "1") fault("another number", rows[index]![column]!, cell(column, index).text, "1");
    });

  for (const { searched, limit, sign, y, formulas, plain, found, bySign, foundBySign } of conditions) {
    const met = read.rows.map((_, index) => cell(plain, index));
    // A text has no place before or after a number: the comparison is an error, and the condition is not met. A cell
    // that starts with a number and is not one is an error in both; it names what could not be read.
    const unread = met.some((shown) => shown.failed && shown.text.endsWith("?"));
    const weight = met.reduce((sum, shown, index) => sum + (shown.text === "1" ? 2 ** index : 0), 0);
    const count = met.filter((shown) => shown.text === "1").length;
    const expectCell = (index: number, wanted: string, column = found, formula = formulas[index]!) => {
      const shown = cell(column, index);
      if (unread ? !shown.failed : shown.failed || shown.text !== wanted)
        fault("a condition disagrees", formula, shown.text, unread ? "an error" : wanted);
    };
    for (const index of [0, 1, 2, 4]) expectCell(index, String(weight));
    expectCell(5, String(count));
    for (const index of [0, 1, 2, 4, 5, 6, 7])
      expectCell(index, String(weight), foundBySign, `${bySign[index]} with ${cell(foundBySign - 1, 0).text}`);
    if (sign === "=") {
      const first = met.findIndex((shown) => shown.text === "1");
      if (first >= 0) expectCell(6, String(2 ** first));
      else if (!cell(found, 6).failed) fault("LOOKUP finds another cell", formulas[6]!, cell(found, 6).text, "an error");
      expectCell(7, String(weight));
    }
    // The plain comparison itself is right for every two amounts.
    met.forEach((shown, index) => {
      const { amount } = columns[searched]![index]!;
      if (amount === undefined || limit.amount === undefined || sign === "=" || sign === "<>") return;
      if (Math.abs(amount - limit.amount) < 0.00001) return;
      const wanted = compare(sign, amount, limit.amount) ? "1" : "0";
      if (shown.text !== wanted) fault("a comparison is wrong", `${LETTERS[searched]}${index + FIRST} ${sign} ${y}`, shown.text, wanted);
    });
  }
  return faults.length ? [{ page: page.name, table: rows.map((row) => row.slice(0, 6)), faults }] : [];
};

test.each(PAGES)(
  "$name: a text of a formula is what the cell shows, and a condition is a comparison of cells",
  (page) => {
    const dom = createDomTestHarness();
    try {
      const wrong: unknown[] = [];
      for (const language of ["de", "en"] as const)
        for (const locale of ["de", "en"] as const)
          for (let table = 0; table < 40; table++) {
            const random = randomFrom(table * 4 + (language === "de" ? 0 : 2) + (locale === "de" ? 0 : 1) + 1);
            wrong.push(...checkTable(random, language, page, locale));
          }
      expect({ tables: wrong.length, first: wrong[0] }).toEqual({ tables: 0, first: undefined });
    } finally {
      dom.cleanup();
    }
  },
  60_000,
);

/** Every name of the HTML standard, and what people and other programs write besides. */
const WRITTEN = [
  ...readFileSync(resolve(import.meta.dir, "../../../../../../packages/editor/test/named-characters.txt"), "utf8")
    .trim()
    .split(/\s+/)
    .map((name) => `x&${name};x`),
  ...["&copy 2026", "&eacute", "&copyright;", "&notit;", "&unknown;", "&_;", "&amp;eacute;", "\\&eacute;", "AT&T; &AMP; R&D"],
  ...["&#8364;", "&#x20AC;", "&#X20ac;", "&#128;", "&#0;", "&#1114112;", "&#00000000169;", "&#;", "5 &lt; 6 &gt; 4"],
  ...["`&eacute;`", "**&Omega;**", "[Caf&eacute;](https://example.org)", "![Caf&eacute;](https://example.org/a.png)"],
  ...["![](https://example.org/a.png) Oak", "Oak ![Tree](https://example.org/a.png =40x30) Ash", "<https://example.org/a?b=1&copy=2>"],
  ...[
    "<u>Oak</u>",
    "Oak<br>Ash",
    "Oak<BR class='x'/>Ash",
    '<b title="a > b">Fir</b>',
    "<!-- note -->Yew",
    "<unknown>Oak</unknown>",
    "a < b > c",
  ],
  ...["<script>one</script>Oak", "<style>b { }</style>Elm", "<textarea>one</textarea>Ash", "<img src='a.png' alt='one'>Fir", "</b>Oak"],
];

test.each(PAGES)("$name: a cell and a formula show the same characters, whatever is typed", ({ draw }) => {
  const dom = createDomTestHarness();
  try {
    const { rows } = readPage(
      draw(
        ["Typed", "Joined", "List"],
        WRITTEN.map((typed, index) => [typed, `=A${index + 2} & ""`, `=JOIN(A${index + 2}:A${index + 2})`]),
        "en",
      ),
    );
    const wrong = rows.flatMap(([typed, joined, list], index) =>
      typed!.text === joined!.text && typed!.text === list!.text ? [] : [[WRITTEN[index], typed!.text, joined!.text, list!.text]],
    );
    expect([rows.length, wrong.length, wrong.slice(0, 40)]).toEqual([WRITTEN.length, 0, []]);
  } finally {
    dom.cleanup();
  }
});
