import { describe, expect, test } from "bun:test";
import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import type { Table } from "../../../engine/model";
import { codeOf } from "../table/query";
import { canonical, configOf, defaultDisplay, displayIssue, displayOf, viewQuery } from "./view-model";
import { entryOf, legendOf, type RecordsContext, tileOf, valueText } from "./view-records";

/** "Ersatzteile" of a workshop with every kind of field a view reads. Invented data. */
const parts: Table = {
  name: "ersatzteile",
  label: "Ersatzteile",
  record: "Ersatzteil",
  fields: [
    { name: "name", label: "Name", type: "text" },
    { name: "art_nr", label: "Art.-Nr.", type: "text" },
    { name: "foto", label: "Foto", type: "file" },
    { name: "bestand", label: "Bestand", type: "integer" },
    { name: "preis", label: "Preis", type: "money", currency: "EUR" },
    {
      name: "lagerort",
      label: "Lagerort",
      type: "select",
      options: ["Regal A", "Regal B", "Keller, hinten"],
      // pairs: an object key stays ASCII (the ascii-identifiers rule)
      colors: Object.fromEntries<CapabilityResourceColor>([
        ["Regal B", "emerald"],
        ["Keller, hinten", "amber"],
      ]),
    },
    { name: "lieferung", label: "Lieferung", type: "date" },
    { name: "annahme", label: "Annahme", type: "date", time: true },
    { name: "monteur", label: "Monteur", type: "person" },
    { name: "bestellt", label: "Bestellt", type: "boolean" },
    { name: "notiz", label: "Notiz", type: "longtext" },
  ],
  rules: { search: ["name"] },
};

describe("a table's list query", () => {
  test("a stored view reads with the table's own list query, the same address contract as the table page", () => {
    const query = "lagerort=Regal%20B,Keller%252C%20hinten&preis=10..25.5&lieferung=2026-12-01..2026-12-07&sort=name.asc";
    expect(canonical(parts, query).issues).toEqual([]);
    expect(viewQuery(parts, { query })).toEqual({
      filters: [
        { field: "preis", min: 1000, max: 2550 },
        { field: "lagerort", in: ["Regal B", "Keller, hinten"] },
        { field: "lieferung", min: "2026-12-01", max: "2026-12-07" },
      ],
      sort: { field: "name", direction: "asc" },
    });
  });

  test("a view holds no full-text search: its pages show no search field, and a search never filters out of sight", () => {
    // the table has a search (`rules.search`), the view's list query still reads no `q`
    const { text, state } = canonical(parts, "lagerort=Regal%20B&q=Kette&sort=name.asc");
    expect(state.search).toBeUndefined();
    expect(text).toBe("lagerort=Regal+B&sort=name.asc");
    expect(viewQuery(parts, { query: "q=Kette" })).toEqual({ sort: { field: "id", direction: "desc" } });
  });

  test("a stored query keeps only what still fits the table, in one canonical text", () => {
    const shrunk: Table = { ...parts, fields: parts.fields.filter((f) => f.name !== "lagerort") };
    expect(canonical(shrunk, "lagerort=Regal%20A&sort=name.asc&view=3").text).toBe("sort=name.asc");
    expect(configOf(shrunk, { query: "lagerort=Regal%20A", columns: ["name", "lagerort"] })).toEqual({ columns: ["name"] });
    expect(codeOf("art_nr")).toBe("art-nr");
  });
});

describe("a table's display", () => {
  test("starts with the first fields that fit each place", () => {
    expect(defaultDisplay(parts)).toEqual({
      title: "name",
      facts: [],
      tiles: { picture: "foto", fields: ["art_nr", "bestand", "preis"], choice: "lagerort", sum: null },
      calendar: { start: "lieferung", end: null, color: "lagerort" },
    });
  });

  test("drops what a schema change took away and refuses a field of the wrong kind", () => {
    const stored = {
      title: "gone",
      facts: ["bestand", "bestand", "foto"],
      tiles: { picture: "name", fields: ["art_nr"], choice: "lagerort", sum: null },
      calendar: { start: "lieferung", end: "annahme", color: "bestand" },
    };
    expect(displayOf(parts, stored)).toEqual({
      title: null,
      facts: ["bestand"],
      tiles: { picture: null, fields: ["art_nr"], choice: "lagerort", sum: null },
      calendar: { start: "lieferung", end: "annahme", color: null },
    });
    const good = defaultDisplay(parts);
    expect(displayIssue(parts, good)).toBeNull();
    expect(displayIssue(parts, { ...good, title: "bestand" })).toContain("title");
    expect(displayIssue(parts, { ...good, facts: ["name", "name"] })).toContain("twice");
    expect(displayIssue(parts, { ...good, calendar: { start: null, end: "lieferung", color: null } })).toContain("needs calendar.start");
  });
});

/** Values as a reader sees them: the narrow and the fixed spaces of number formats as plain spaces. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[\u00a0\u202f]/g, " "));

describe("records as tiles and calendar entries", () => {
  const ctx: RecordsContext = {
    baseId: "00000000-0000-4000-8000-000000000001",
    table: parts,
    display: { ...defaultDisplay(parts), calendar: { start: "annahme", end: null, color: "lagerort" } },
    locale: "de",
    titles: {},
    people: { "account:1": { name: "Jonas Berg" } },
  };
  const row = {
    id: 7,
    revision: 3,
    name: "Bremsbelag Shimano B01S",
    art_nr: "SH-B01S",
    foto: null,
    bestand: 0,
    preis: 2490,
    lagerort: "Regal B",
    annahme: "2026-12-03T09:00:00Z",
    monteur: "account:1",
  };

  test("a tile shows title, the first field quiet, two at its foot and the choice on its picture in its option's colour", () => {
    expect(plain(tileOf(row, ctx))).toEqual({
      id: "7",
      href: "/app/grids/00000000-0000-4000-8000-000000000001/ersatzteile/7",
      title: "Bremsbelag Shimano B01S",
      meta: { text: "SH-B01S", mono: true },
      foot: [{ text: "0", tone: "bad" }, { text: "24,90 €" }],
      picture: null,
      choice: { label: "Regal B", color: "emerald" },
    });
    // a plain option's chip carries no colour: it stays grey
    expect(tileOf({ ...row, lagerort: "Regal A" }, ctx).choice).toEqual({ label: "Regal A" });
    expect(tileOf({ id: 8 }, ctx).title).toBe("#8");
  });

  test("an entry begins at its date, takes its option's own colour and is a point in time without an end", () => {
    expect(entryOf(row, ctx)).toEqual({
      id: "7",
      title: "Bremsbelag Shimano B01S",
      meta: "SH-B01S · 0",
      // the option's own colour (emerald), not a colour by its place among the options
      color: "#047857",
      tone: "emerald",
      // and what that colour stands for, in words
      category: "Regal B",
      start: "2026-12-03T09:00:00Z",
      revision: 3,
      href: "/app/grids/00000000-0000-4000-8000-000000000001/ersatzteile/7",
    });
    expect(entryOf({ ...row, annahme: null }, ctx)).toBeNull();
    const day = entryOf({ ...row, lieferung: "2026-12-04" }, { ...ctx, display: defaultDisplay(parts) });
    expect(day?.allDay).toBe(true);
    expect(legendOf(ctx)).toEqual([
      { label: "Regal A", color: "#71717a" },
      { label: "Regal B", color: "#047857", tone: "emerald" },
      { label: "Keller, hinten", color: "#b45309", tone: "amber" },
    ]);
    // an option without a colour is grey
    expect(entryOf({ ...row, lagerort: "Regal A" }, ctx)?.color).toBe("#71717a");
    // the further fields that name the category already are not repeated; a record without one says nothing
    const named = { ...ctx, display: { ...ctx.display, tiles: { ...ctx.display.tiles, fields: ["lagerort"] } } };
    expect(entryOf(row, named)).toMatchObject({ meta: "Regal B" });
    expect(entryOf(row, named)).not.toHaveProperty("category");
    expect(entryOf({ ...row, lagerort: null }, ctx)).not.toHaveProperty("category");
  });

  test("values read in the page's language", () => {
    const field = (name: string) => parts.fields.find((f) => f.name === name)!;
    expect(plain(valueText(field("preis"), -125, ctx))).toBe("-1,25 €");
    expect(valueText(field("bestand"), 12345, ctx)).toBe("12.345");
    expect(valueText(field("lieferung"), "2026-12-04", ctx)).toBe("04.12.2026");
    expect(valueText(field("monteur"), "account:1", ctx)).toBe("Jonas Berg");
    expect(valueText(field("notiz"), "", ctx)).toBe("");
  });
});

describe("a board's column sum", () => {
  test("is none by default, sums a number, money or sum field, and no other", () => {
    expect(defaultDisplay(parts).tiles.sum).toBeNull();
    expect(displayOf(parts, { tiles: { sum: "preis" } }).tiles.sum).toBe("preis");
    expect(displayOf(parts, { tiles: { sum: "name" } }).tiles.sum).toBeNull();
    const display = defaultDisplay(parts);
    expect(displayIssue(parts, { ...display, tiles: { ...display.tiles, sum: "bestand" } })).toBeNull();
    expect(displayIssue(parts, { ...display, tiles: { ...display.tiles, sum: "lagerort" } })).toContain("tiles.sum");
  });
});

describe("a reference as a record's title", () => {
  const loans: Table = {
    name: "ausleihen",
    label: "Ausleihen",
    record: "Ausleihe",
    fields: [
      { name: "gegenstand", label: "Gegenstand", type: "reference", table: "gegenstaende" },
      { name: "von", label: "Von", type: "date" },
    ],
    rules: {},
  };
  const ctx: RecordsContext = {
    baseId: "00000000-0000-4000-8000-000000000001",
    table: loans,
    display: defaultDisplay(loans),
    locale: "de",
    titles: { gegenstand: { "5": "Akkuschrauber" } },
    people: {},
  };

  test("is a title the display may choose, and the default of a table without a text or running number", () => {
    expect(ctx.display.title).toBe("gegenstand");
    expect(displayIssue(loans, ctx.display)).toBeNull();
    expect(displayIssue(loans, { ...ctx.display, title: "von" })).toBe("title names no fitting field: von");
    // a text or running number stays the default where the table has one, also after a reference
    const named: Table = { ...loans, fields: [...loans.fields, { name: "notiz", label: "Notiz", type: "text" }] };
    expect(defaultDisplay(named).title).toBe("notiz");
    expect(displayOf(named, { title: "gegenstand" }).title).toBe("gegenstand");
  });

  test("names entries and tiles by the referenced record's title, and by their own number when it is unknown", () => {
    const row = { id: 7, gegenstand: 5, von: "2026-12-03" };
    expect(entryOf(row, ctx)?.title).toBe("Akkuschrauber");
    expect(tileOf(row, ctx).title).toBe("Akkuschrauber");
    // unreadable or missing: the record's own number, never the referenced record's
    expect(entryOf({ ...row, gegenstand: 6 }, ctx)?.title).toBe("#7");
    expect(tileOf({ ...row, gegenstand: null }, ctx).title).toBe("#7");
  });
});
