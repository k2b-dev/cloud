import { inventorySummary, inventoryTexts } from "./inventar-texts";
import { inventoryReadme, inventorySource } from "./inventory-source";
import type { BaseTemplate } from "./model";

export function inventoryTemplate(locale: string): BaseTemplate {
  const t = inventoryTexts(locale);
  return {
    id: "inventar",
    code: { entry: "code.ts", files: { "code.ts": inventorySource(locale), "README.md": inventoryReadme(locale) } },
    sign: inventorySummary(locale).sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "gegenstaende",
          label: t.items,
          record: t.item,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "foto", label: t.photo, type: "file" },
            { name: "kategorie", label: t.category, type: "select", options: [t.equipment, t.tools, t.furniture] },
            { name: "standort", label: t.location, type: "text", maxLength: 200 },
          ],
          rules: { search: ["name", "standort"] },
        },
        {
          name: "bewegungen",
          label: t.movements,
          record: t.movement,
          fields: [
            { name: "gegenstand", label: t.item, type: "reference", table: "gegenstaende", required: true },
            { name: "datum", label: t.date, type: "date", required: true },
            { name: "von_standort", label: t.fromLocation, type: "text", maxLength: 200 },
            { name: "nach_standort", label: t.toLocation, type: "text", maxLength: 200, required: true },
            { name: "person", label: t.person, type: "person" },
            { name: "notiz", label: t.note, type: "longtext" },
          ],
          rules: {},
        },
        {
          name: "ausleihen",
          label: t.loans,
          record: t.loan,
          fields: [
            { name: "gegenstand", label: t.item, type: "reference", table: "gegenstaende", required: true },
            { name: "person", label: t.person, type: "person" },
            { name: "von", label: t.from, type: "date", required: true },
            { name: "bis", label: t.until, type: "date", required: true },
            { name: "zurueck_am", label: t.returned, type: "date" },
          ],
          rules: {
            checks: [{ name: "zeitraum", when: { op: "gte", args: [{ ref: "bis" }, { ref: "von" }] }, message: t.datesRule }],
            unique: [{ name: "offene_ausleihe", fields: ["gegenstand"], when: { op: "empty", ref: "zurueck_am" }, message: t.uniqueRule }],
          },
        },
      ],
    },
    displays: [
      {
        table: "gegenstaende",
        value: {
          title: "name",
          facts: ["kategorie", "standort"],
          tiles: { picture: "foto", fields: ["standort"], choice: "kategorie", sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "ausleihen",
        value: {
          title: null,
          facts: ["gegenstand", "person", "zurueck_am"],
          tiles: { picture: null, fields: ["gegenstand", "person", "bis"], choice: null, sum: null },
          calendar: { start: "von", end: "bis", color: null },
        },
      },
    ],
    views: [
      { table: "gegenstaende", name: t.tiles, kind: "tiles", config: {} },
      { table: "gegenstaende", name: t.all, kind: "table", config: { columns: ["name", "foto", "kategorie", "standort"] } },
      { table: "ausleihen", name: t.calendar, kind: "calendar", config: {} },
    ],
    examples: [
      { key: "item1", table: "gegenstaende", values: { name: t.exampleItem1, kategorie: t.equipment, standort: t.office } },
      { key: "item2", table: "gegenstaende", values: { name: t.exampleItem2, kategorie: t.tools, standort: t.workshop } },
      { key: "item3", table: "gegenstaende", values: { name: t.exampleItem3, kategorie: t.furniture, standort: t.storage } },
      {
        key: "move1",
        table: "bewegungen",
        values: {
          gegenstand: { record: "item1" },
          datum: "2026-12-01",
          von_standort: t.storage,
          nach_standort: t.office,
          notiz: t.exampleNote,
        },
      },
      {
        key: "move2",
        table: "bewegungen",
        values: {
          gegenstand: { record: "item2" },
          datum: "2026-12-02",
          von_standort: t.storage,
          nach_standort: t.workshop,
          notiz: t.exampleNote,
        },
      },
      {
        key: "loan1",
        table: "ausleihen",
        values: { gegenstand: { record: "item1" }, von: "2026-12-01", bis: "2026-12-02", zurueck_am: "2026-12-02" },
      },
      { key: "loan2", table: "ausleihen", values: { gegenstand: { record: "item1" }, von: "2026-12-07", bis: "2026-12-09" } },
      { key: "loan3", table: "ausleihen", values: { gegenstand: { record: "item2" }, von: "2026-12-08", bis: "2026-12-10" } },
    ],
  };
}
