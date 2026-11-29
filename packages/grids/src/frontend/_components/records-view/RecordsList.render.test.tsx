import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../ssr-test-plugin";
import { field, fields, records } from "../table/database-table.fixture-data";

const { default: RecordsList } = await import("./RecordsList");
const { LocaleProvider } = await import("@k2b/ui");

const renderTable = (props: Partial<Parameters<typeof RecordsList>[0]> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(RecordsList, {
          label: "Aufträge",
          scrollKey: "records-test",
          count: "2 Datensätze",
          phoneCount: "2 Datensätze",
          items: records.slice(0, 2),
          fields,
          baseId: "base",
          fieldsByTable: {},
          relationLabels: {},
          selectedRecordId: null,
          recordHref: (record) => `/app/grids/base/table/table?record=${record.id}`,
          onOpenRecord: () => {},
          // the page's "now" as the server rendered it, so no day reads differently on the day the test runs
          now: "2026-11-28T10:00:00.000Z",
          ...props,
        });
      },
    }),
  );

/** The column heads: a sortable head holds its name in its button. */
const heads = (html: string) =>
  [...html.matchAll(/<th scope="col"[^>]*>(?:<button[^>]*>)?([^<]*)/g)].map((match) => match[1]).filter((name) => name !== "");

describe("a table's records, ported from the mockup", () => {
  test("one column per visible field in order, amounts and dates intact, each row opens its record", () => {
    const html = renderTable();
    expect(heads(html)).toEqual(fields.map((each) => each.name));
    // in the reader's language (#4374): German grouping and the currency's sign; a day of this year with its weekday
    expect(html).toMatch(/12\.400,00\s€/);
    // the due day of an open order in words while it is past, in red (mockup: "seit 2 Tagen")
    expect(html).toMatch(/class="[^"]*gr-overdue[^"]*">seit 14 Tagen</);
    expect(html).toContain("2026-12-01");
    expect(html).toContain('href="/app/grids/base/table/table?record=record-0"');
    // amounts stand at the end of their column
    expect(html).toMatch(/<th scope="col" class="gr-num[^"]*"[^>]*>Betrag/);
    // the cells draw only the port's own classes (styles/records.port.css) and the icons' and faces' of @k2b/ui
    expect(html).not.toMatch(/\bclass="(?!gr-|k2-|ti )[^"]*"/);
  });

  test("a saved view's columns decide which fields show, their labels and order", () => {
    const html = renderTable({
      viewColumns: [
        { fieldId: "date", label: "Termin" },
        { fieldId: "text" },
        { kind: "computed", id: "c1", label: "Summe", expression: "1 + 1" },
      ],
    });
    expect(heads(html)).toEqual(["Termin", "Auftrag", "Summe"]);
  });

  test("lookups take the type of the field they show", () => {
    const lookup = field({
      id: "lookup",
      name: "Due",
      type: "lookup",
      config: { __lookupTarget: { fieldId: "target", name: "Due", type: "date", config: {} } },
    });
    const html = renderTable({ fields: [lookup], items: [{ ...records[0]!, data: { lookup: "2026-11-14" } }] });
    expect(html).toContain("Sa., 14.11.");
  });

  test("the open record is tinted, the sort shows in its head, and a selection adds the box column", () => {
    const html = renderTable({
      selectedRecordId: "record-1",
      sort: [{ fieldId: "date", direction: "desc" }],
      onSort: () => {},
      bulkSelection: { selectedIds: new Set(["record-0"]), onToggleRecord: () => {}, onToggleVisible: () => {} },
    });
    expect(html).toContain('aria-sort="descending"');
    expect(html).toMatch(/type="checkbox"/);
    expect(html).toContain("Alle Datensätze");
  });

  test("no records: the empty state stands in place of the table", () => {
    const html = renderTable({ items: [], empty: { icon: "table", text: "Noch keine Datensätze." } });
    expect(html).toContain("Noch keine Datensätze.");
  });
});
