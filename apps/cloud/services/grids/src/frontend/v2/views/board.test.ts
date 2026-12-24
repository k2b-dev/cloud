import { describe, expect, test } from "bun:test";
import { GridsBase, type Row } from "../../../engine/base";
import { MemoryHost } from "../../../engine/memory-store";
import type { Table } from "../../../engine/model";
import { cursorOf, PAGE_MAX, type PageQuery, tablePage } from "../../../engine/page";
import { optionColor } from "../bases/identity";
import {
  type BoardCard,
  boardOf,
  COLUMN_CARDS,
  cardOf,
  columnQuery,
  deepened,
  lengthsOf,
  moved,
  returned,
  sumText,
  withMore,
} from "./board";
import type { RecordsContext } from "./view-records";

/** "Deals" of a small sales team, grouped by their phase. Invented data. */
const deals: Table = {
  name: "deals",
  label: "Deals",
  record: "Deal",
  fields: [
    { name: "titel", label: "Titel", type: "text" },
    {
      name: "phase",
      label: "Phase",
      type: "select",
      options: ["Neu", "Verhandlung", "Gewonnen"],
      colors: { Verhandlung: "amber", Gewonnen: "emerald" },
    },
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
    expect(card).toMatchObject({ id: "7", href: "/app/grids/vertrieb/deals/7", title: "Deal 7", revision: 3, key: "Neu" });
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

  test("colours an option's column by the option's own colour and leaves the others grey", () => {
    // Neu has no colour, "Alt" is no option any more, and the last column has no value
    expect(board.columns.map((column) => column.color)).toEqual([
      "var(--k2-n500)",
      optionColor("amber"),
      optionColor("emerald"),
      "var(--k2-n500)",
      "var(--k2-n500)",
    ]);
    expect(board.columns.map((column) => column.tone)).toEqual([undefined, "amber", "emerald", undefined, undefined]);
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

describe("a refused move undone", () => {
  // a column of 25, its first 20 cards loaded: the 20th is lifted, and a rule refuses it
  const rows = Array.from({ length: 20 }, (_, index) => deal(index + 1, "Neu", 2000 - index * 10));
  const page = { rows, groups: [{ key: "Neu", count: 25, sums: { wert: 40000 } }] };
  const board = boardOf(page, ctx, query, labels);
  const last = board.columns[0]!.cards[19]!;

  test("stands again where it stood, also past the cards a column shows while it has more", () => {
    const there = moved(board, last, "Gewonnen", "desc");
    expect(there.columns[0]?.cards).toHaveLength(19);
    const back = returned(there, last, "Gewonnen", "desc");
    expect(back.columns.map((column) => [column.count, column.sum, column.cards.map((card) => card.id)])).toEqual(
      board.columns.map((column) => [column.count, column.sum, column.cards.map((card) => card.id)]),
    );
    // the cursor after it is the one the column had: nothing is skipped
    expect(back.columns[0]?.next).toEqual(board.columns[0]?.next);
  });

  test("takes its place among the cards its column shows now, when another card left or came back meanwhile", () => {
    // a column of three, all loaded: Deal 1, 2, 3 by value
    const three = boardOf(
      { rows: [deal(1, "Neu", 3000), deal(2, "Neu", 2000), deal(3, "Neu", 1000)], groups: [{ key: "Neu", count: 3, sums: {} }] },
      ctx,
      query,
      labels,
    );
    const [a, b] = three.columns[0]!.cards;
    const ids = (shown: typeof three) => shown.columns[0]?.cards.map((entry) => entry.id);
    // 2 is refused while 1 moved away for good: 2 stands before 3, not at its old index after it
    const awayAndBack = returned(moved(moved(three, b!, "Gewonnen", "desc"), a!, "Verhandlung", "desc"), b!, "Gewonnen", "desc");
    expect(ids(awayAndBack)).toEqual(["2", "3"]);
    expect(awayAndBack.columns[0]?.count).toBe(2);
    // 1 and 2 are both refused, in either order: the column is as it was
    const both = moved(moved(three, a!, "Gewonnen", "desc"), b!, "Gewonnen", "desc");
    expect(ids(returned(returned(both, b!, "Gewonnen", "desc"), a!, "Gewonnen", "desc"))).toEqual(["1", "2", "3"]);
    expect(ids(returned(returned(both, a!, "Gewonnen", "desc"), b!, "Gewonnen", "desc"))).toEqual(["1", "2", "3"]);
    expect(returned(returned(both, a!, "Gewonnen", "desc"), b!, "Gewonnen", "desc").columns[2]?.cards).toHaveLength(0);
  });

  test("past the last card a column shows while it has more, it stands after that card and never disappears", () => {
    const partial = {
      ...board,
      columns: board.columns.map((column, index) => (index === 0 ? { ...column, cards: column.cards.slice(0, 10) } : column)),
    };
    const back = returned(moved(partial, last, "Gewonnen", "desc"), last, "Gewonnen", "desc");
    expect(back.columns[0]?.cards.at(-1)?.id).toBe(last.id);
    expect(back.columns[0]?.cards).toHaveLength(11);
  });

  test("a card that stands in its column already is not added twice", () => {
    expect(returned(board, last, "Gewonnen", "desc").columns[0]?.cards).toHaveLength(20);
  });
});

describe("a board read again", () => {
  test("keeps as many cards of each column as it showed, and goes on after the last it keeps", () => {
    const rows = Array.from({ length: 30 }, (_, index) => deal(index + 1, index < 26 ? "Neu" : "Verhandlung", 5000 - index));
    const page = {
      rows,
      groups: [
        { key: "Neu", count: 26, sums: {} },
        { key: "Verhandlung", count: 4, sums: {} },
      ],
    };
    const read = boardOf(page, ctx, query, { ...labels, lengths: new Map([["Neu", 24]]) });
    expect(read.columns.map((column) => column.cards.length)).toEqual([24, 4, 0]);
    expect(read.columns[0]?.next).toEqual(cursorOf(query, rows[23]!));
    expect(lengthsOf(read)).toEqual(
      new Map<string | null, number>([
        ["Neu", 24],
        ["Verhandlung", 4],
        ["Gewonnen", 0],
      ]),
    );
    // without lengths, a column shows its first page
    expect(boardOf(page, ctx, query, labels).columns[0]?.cards).toHaveLength(COLUMN_CARDS);
  });
});

describe("a column the board's page had no room for", () => {
  // 51 filled options of 21 records each: 1071 records, more than the page's 1000 rows hold at 20 a column
  const KANAELE = Array.from({ length: 51 }, (_, index) => `Kanal ${String(index + 1).padStart(2, "0")}`);
  const tickets: Table = {
    name: "tickets",
    label: "Tickets",
    record: "Ticket",
    fields: [
      { name: "titel", label: "Titel", type: "text" },
      { name: "kanal", label: "Kanal", type: "select", options: KANAELE },
    ],
    rules: { search: ["titel"] },
  };
  const ticketCtx: RecordsContext = {
    ...ctx,
    table: tickets,
    display: { ...ctx.display, tiles: { ...ctx.display.tiles, fields: [], sum: null } },
  };
  const ticketQuery: PageQuery & { group: string } = {
    group: "kanal",
    sort: { field: "id", direction: "asc" },
    perGroup: COLUMN_CARDS,
    limit: PAGE_MAX,
  };

  /** Tickets in each channel, by the channel's place. */
  const service = async (counts: number[]) => {
    const engine = await GridsBase.create(new MemoryHost(), "service", { version: 1, tables: [tickets] }, () => "2026-12-01T08:00:00.000Z");
    let id = 0;
    for (const [index, count] of counts.entries())
      for (let n = 0; n < count; n++)
        await engine.insert({ id: "account:ak" }, "tickets", { titel: `Ticket ${++id}`, kanal: KANAELE[index] });
    return engine;
  };
  /** The cards of a column's next page, as the screen reads them, and every query it sent. */
  const reader = (engine: GridsBase, sent: PageQuery[]) => async (next: PageQuery) => {
    sent.push(next);
    const page = await tablePage(engine, "tickets", next);
    return { cards: page.rows.map((row) => cardOf(row, ticketCtx, ticketQuery, 2026)), last: page.rows.at(-1) };
  };

  test("shows its count and reads its first cards by its value, then goes on after them", async () => {
    const engine = await service(KANAELE.map(() => 21));
    const board = boardOf(await tablePage(engine, "tickets", ticketQuery), ticketCtx, ticketQuery, labels);
    expect(board.columns.map((column) => column.label)).toEqual(KANAELE);
    expect(board.columns.every((column) => column.count === 21)).toBe(true);
    // every column is reachable: those the page filled go on after their last card, the others from their start
    const starved = board.columns.filter((column) => column.cards.length === 0);
    expect(starved.length).toBeGreaterThan(0);
    expect(starved.every((column) => column.next === "start")).toBe(true);
    expect(board.columns.filter((column) => column.cards.length > 0).every((column) => typeof column.next === "object")).toBe(true);
    const column = starved[0]!;
    const first = await tablePage(engine, "tickets", columnQuery(ticketQuery, column)!);
    expect(first.rows).toHaveLength(COLUMN_CARDS);
    expect(first.rows.every((row) => row.kanal === column.key)).toBe(true);
    const shown = withMore(
      column,
      first.rows.map((row) => cardOf(row, ticketCtx, ticketQuery, 2026)),
      cursorOf(ticketQuery, first.rows.at(-1)!),
    );
    const rest = await tablePage(engine, "tickets", columnQuery(ticketQuery, shown)!);
    expect(rest.rows.map((row) => row.kanal)).toEqual([column.key]);
    expect(new Set([...shown.cards.map((card) => card.id), ...rest.rows.map((row) => String(row.id))]).size).toBe(21);
  }, 60_000);

  test("read again, it gets back the cards it showed, by its own bound and not by a 21st filter", async () => {
    const engine = await service(KANAELE.map(() => 21));
    const twenty = Array.from({ length: 20 }, () => ({ field: "titel", contains: "Ticket" }));
    const filtered = { ...ticketQuery, filters: twenty };
    const before = boardOf(await tablePage(engine, "tickets", filtered), ticketCtx, filtered, labels);
    const starved = before.columns.filter((column) => column.cards.length === 0);
    expect(starved.length).toBeGreaterThan(0);
    // the person loaded the first cards of every starved column; a change elsewhere reads the board again
    const lengths = new Map(lengthsOf(before));
    for (const column of starved) lengths.set(column.key, COLUMN_CARDS);
    const sent: PageQuery[] = [];
    const again = boardOf(await tablePage(engine, "tickets", filtered), ticketCtx, filtered, { ...labels, lengths });
    const read = await deepened(again, filtered, lengths, reader(engine, sent));
    expect(read.columns.every((column) => column.cards.length === COLUMN_CARDS)).toBe(true);
    expect(read.columns.every((column) => column.cards.every((card) => card.key === column.key))).toBe(true);
    expect(sent).toHaveLength(starved.length);
    expect(sent.every((next) => next.filters?.length === 20 && next.inGroup !== undefined && next.limit === COLUMN_CARDS)).toBe(true);
    expect(lengthsOf(read)).toEqual(lengths);
  }, 60_000);

  test("read again, a column of 120 shown cards keeps all 120, in pages the engine allows", async () => {
    const engine = await service([130, 3]);
    const first = boardOf(await tablePage(engine, "tickets", ticketQuery), ticketCtx, ticketQuery, labels);
    const lengths = new Map(lengthsOf(first));
    lengths.set(KANAELE[0]!, 120);
    const sent: PageQuery[] = [];
    const again = boardOf(await tablePage(engine, "tickets", ticketQuery), ticketCtx, ticketQuery, { ...labels, lengths });
    const read = await deepened(again, ticketQuery, lengths, reader(engine, sent));
    const column = read.columns[0]!;
    expect(column.cards).toHaveLength(120);
    expect(new Set(column.cards.map((card) => card.id)).size).toBe(120);
    expect(column.cards.map((card) => Number(card.id))).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
    // it goes on after the last card it keeps
    expect(column.next).toEqual(cursorOf(ticketQuery, { id: 120, kanal: KANAELE[0] }));
    expect(read.columns[1]?.cards).toHaveLength(3);
    // one continuation of 100 after the first 20, never more than a column's page may hold
    expect(sent.map((next) => [next.limit, next.perGroup, next.inGroup === undefined])).toEqual([[100, 100, true]]);
  }, 60_000);
});
