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

/** About how wide the letters stand in a cell. The server has no font to measure. */
const LETTER_PX = new Map(
  (
    [
      ["ijlI.,:;'|!/\\ ", 3.4],
      ['()[]{}"1frt*', 5],
      ["ABCDEFGHJKLNOPQRSTUVXYZ023456789#$&", 8.8],
      ["mwMW@%", 11.4],
    ] as const
  ).flatMap(([letters, px]) => [...letters].map((letter) => [letter, px] as const)),
);
const textPx = (text: string, numeric: boolean) => {
  if (numeric) return text.length * 8.8;
  let px = 0;
  for (const letter of text) px += LETTER_PX.get(letter) ?? 7.7;
  return px;
};

const sum = (list: readonly number[]) => list.reduce((total, px) => total + px, 0);

/**
 * The widths of a SQL result, whose columns exist only once a query ran. Each column asks for its name and its longest
 * value. A column that asks for less than its share of the room gets just that, and the others share what is left. In a
 * narrower window the column that asks for most gives way first. A result that fits there leaves the free width to the
 * first column, as every table does.
 */
export const sqlResultWidths = ({ columns, rows }: Pick<SqlResult, "columns" | "rows">) => {
  const names = columns.map(({ name }) => Math.min(320, name.length * 9 + 40));
  const asked = columns.map(({ type }, index) => {
    const numeric = isNumericSqlType(type);
    const longest = rows.reduce((px, row) => Math.max(px, textPx(sqlCellText(row[index]), numeric)), 0);
    return Math.max(78, names[index]!, Math.ceil(longest) + PADDING_PX);
  });
  // the shares follow the names, and no share is below the name
  const parts = names.map((px) => Math.max(120, px));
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
    return index === rest ? { px: Math.max(names[index]!, Math.min(px, LEAST_PX)), rest: true } : { px, rest: false };
  });
};
