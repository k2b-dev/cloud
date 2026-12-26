/** Deterministic tables and formulas in the spelling before cell addresses: names of columns, `==`, no `^`, `&` or `:`. */
type Collected = { headers: string[]; rows: string[][]; formulas: { source: string; row: number; column: number }[] };

const randomFor = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let n = seed;
  n = Math.imul(n ^ (n >>> 15), n | 1);
  n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
  return ((n ^ (n >>> 14)) >>> 0) / 0x100000000;
};

// Titles that look like letters or addresses mean their column, also when it stands elsewhere.
const TITLES = [
  "Item",
  "Price",
  "Quantity",
  "Total",
  "Status",
  "Due",
  "Größe (m²)",
  "Unit price",
  "E",
  "A",
  "b",
  "B4",
  "Q1",
  "AB12",
  "sum",
  "x_1",
  "Tax (19%)",
  "back`tick",
  "2026",
  "price",
  "",
  "REF",
  "C",
];
const VALUES = [
  "",
  "",
  "1",
  "2",
  "3.5",
  "-4",
  "0",
  "10",
  "100.25",
  "1e3",
  "1.234",
  "1,234",
  "89,40",
  "1.234,5",
  "1,234.5",
  "1 234,5",
  "5 €",
  "19%",
  "0,00",
  "1.5 kg",
  "10-20",
  "1 h 30 min",
  "n/a",
  "paid",
  "open",
  "Paid",
  "true",
  "**500**",
  "2026-10-12",
  "2026-10-12 09:30",
  "2026-02-30",
  "2026-03-01T10:00:00Z",
  "12.10.2026",
  "2. Halbjahr",
  "  7 ",
  "a \\| b",
  "-",
  "½",
];
const NUMBERS = ["0", "1", "2", "3", "10", "2.5", "0.05", ".5", "7.", "1000000", "-3"];
const TEXTS = [`"paid"`, `"open"`, `""`, `"5 €"`, `"2026-10-01"`, `"1.234"`, `"1,5"`, `"a\\"b"`, `"d"`, `"h"`, `"weeks"`, `"p"`];
const COLUMN_FUNCTIONS = ["SUM", "AVG", "MEAN", "MIN", "MAX", "COUNT", "MEDIAN", "UNIQUE", "STDEV"];
const FIXED = [
  "=",
  "= ",
  "=1 +",
  "=(1",
  "=1)",
  "=SUM",
  "=SUM()",
  "=SUM(1)",
  "=SUM(Price",
  "=Pricee",
  "=SUMM(Price)",
  '="open',
  "=`open",
  "=1 2",
  "=?",
  "=1 ! 2",
  "=ROUND(2.345, 2)",
  "=round(2.5, 0)",
  "=--3",
  "=2 - -3",
  "=1 + 2 * 3 - 4 / 5",
  "=(1 + 2) * 3",
  "=1 < 2 < 3",
  "=10 / 0",
  "=MOD(7, 0)",
  "=MOD(-7, 3)",
  "=NOW()",
  "=TODAY()",
  '=DATEDIFF("2026-10-01", TODAY())',
  '=DATEDIFF("2026-10-01", NOW(), "h")',
  '=REPLACE("aXbX", "X", "-")',
  '=REPLACE("a", "", "b")',
  '=SUBSTRING("Rechnung", 2, 3)',
  '=LEFT("Rechnung", 2)',
  '=RIGHT("Rechnung", 0)',
  "=PROGRESS(0.4)",
  "=PROGRESS(3, 7)",
  "=PROGRESS(1, 0)",
  "=PERCENT(2, 5)",
  "=SQRT(-1)",
  "=POW(2, 10)",
  "=POW(0, -1)",
  "=ROWSUM(1)",
  "=IF(1, 2)",
  "=AND()",
  "=CONCAT()",
  "=NOT(0)",
];

/** 400 tables. Some columns hold formulas, some of them in circles, some with two summary rows. */
export const formulaCollection = (): Collected[] => {
  const tables: Collected[] = [];
  for (let seed = 1; seed <= 400; seed++) {
    const random = randomFor(seed);
    const pick = <Item>(items: readonly Item[]): Item => items[Math.floor(random() * items.length)]!;
    const width = 2 + Math.floor(random() * 5);
    const height = 1 + Math.floor(random() * 5);
    const headers = Array.from({ length: width }, () => pick(TITLES));
    const plain = random() < 0.5 ? ["1", "2", "3.5", "10", "", "5 €", "0", "12"] : VALUES;
    const name = (): string => {
      const title =
        random() < 0.05
          ? "Missing one"
          : pick(
              headers
                .filter((header) => header !== "")
                .concat("Missing one")
                .slice(0, width),
            );
      if (/^[A-Za-z_]\w*$/.test(title) && random() < 0.9) return random() < 0.2 ? title.toUpperCase() : title;
      return `\`${title.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
    };
    const value = (depth: number): string => {
      const roll = random();
      if (depth <= 0 || roll < 0.45) return roll < 0.25 ? name() : roll < 0.37 ? pick(NUMBERS) : pick(TEXTS);
      const next = () => value(depth - 1);
      if (roll < 0.62) return `${next()} ${pick(["+", "-", "*", "/"])} ${next()}`;
      if (roll < 0.7) return `(${next()} ${pick(["==", "!=", "<", "<=", ">", ">="])} ${next()})`;
      if (roll < 0.76) return `${pick(COLUMN_FUNCTIONS)}(${name()})`;
      if (roll < 0.8) return `COUNTIF(${name()}, ${next()})`;
      if (roll < 0.84) return `SUMIF(${name()}, ${name()}, ${next()})`;
      if (roll < 0.86) return pick(["ROWSUM()", "ROWAVG()", "ROWMEAN()"]);
      if (roll < 0.9)
        return `${pick(["IFERROR", "IFEMPTY", "PERCENT", "PROGRESS", "ROUND", "POW", "MOD", "CONTAINS", "LEFT", "RIGHT"])}(${next()}, ${next()})`;
      if (roll < 0.94) return `${pick(["ABS", "SQRT", "NOT", "UPPER", "LOWER", "TRIM", "LEN"])}(${next()})`;
      if (roll < 0.97) return `${pick(["IF", "SUBSTRING", "REPLACE", "DATEDIFF"])}(${next()}, ${next()}, ${next()})`;
      return `${pick(["AND", "OR", "CONCAT"])}(${next()}, ${next()}, ${next()})`;
    };
    const formulaColumns = headers.map(() => random() < 0.35);
    const rows = Array.from({ length: height }, (_, row) =>
      headers.map((_, column) => {
        // A summary row, sometimes a second one below it: both read each other.
        if (row >= 2 && row >= height - 2 && random() < 0.4) return `=${pick(COLUMN_FUNCTIONS)}(${name()})`;
        return formulaColumns[column] && random() < 0.7 ? `=${value(2)}` : pick(plain);
      }),
    );
    const place = () => ({ row: Math.floor(random() * height), column: Math.floor(random() * width) });
    const formulas = Array.from({ length: 14 }, () => ({ source: `=${value(3)}`, ...place() }));
    formulas.push({ source: pick(FIXED), ...place() }, { source: FIXED[seed % FIXED.length]!, ...place() });
    tables.push({ headers, rows, formulas });
  }
  return tables;
};
