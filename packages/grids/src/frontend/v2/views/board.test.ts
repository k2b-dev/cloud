import { describe, expect, test } from "bun:test";
import type { Row } from "../../../engine/base";
import type { Table } from "../../../engine/model";
import type { PageQuery } from "../../../engine/page";
import { type BoardCard, boardOf, cardOf, moved, sumText, withMore } from "./board";
import { CHOICE_COLORS, type RecordsContext } from "./view-records";

/** "Deals" of a small sales team, grouped by their phase. Invented data. */
const deals: Table = {
  name: "deals",
  label: "Deals",
  record: "Deal",
  fields: [
    { name: "titel", label: "Titel", type: "text" },
    { name: "phase", label: "Phase", type: "select", options: ["Neu", "Verhandlung", "Gewonnen"] },
    { name: "wert", label: "Wert", type: "money", currency: "EUR" },
    { name: "firma", label: "Firma", type: "text" },
    { name: "betreuer", label: "Betreuer", type: "person" },
    { name: "abschluss", label: "Abschluss", type: "date" },
  ],
  rules: { search: ["titel"] },
};
const ctx: RecordsContext = {
  baseId: "vertrieb",
  table: deals,
  display: {
    title: "titel",
    facts: [],
    tiles: { picture: null, fields: ["abschluss", "wert", "firma", "betreuer"], choice: null, sum: "wert" },
    calendar: { start: null, end: null, color: null },
  },
  locale: "de",
  titles: {},
  people: { "account:ak": { name: "Anja Krüger" } },
};
const query: PageQuery & { group: string } = { group: "phase", sort: { field: "wert", direction: "desc" } };
const deal = (id: number, phase: string | null, wert: number, extra: Row = {}): Row => ({
  id,
  revision: 3,
  titel: `Deal ${id}`,
  phase,
  wert,
  firma: "Bäckerei Kranz",
  betreuer: null,
  abschluss: null,
  ...extra,
});
const words = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const without = (field: string) => `Ohne ${field}`;
const labels = { without, year: 2026 };

describe("a board's card", () => {
  test("shows the record's title, its tile fields in one line and its person at the end", () => {
    const card = cardOf(deal(7, "Neu", 520000, { betreuer: "account:ak", abschluss: "2026-12-12" }), ctx, query, 2026);
    expect(card).toMatchObject({ id: "7", href: "/app/grids/v2/vertrieb/deals/7", title: "Deal 7", revision: 3, key: "Neu" });
    expect(card.parts.map((part) => [part.kind, words(part.text)])).toEqual([
      ["date", "12.12."],
      ["number", "5.200 €"],
      ["text", "Bäckerei Kranz"],
    ]);
    expect(card.person).toBe("Anja Krüger");
    const other = cardOf(deal(7, "Neu", 520050, { abschluss: "2027-01-08" }), ctx, query, 2026);
    expect(other.parts.slice(0, 2).map((part) => words(part.text))).toEqual(["08.01.2027", "5.200,50 €"]);
    expect(card.amount).toBe(520000);
    expect(card.sort).toBe(520000);
    expect(card.locked).toBe(false);
  });

  test("names nobody as an empty person, a finalised record is locked, a record without a title is its number", () => {
    const card = cardOf(deal(8, null, 0, { titel: null, state: "final" }), ctx, query, 2026);
    expect(card.title).toBe("#8");
    expect(card.person).toBe("");
    expect(card.key).toBeNull();
    expect(card.locked).toBe(true);
  });
});

describe("a board from a page of groups", () => {
  const page = {
    rows: [deal(1, "Neu", 900), deal(2, "Neu", 500), deal(3, "Alt", 100), deal(4, null, 50)],
    groups: [
      { key: "Neu", count: 5, sums: { wert: 4000 } },
      { key: "Alt", count: 1, sums: { wert: 100 } },
      { key: null, count: 1, sums: { wert: 50 } },
    ],
  };
  const board = boardOf(page, ctx, query, labels);

  test("has a column for each option in their order, then values no option names, then the records without one", () => {
    expect(board.field).toBe("phase");
    expect(board.columns.map((column) => [column.label, column.count, column.sum, column.cards.length])).toEqual([
      ["Neu", 5, 4000, 2],
      ["Verhandlung", 0, 0, 0],
      ["Gewonnen", 0, 0, 0],
      ["Alt", 1, 100, 1],
      ["Ohne Phase", 1, 50, 1],
    ]);
  });

  test("colours an option's column by its place and leaves the others grey", () => {
    expect(board.columns.map((column) => column.tone)).toEqual([0, 1, 2, undefined, undefined]);
    expect(board.columns[0]?.color).toBe(CHOICE_COLORS[0]!);
    expect(board.columns[3]?.color).toBe("#71717a");
  });

  test("knows where a column's next cards begin while it shows fewer than it counts", () => {
    expect(board.columns[0]?.next).toEqual({ field: "wert", direction: "desc", groupField: "phase", group: "Neu", sort: 500, id: 2 });
    expect(board.columns[3]?.next).toBeUndefined();
  });

  test("words a column's sum through the sum field, and has no sums without one", () => {
    expect(words(sumText(ctx, 4000))).toBe("40 €");
    expect(words(sumText(ctx, 4050))).toBe("40,50 €");
    const plain = { ...ctx, display: { ...ctx.display, tiles: { ...ctx.display.tiles, sum: null } } };
    expect(boardOf(page, plain, query, labels).columns.every((column) => column.sum === undefined)).toBe(true);
  });

  test("adds a column's next cards without one twice, and forgets the cursor at its end", () => {
    const column = board.columns[0]!;
    const more = [cardOf(deal(2, "Neu", 500), ctx, query, 2026), cardOf(deal(9, "Neu", 400), ctx, query, 2026)];
    const longer = withMore(column, more, undefined);
    expect(longer.cards.map((card) => card.id)).toEqual(["1", "2", "9"]);
    expect(longer.next).toBeUndefined();
  });
});

describe("a moved card", () => {
  const page = {
    rows: [deal(1, "Neu", 900), deal(2, "Neu", 500), deal(5, "Neu", 100), deal(3, "Verhandlung", 700), deal(4, "Verhandlung", 300)],
    groups: [
      { key: "Neu", count: 3, sums: { wert: 1500 } },
      { key: "Verhandlung", count: 3, sums: { wert: 1100 } },
    ],
  };
  const board = boardOf(page, ctx, query, labels);
  const card = (id: string): BoardCard => board.columns.flatMap((column) => column.cards).find((entry) => entry.id === id)!;

  test("leaves its column and stands in the new one at its place in the order, with counts and sums", () => {
    const after = moved(board, card("1"), "Gewonnen", "desc");
    expect(after.columns.map((column) => [column.key, column.count, column.sum, column.cards.map((entry) => entry.id)])).toEqual([
      ["Neu", 2, 600, ["2", "5"]],
      ["Verhandlung", 3, 1100, ["3", "4"]],
      ["Gewonnen", 1, 900, ["1"]],
    ]);
    expect(after.columns[2]?.cards[0]?.key).toBe("Gewonnen");
  });

  test("past the cards a column shows while it has more, it waits among those: only the count moves", () => {
    const after = moved(board, card("5"), "Verhandlung", "desc");
    expect(after.columns[1]).toMatchObject({ count: 4, sum: 1200 });
    expect(after.columns[1]?.cards.map((entry) => entry.id)).toEqual(["3", "4"]);
    // among the cards it shows, it takes its place
    expect(moved(board, card("2"), "Verhandlung", "desc").columns[1]?.cards.map((entry) => entry.id)).toEqual(["3", "2", "4"]);
    expect(moved(board, card("1"), "Verhandlung", "desc").columns[1]?.cards.map((entry) => entry.id)).toEqual(["1", "3", "4"]);
  });

  test("moved back, the board is as it was", () => {
    const there = moved(board, card("1"), "Gewonnen", "desc");
    const back = moved(there, { ...card("1"), key: "Gewonnen" }, "Neu", "desc");
    expect(back.columns.map((column) => [column.count, column.sum, column.cards.map((entry) => entry.id)])).toEqual(
      board.columns.map((column) => [column.count, column.sum, column.cards.map((entry) => entry.id)]),
    );
  });
});
