import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import type { Row } from "../../../engine/base";
import { type Field, scaleOf } from "../../../engine/model";
import { cursorOf, type Page, type PageCursor, type PageQuery, PER_GROUP_MAX } from "../../../engine/page";
import { optionColor } from "../bases/identity";
import { v2Paths } from "../paths";
import { choiceTone } from "../record-values";
import { type RecordsContext, valueText } from "./view-records";

/**
 * A board (mockup `cloud/grids-v2-templates-board` v5, parts 3 and 4): the tiles of a view in columns, one for each
 * option of the choice the view groups by (`group=<choice>`), in the order of the options, then a column for records
 * whose value is no option any more, then one for records without a value. One page of groups (`perGroup`) reads the
 * first cards of every column with every column's count and sums; "N weitere" reads the next cards of one column.
 */

/** Cards a column shows at first and adds with each "N weitere" (mockup: 20). */
export const COLUMN_CARDS = 20;

/** A part of a card's one line under its title, in the order the display chose (up to three). */
export type CardPart = { kind: "date" | "number" | "text"; text: string };

export type BoardCard = {
  id: string;
  href: string;
  title: string;
  /** The revision the board read, which a move writes against. */
  revision: number;
  /** The column's value: an option, or null. */
  key: string | null;
  /** Its value in the view's order, to place it among a column's cards. */
  sort: string | number | boolean | null;
  /** Its value in the column's sum field, raw (scaled for decimals and money), to move the sums with it. */
  amount: number;
  parts: CardPart[];
  /** The first person field of the display: its name at the end of the line, "" for nobody; absent without one. */
  person?: string;
  /** A finalised record: a lock in its line, and it does not move. */
  locked: boolean;
};

export type BoardColumn = {
  key: string | null;
  label: string;
  /** Its option's own colour (the dot in the card's menu); grey without one. */
  color: string;
  /** The same colour as its palette name, for the board's own dots (`data-tone`); none is grey. */
  tone?: CapabilityResourceColor;
  count: number;
  /** The sum of the display's sum field over all records of the column, raw; absent without a sum field. */
  sum?: number;
  cards: BoardCard[];
  /**
   * Where the column's next cards begin, while it has more than it shows: after its last card, or at its start
   * (`"start"`) when the board's page had no room left for any of its cards.
   */
  next?: PageCursor | "start";
};

export type Board = {
  /** The choice the columns stand for. */
  field: string;
  columns: BoardColumn[];
};

const fieldOf = (ctx: Pick<RecordsContext, "table">, name: string | null) =>
  name ? ctx.table.fields.find((f) => f.name === name) : undefined;
const AMOUNT = new Set<Field["type"]>(["integer", "decimal", "money", "sum", "refsum"]);
const NO_COLOR = "var(--k2-n500)";
const colorOf = (tone: CapabilityResourceColor | undefined) => (tone ? { color: optionColor(tone), tone } : { color: NO_COLOR });

/**
 * A value on a card or in a column's head, as dense as the mockup writes it: a day of this year without its year
 * ("12.12."), a whole amount without its cents ("4.800 €"); every other value as the page writes it.
 */
const cardText = (f: Field, value: unknown, ctx: RecordsContext, year: number): string => {
  if (f.type === "date" && typeof value === "string" && value.length === 10 && value.startsWith(`${year}-`))
    return new Intl.DateTimeFormat(ctx.locale, { day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(
      new Date(`${value}T00:00:00Z`),
    );
  const scale = scaleOf(f);
  if (typeof value === "number" && scale > 0 && value % 10 ** scale === 0) {
    if (f.type === "decimal" || f.type === "money" || f.type === "sum" || f.type === "refsum")
      return valueText({ ...f, scale: 0 }, value / 10 ** scale, ctx);
  }
  return valueText(f, value, ctx);
};

/**
 * A record as a card: its title, then the display's tile fields in one line, a person at its end. `year`: this year,
 * whose days a card writes without it.
 */
export function cardOf(row: Row, ctx: RecordsContext, query: Pick<PageQuery, "sort" | "group">, year: number): BoardCard {
  const title = fieldOf(ctx, ctx.display.title);
  const sumField = fieldOf(ctx, ctx.display.tiles.sum);
  const parts: CardPart[] = [];
  let person: string | undefined;
  for (const name of ctx.display.tiles.fields) {
    const f = fieldOf(ctx, name);
    if (!f) continue;
    const text = cardText(f, row[f.name], ctx, year);
    if (f.type === "person") {
      if (person === undefined) person = text;
      continue;
    }
    if (text) parts.push({ kind: f.type === "date" ? "date" : AMOUNT.has(f.type) ? "number" : "text", text });
  }
  const sortField = query.sort?.field ?? "id";
  const sort = row[sortField];
  return {
    id: String(row.id),
    href: v2Paths.record(ctx.baseId, ctx.table.name, String(row.id)),
    title: (title && valueText(title, row[title.name], ctx)) || `#${String(row.id)}`,
    revision: Number(row.revision),
    key: query.group && typeof row[query.group] === "string" ? String(row[query.group]) : null,
    sort: typeof sort === "string" || typeof sort === "number" || typeof sort === "boolean" ? sort : null,
    amount: sumField && typeof row[sumField.name] === "number" ? Number(row[sumField.name]) : 0,
    parts,
    ...(person === undefined ? {} : { person }),
    locked: row.state === "final",
  };
}

/** The order of two cards in a column: by the view's sort, empty values last, then by id, as the engine orders. */
export const before = (a: BoardCard, b: BoardCard, direction: "asc" | "desc") => {
  if (a.sort !== b.sort) {
    if (a.sort === null) return false;
    if (b.sort === null) return true;
    return direction === "asc" ? a.sort < b.sort : a.sort > b.sort;
  }
  return direction === "asc" ? Number(a.id) < Number(b.id) : Number(a.id) > Number(b.id);
};

/**
 * A board from a page of groups: a column for each option in their order, then the values no option names any more,
 * then the records without a value (only while there are any).
 */
export function boardOf(
  page: Pick<Page, "rows" | "groups">,
  ctx: RecordsContext,
  query: PageQuery & { group: string },
  labels: {
    without: (field: string) => string;
    year: number;
    /** A board read again keeps as many cards of each column as it showed (each at least its first page). */
    lengths?: ReadonlyMap<string | null, number>;
  },
): Board {
  const field = fieldOf(ctx, query.group);
  const options = field?.type === "select" ? field.options : [];
  const sumField = fieldOf(ctx, ctx.display.tiles.sum);
  const counted = new Map(page.groups.map((g) => [g.key === null ? null : String(g.key), g]));
  const keys: (string | null)[] = [
    ...options,
    ...[...counted.keys()].filter((key): key is string => key !== null && !options.includes(key)),
    ...(counted.has(null) ? [null] : []),
  ];
  const cards = page.rows.map((row) => ({ row, card: cardOf(row, ctx, query, labels.year) }));
  return {
    field: query.group,
    columns: keys.map((key) => {
      const group = counted.get(key);
      const own = cards.filter((entry) => entry.card.key === key).slice(0, Math.max(COLUMN_CARDS, labels.lengths?.get(key) ?? 0));
      const count = group?.count ?? 0;
      const last = own.at(-1);
      return {
        key,
        label: key ?? labels.without(field ? field.label || field.name : query.group),
        ...colorOf(key !== null && options.includes(key) && field ? choiceTone(field, key) : undefined),
        count,
        ...(sumField ? { sum: group?.sums[sumField.name] ?? 0 } : {}),
        cards: own.map((entry) => entry.card),
        ...(own.length < count ? { next: last ? cursorOf(query, last.row) : ("start" as const) } : {}),
      };
    }),
  };
}

/**
 * The query of a column's next `limit` cards ("N weitere"): the board's own, continued after the column's last card, or,
 * for a column the board's page had no room for, its first cards as the one group the page reads (`inGroup`, beside the
 * person's filters and not counted with them).
 */
export const columnQuery = (query: PageQuery & { group: string }, column: BoardColumn, limit = COLUMN_CARDS): PageQuery | undefined =>
  column.next === undefined
    ? undefined
    : column.next === "start"
      ? { ...query, inGroup: { key: column.key }, perGroup: limit, limit }
      : { ...query, after: column.next, perGroup: limit, limit };

/**
 * A board read again as deep as it showed: each column goes on from where the read left it until it shows as many
 * cards as before (`lengths`), at most `PER_GROUP_MAX` a read; a column no one loaded further stays at its start.
 * `read` answers a column's query with its cards and the last record it read.
 */
export async function deepened(
  board: Board,
  query: PageQuery & { group: string },
  lengths: ReadonlyMap<string | null, number>,
  read: (query: PageQuery) => Promise<{ cards: BoardCard[]; last?: Row }>,
): Promise<Board> {
  const columns: BoardColumn[] = [];
  for (const column of board.columns) {
    let shown = column;
    const wanted = Math.min(lengths.get(column.key) ?? 0, column.count);
    while (shown.cards.length < wanted) {
      const limit = Math.min(wanted - shown.cards.length, PER_GROUP_MAX);
      const next = columnQuery(query, shown, limit);
      if (!next) break;
      const page = await read(next);
      if (!page.cards.length) {
        shown = { ...shown, next: undefined };
        break;
      }
      shown = withMore(shown, page.cards, page.last && page.cards.length === limit ? cursorOf(query, page.last) : undefined);
    }
    columns.push(shown);
  }
  return { ...board, columns };
}

/** How many cards each column shows, which a board read again keeps. */
export const lengthsOf = (board: Board | undefined) => new Map(board?.columns.map((column) => [column.key, column.cards.length]));

/** The column's next cards after those it shows, without one twice (a card moved in may stand among them). */
export const withMore = (column: BoardColumn, more: BoardCard[], next: PageCursor | undefined): BoardColumn => ({
  ...column,
  cards: [...column.cards, ...more.filter((card) => !column.cards.some((shown) => shown.id === card.id))],
  ...(next ? { next } : { next: undefined }),
});

/**
 * A card moved to the column of `key` as the base wrote it: it leaves its column and stands in the new one at its
 * place in the order; past the cards a column shows while it has more, it waits among those (only its count moves).
 */
export function moved(board: Board, card: BoardCard, key: string | null, direction: "asc" | "desc"): Board {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column.key === card.key && column.key !== key)
        return {
          ...column,
          count: column.count - 1,
          ...(column.sum === undefined ? {} : { sum: column.sum - card.amount }),
          cards: column.cards.filter((shown) => shown.id !== card.id),
        };
      if (column.key !== key || card.key === key) return column;
      const placed = { ...card, key };
      const at = column.cards.findIndex((shown) => before(placed, shown, direction));
      const cards =
        at >= 0
          ? [...column.cards.slice(0, at), placed, ...column.cards.slice(at)]
          : column.next
            ? column.cards
            : [...column.cards, placed];
      return { ...column, count: column.count + 1, ...(column.sum === undefined ? {} : { sum: column.sum + card.amount }), cards };
    }),
  };
}

/**
 * A refused move undone: the card leaves the column it was moved to and stands again in its own column at its place
 * in the order among the cards that column shows now (others may have left or come meanwhile). Past the last card a
 * column shows while it has more, it stands after that card: it never disappears; a read again settles the rest.
 */
export function returned(board: Board, card: BoardCard, to: string | null, direction: "asc" | "desc"): Board {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column.key === to && to !== card.key)
        return {
          ...column,
          count: column.count - 1,
          ...(column.sum === undefined ? {} : { sum: column.sum - card.amount }),
          cards: column.cards.filter((shown) => shown.id !== card.id),
        };
      if (column.key !== card.key || to === card.key || column.cards.some((shown) => shown.id === card.id)) return column;
      const at = column.cards.findIndex((shown) => before(card, shown, direction));
      const place = at < 0 ? column.cards.length : at;
      return {
        ...column,
        count: column.count + 1,
        ...(column.sum === undefined ? {} : { sum: column.sum + card.amount }),
        cards: [...column.cards.slice(0, place), card, ...column.cards.slice(place)],
      };
    }),
  };
}

/** A column's sum in the page's words, through its field, as dense as its cards ("12.400 €"). */
export const sumText = (ctx: RecordsContext, sum: number | undefined) => {
  const f = fieldOf(ctx, ctx.display.tiles.sum);
  return f && sum !== undefined ? cardText(f, sum, ctx, 0) || cardText(f, 0, ctx, 0) : undefined;
};
