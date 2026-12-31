import type { SqlResult } from "./sql-client";

/** The most room the result has beside the navigator, in windows of 1440 and 1280 px. */
const ROOM_PX = 879;
const SMALL_ROOM_PX = 719;
const PADDING_PX = 32;
/** The column that gives way first keeps this much of a longer value. */
const LEAST_PX = 240;

const NUMERIC = /^(?:U?Int\d+|Float\d+|Decimal(?:\d+)?(?:\([^)]*\))?)$/;
export const isNumericSqlType = (type: string) => NUMERIC.test(type.replace(/^Nullable\((.*)\)$/, "$1"));

/** The console shows what the query returned, so numbers keep their raw digits (IDs, years, ports). */
export const sqlCellText = (value: unknown) =>
  value === null || value === undefined ? "NULL" : typeof value === "object" ? JSON.stringify(value) : String(value);

/**
 * The most a letter takes in a cell: in the heavier type of the first column too, and where the browser rounds each letter
 * to whole pixels. A guess below that cuts the end of a value, because only the first column has room to spare.
 */
const LETTER_PX = new Map(
  (
    [
      ["il", 3],
      ["j|", 3.5],
      [" !',.:;I", 4],
      ["()[]", 4.5],
      ['"1frt', 5],
      ["{}", 5.5],
      ["*-", 6],
      ["/\\_", 6.5],
      ["?ksxz", 7],
      ["+<=>J^`acev~", 7.5],
      ["EFLZbdghnopquy", 8],
      ["KPXY", 8.5],
      ["#$&023456789ABRST", 9],
      ["CDGUV", 9.5],
      ["HNOQ", 10],
      ["%m", 11],
      ["Mw", 11.5],
      ["@W", 13],
    ] as const
  ).flatMap(([letters, px]) => [...letters].map((letter) => [letter, px] as const)),
);
/** Letters of other scripts: Chinese, Japanese and Korean ones are as wide as they are high, and emoji are wider. */
const otherPx = (letter: string) => (/\p{Extended_Pictographic}/u.test(letter) ? 17 : letter >= "\u1100" ? 14 : 10);
const textPx = (text: string, numeric = false) => {
  // the figures of a number all have one width, also the 1
  if (numeric) return text.length * 9;
  let px = 0;
  for (const letter of text) px += LETTER_PX.get(letter) ?? otherPx(letter);
  return Math.ceil(px);
};

const sum = (list: readonly number[]) => list.reduce((total, px) => total + px, 0);

/**
 * The widths of a SQL result, whose columns exist only once a query ran. Each column asks for its name and its longest
 * value. A column that asks for less than its share of the room gets just that, and the others share what is left. In a
 * narrower window the column that asks for most gives way first. A result that fits there leaves the free width to the
 * first column, as every table does.
 */
export const sqlResultWidths = ({ columns, rows }: Pick<SqlResult, "columns" | "rows">) => {
  const heads = columns.map(({ name }) => textPx(name) + PADDING_PX);
  const asked = columns.map(({ type }, index) => {
    const numeric = isNumericSqlType(type);
    const longest = rows.reduce((px, row) => Math.max(px, textPx(sqlCellText(row[index]), numeric)), 0);
    return Math.max(78, heads[index]!, longest + PADDING_PX);
  });
  // the shares follow the length of the names
  const parts = columns.map(({ name }) => Math.max(120, Math.min(320, name.length * 9 + 40)));
  let share = 1;
  let long = columns.map((_, index) => index);
  for (let left = Math.max(ROOM_PX, sum(parts)); long.length > 0; ) {
    share = left / sum(long.map((index) => parts[index]!));
    const short = long.filter((index) => asked[index]! <= parts[index]! * share);
    if (short.length === 0) break;
    left -= sum(short.map((index) => asked[index]!));
    long = long.filter((index) => !short.includes(index));
  }
  const rest = sum(asked) > SMALL_ROOM_PX ? asked.indexOf(Math.max(...asked)) : -1;
  return asked.map((wanted, index) => {
    const px = long.includes(index) ? Math.floor(parts[index]! * share) : wanted;
    return index === rest ? { px: Math.max(Math.min(320, heads[index]!), Math.min(px, LEAST_PX)), rest: true } : { px, rest: false };
  });
};
