import { describe, expect, test } from "bun:test";
import type { Table } from "../../../engine/model";
import { viewTable } from "../record-values";
import { pageQueryOf, tableQuery } from "./query";

// The list query of a table, declared from its fields: what the address says is what the page asks the base for.

const table: Table = {
  name: "teile",
  label: "Teile",
  fields: [
    { name: "sorte", type: "select", options: ["Schlauch, 28 Zoll", "Mantel", "100 % Gummi"] },
    // a field whose name the page keeps for itself ("art" is the kind of the view) sorts and groups, but filters not
    { name: "art", type: "select", options: ["Rad", "Teil"] },
    { name: "preis", type: "money", currency: "EUR" },
    { name: "lieferung_erwartet", type: "date" },
  ],
  rules: {},
};
const shown = viewTable(table, [table], 1, true);

describe("tableQuery", () => {
  test("an option with a comma or a percent sign keeps its place in the address and reaches the base as it is", () => {
    const query = tableQuery("b", shown, "de");
    const state = query.parse(new URLSearchParams({ sorte: "Schlauch%2C 28 Zoll,100 %25 Gummi" })).state;
    const roundTrip = query.parse(query.serialize(state)).state;
    expect(pageQueryOf(shown, roundTrip).filters).toEqual([{ field: "sorte", in: ["Schlauch, 28 Zoll", "100 % Gummi"] }]);
  });

  test("identifiers become address names with '-', numbers are asked scaled, days end with their day", () => {
    const query = tableQuery("b", shown, "de");
    const state = query.parse(
      new URLSearchParams("preis=10..24.9&lieferung-erwartet=2026-11-01..2026-11-30&sort=lieferung-erwartet.desc"),
    ).state;
    expect(pageQueryOf(shown, state)).toEqual({
      filters: [
        { field: "preis", min: 1000, max: 2490 },
        { field: "lieferung_erwartet", min: "2026-11-01", max: "2026-11-30" },
      ],
      sort: { field: "lieferung_erwartet", direction: "desc" },
    });
  });

  test("a table has no order of its own: without a chosen one, the newest record comes first by its id", () => {
    const state = tableQuery("b", shown, "de").parse(new URLSearchParams()).state;
    expect(pageQueryOf(shown, state).sort).toEqual({ field: "id", direction: "desc" });
  });

  test("an address that names an order keeps it: the oldest made first stays the oldest made first", () => {
    const parsed = tableQuery("b", shown, "de").parse(new URLSearchParams("sort=created-at.asc"));
    expect([pageQueryOf(shown, parsed.state).sort, parsed.issues]).toEqual([{ field: "created_at", direction: "asc" }, []]);
  });

  test("a kind of view without groups declares none", () => {
    expect(tableQuery("b", shown, "de", {}, { groups: false }).parse(new URLSearchParams("group=sorte")).state.group).toBeUndefined();
    expect(tableQuery("b", shown, "de").parse(new URLSearchParams("group=sorte")).state.group).toBe("sorte");
  });

  test("a page without a search field takes no search from the address", () => {
    const searching = viewTable({ ...table, rules: { search: ["sorte"] } }, [table], 1, true);
    const address = new URLSearchParams("q=Mantel");
    expect(tableQuery("b", searching, "de").parse(address).state.search).toBe("Mantel");
    const hidden = tableQuery("b", searching, "de", {}, { search: false }).parse(address).state;
    expect(hidden.search).toBeFalsy();
    expect(pageQueryOf(searching, hidden).search).toBeUndefined();
  });

  test("a field named like a page parameter is no filter, and the address's kind of view stays the page's", () => {
    const parsed = tableQuery("b", shown, "de").parse(new URLSearchParams("art=kacheln&group=art"));
    expect([parsed.state.filters, parsed.state.group, parsed.issues]).toEqual([{}, "art", []]);
  });
});
