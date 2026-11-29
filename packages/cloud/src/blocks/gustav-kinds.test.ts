import { describe, expect, test } from "bun:test";
import { CLOUD_AI_CHART_MAX_SERIES, CLOUD_AI_CHART_MAX_VALUES, CLOUD_AI_VIEW_MAX_MARKS } from "../ai/default-tool-contracts";
import { blockDescription } from "./description";
import { EXPLORER_LIMITS } from "./explorer";
import {
  BLOCK_LIMITS,
  bindView,
  blockReferenceKey,
  blocksSummary,
  blocksText,
  nameBlockReferences,
  untitledBlockReferences,
  validateBlocks,
} from "./index";
import { withoutForeignResultReferenceTitles } from "./references";

// What Gustav's views need from the shared blocks (#4785): its charts' limits, a table's sum row and its references,
// and the explorer.
const ctx = { appId: "finance", appPrefixes: ["/app/finance"] };
const view = (blocks: unknown[]) => ({ version: 1, blocks });
const words = { yes: "Ja", no: "Nein", unavailable: "Nicht verfügbar" };

const chart = (values: number) => ({
  kind: "Chart",
  description: { kind: "line", title: "Umsatz", series: [{ label: "Tag", data: Array.from({ length: values }, (_, x) => ({ x, y: x })) }] },
});

const invoices = {
  kind: "Table",
  title: "Rechnungen",
  columns: [
    { path: ["number"], label: "Nr." },
    { path: ["customer"], label: "Kunde", type: "ref" },
    { path: ["amount"], label: "Betrag (EUR)", type: "number" },
  ],
  rows: [
    { number: "R-1", customer: { type: "finance.customer", id: "k1", title: "Bäckerei Roth" }, amount: 120 },
    { number: "R-2", customer: { type: "contacts.contact", id: "c2", title: "Kündigung Müller" }, amount: 80 },
    { number: "R-3", customer: null, amount: 0 },
  ],
  footer: { number: "Summe", amount: 200 },
};

const explorer = {
  kind: "Explorer",
  title: "Lager",
  columns: [
    { id: "product", type: "text" },
    { id: "year", type: "text" },
    { id: "stock", label: "Bestand", type: "number" },
    { id: "owner", type: "ref" },
  ],
  rows: [
    { product: "A", year: "2025", stock: 2, owner: { type: "contacts.contact", id: "c1" } },
    { product: "B", year: "2025", stock: 3, owner: null },
    { product: "A", year: "2026", stock: 4, owner: null },
    { product: "B", year: "2026", stock: 5, owner: null },
  ],
  views: [{ id: "bar", label: "Bestand", kind: "bar", x: "product", y: "stock" }],
  controls: { step: "year" },
};

describe("the block set Gustav's views need", () => {
  test("charts hold what Gustav's renderer holds: 8 series, 480 values, 3,840 marks", () => {
    const limits: number[] = [BLOCK_LIMITS.chartSeries, BLOCK_LIMITS.chartValues, BLOCK_LIMITS.chartMarks];
    expect(limits).toEqual([CLOUD_AI_CHART_MAX_SERIES, CLOUD_AI_CHART_MAX_VALUES, CLOUD_AI_VIEW_MAX_MARKS]);
    expect(EXPLORER_LIMITS).toMatchObject({
      series: CLOUD_AI_CHART_MAX_SERIES,
      values: CLOUD_AI_CHART_MAX_VALUES,
      marks: CLOUD_AI_VIEW_MAX_MARKS,
    });
    expect(() => validateBlocks(bindView(view([chart(480)]), {}).blocks, "result", ctx)).not.toThrow();
    expect(() => bindView(view([chart(481)]), {})).toThrow();
    // a year of days bound from data
    const bound = bindView(
      view([{ ...chart(0), description: { kind: "line", title: "Umsatz", series: [{ label: "Tag", data: { from: ["days"] } }] } }]),
      {
        days: Array.from({ length: 365 }, (_, x) => ({ x, y: x })),
      },
    );
    expect(() => validateBlocks(bound.blocks, "result", ctx)).not.toThrow();
  });

  test("a table's reference column holds Cloud objects and its footer one more row", () => {
    const blocks = validateBlocks([invoices], "result", ctx);
    expect(() => validateBlocks([{ ...invoices, rows: [{ number: "R-4", customer: "Roth", amount: 1 }] }], "result", ctx)).toThrow(
      "blocks_table_cell",
    );
    expect(() => validateBlocks([{ ...invoices, footer: { number: { nested: true } } }], "result", ctx)).toThrow("blocks_table_cell");
    // the sum row has cells only where a column reads one
    expect(() => validateBlocks([{ ...invoices, footer: { number: "Summe", note: "x" } }], "result", ctx)).toThrow("blocks_table_footer");
    // an app names only its own objects: the title it wrote for another app's object never reaches a reader
    expect(JSON.stringify(blocks)).toContain("Bäckerei Roth");
    expect(JSON.stringify(blocks)).not.toContain("Kündigung Müller");
    // the sum row is a result's: a Code page draws its own tables
    expect(() =>
      validateBlocks([{ kind: "Table", title: "T", columns: [{ key: "a", label: "A" }], rows: [], footer: { a: 1 } }], "page", {
        appId: "c",
        appPrefixes: [],
      }),
    ).toThrow("blocks_host");
    const spec = blockDescription(blocks[0] as Extract<(typeof blocks)[number], { kind: "Table" }>, words, "Europe/Berlin");
    expect(spec).toMatchObject({
      rows: [
        { c0: "R-1", c1: "Bäckerei Roth", c2: 120 },
        { c0: "R-2", c1: "Nicht verfügbar", c2: 80 },
        { c0: "R-3", c1: null, c2: 0 },
      ],
      footer: { c0: "Summe", c1: null, c2: 200 },
      // only a titled reference opens; an untitled one may be unreadable for this person or gone
      refs: { "0": { c1: { type: "finance.customer", id: "k1" } } },
    });
    expect(blocksText(blocks, { locale: "de" })).toBe(
      [
        "Rechnungen",
        "Nr. | Kunde | Betrag (EUR)",
        "R-1 | Bäckerei Roth | 120",
        "R-2 | Nicht verfügbar | 80",
        "R-3 | — | 0",
        "Summe | — | 200",
      ].join("\n"),
    );
  });

  test("Cloud drops the titles an app wrote for other apps' objects from its result, in the view and in its data", () => {
    const result = {
      data: { invoices: invoices.rows },
      view: { version: 1, blocks: [{ kind: "Section", title: "S", children: [{ ...invoices, rows: { from: ["invoices"] } }] }, explorer] },
    };
    const stripped = withoutForeignResultReferenceTitles(result, "finance");
    expect(JSON.stringify(stripped)).toContain("Bäckerei Roth");
    expect(JSON.stringify(stripped)).not.toContain("Kündigung Müller");
    // the app's own result object stays as it sent it
    expect(JSON.stringify(result)).toContain("Kündigung Müller");
    // nothing foreign carries a title: the same object comes back
    expect(withoutForeignResultReferenceTitles(stripped, "finance")).toBe(stripped);
  });

  test("the foreign titles go from every place a reference stands: a table's sum row and an explorer's rows", () => {
    const foreign = (name: string) => ({ type: "mail.message", id: name, title: `Kündigung ${name}` });
    const own = { type: "finance.customer", id: "k1", title: "Bäckerei Roth" };
    const footed = { ...invoices, rows: [], footer: { number: "Summe", customer: foreign("footer") } };
    const explored = {
      ...explorer,
      rows: [
        { ...explorer.rows[0], owner: foreign("explorer") },
        { ...explorer.rows[1], owner: own },
      ],
    };
    const raw = withoutForeignResultReferenceTitles({ data: {}, view: { version: 1, blocks: [footed, explored] } }, "finance");
    const checked = validateBlocks([footed, explored], "result", ctx);
    for (const tree of [raw, checked]) {
      expect(JSON.stringify(tree)).not.toContain("Kündigung");
      expect(JSON.stringify(tree)).toContain("Bäckerei Roth");
    }
  });

  test("references are named for the reader when the view is read, never by their id", () => {
    const blocks = validateBlocks([{ kind: "Section", title: "S", children: [invoices] }, explorer], "result", ctx);
    expect(untitledBlockReferences(blocks)).toEqual([
      { type: "contacts.contact", id: "c2" },
      { type: "contacts.contact", id: "c1" },
    ]);
    const named = nameBlockReferences(blocks, new Map([[blockReferenceKey({ type: "contacts.contact", id: "c2" }), "Paul Ostermann"]]));
    expect(untitledBlockReferences(named)).toEqual([{ type: "contacts.contact", id: "c1" }]);
    expect(blocksText(named, { locale: "de" })).toContain("R-2 | Paul Ostermann | 80");
    // the view the reader got stays as it was
    expect(untitledBlockReferences(blocks)).toHaveLength(2);
  });

  test("an explorer binds its rows, keeps every rule of Gustav's explorer and reads as the rows a reader sees first", () => {
    const blocks = validateBlocks(
      bindView(view([{ ...explorer, rows: { from: ["stock"] } }]), { stock: explorer.rows }).blocks,
      "result",
      ctx,
    );
    expect(blocks[0]).toMatchObject({ kind: "Explorer", rows: explorer.rows });
    const broken = (patch: Record<string, unknown>) => {
      try {
        validateBlocks([{ ...explorer, ...patch }], "result", ctx);
      } catch (error) {
        return { message: (error as Error).message, cause: (error as Error).cause };
      }
    };
    expect(broken({ views: [{ id: "bar", label: "B", kind: "bar", x: "product", y: "nope" }] })).toEqual({
      message: "blocks_explorer",
      cause: [{ path: ["views", 0, "y"], message: "Unknown column id; choose an id from columns." }],
    });
    expect(broken({ views: [{ id: "bar", label: "B", kind: "bar", x: "owner", y: "stock" }] })?.message).toBe("blocks_explorer");
    expect(broken({ rows: [{ product: { nested: [] } }] })).toBeDefined();
    expect(() => validateBlocks([explorer], "page", { appId: "c", appPrefixes: [] })).toThrow("blocks_host");
    // the last step first, as the browser starts
    expect(blocksText(blocks, { locale: "de" })).toBe(
      ["Lager", "product | year | Bestand | owner", "A | 2026 | 4 | ", "B | 2026 | 5 | "].join("\n"),
    );
    expect(blocksSummary(blocks)).toBe('Shown: explorer "Lager" (4 rows, 1 charts)');
  });
});
