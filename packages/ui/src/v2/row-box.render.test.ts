import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A row box renders on the server as it renders first in the browser: its columns' head, one box per row with a cell
// per column and each cell's state, the hidden names of its cells, and the rule of its own columns and floors.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-row-box-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { RowBox } = await import("./index");
type Line = { text: string; amount: string };
type Props = Parameters<typeof RowBox<Line>>[0];
const columns: Props["columns"] = [
  { label: "Beschreibung", text: true, cell: (row) => row.text },
  { label: "Menge", width: 64, align: "end", text: true, state: (row) => (row.amount ? undefined : "missing"), cell: (row) => row.amount },
  { label: "Summe", width: 72, align: "end", text: true, derived: true, state: () => "locked", cell: (row) => row.amount || "–" },
];
const markup = (props: Partial<Props>) =>
  renderToString(() =>
    createComponent(RowBox<Line>, {
      label: "Positionen",
      rowName: "Position",
      columns,
      rows: [
        { text: "Regal", amount: "2" },
        { text: "Bank", amount: "" },
      ],
      onAdd: () => {},
      onRemove: () => {},
      onMove: () => {},
      ...props,
    }),
  );

test("the server renders the head, a box per row with its cells, and each state on its cell", () => {
  const html = markup({});
  expect(html).toContain('role="group" aria-label="Positionen"');
  expect(html).toContain('class="k2-rowbox-head" aria-hidden="true"');
  expect(html.match(/class="k2-rowbox-row"/g)?.length).toBe(2);
  expect(html.match(/class="k2-rowbox-box"/g)?.length).toBe(2);
  expect(html.match(/class="k2-rowbox-c"/g)?.length).toBe(6);
  expect(html.indexOf('aria-label="Position 1"')).toBeLessThan(html.indexOf('aria-label="Position 2"'));
  // states only on cells: one missing amount, a locked sum in each row
  expect(html.match(/data-state="missing"/g)?.length).toBe(1);
  expect(html.match(/data-state="locked"/g)?.length).toBe(2);
  expect(html).not.toMatch(/class="k2-rowbox-(row|box)"[^>]*data-state/);
  // each cell's name in one text: its column and its row
  expect(html).toContain("Menge, Position 2");
  // a grip and a menu per row, and the add button under the rows
  expect(html.match(/class="k2-rowbox-lead"/g)?.length).toBe(2);
  expect(html.match(/class="k2-rowbox-tail"/g)?.length).toBe(2);
  expect(html).toContain('class="k2-rowbox-add"');
});

test("the server writes the editor's own columns and the widths where its rows stack", () => {
  const html = markup({});
  const rule = html.match(/<style[^>]*>([^<]*)<\/style>/)?.[1] ?? "";
  // grip, the first column taking the rest, the others at their least width, the menu
  expect(rule).toContain("grid-template-columns: 28px minmax(140px, 1fr) minmax(64px, max-content) minmax(72px, max-content) 32px");
  // on the phone the columns grow by 16 / 14 with their type: 140 → 160, 64 → 74, 72 → 83
  expect(rule).toContain("grid-template-columns: 28px minmax(160px, 1fr) minmax(74px, max-content) minmax(83px, max-content) 32px");
  // floors below 140 + 64 + 72 + 28 + 32 = 336 px, on the phone below the rounded tracks 160 + 74 + 83 + 28 + 32 =
  // 377 px (not the rounded sum, 376, where the tracks would not fit)
  expect(rule).toContain("not (min-width: 336px)");
  expect(rule).toContain("not (min-width: 377px)");
  expect(rule).not.toContain("not (min-width: 376px)");
  // without the grip and the derived sum below 64 + 72 + 28 = 164 px; one field left, so no third floor
  expect(rule).toContain("not (min-width: 164px)");
  expect(rule).toContain("k2-rowbox-stacked k2-rowbox-narrow");
  expect(rule.match(/@container/g)?.length).toBe(3);
  // a style's text is no markup: nothing in it is written as an entity
  expect(rule).not.toContain("&");
});

test("the server renders the empty editor with its sentence and the add action, without a head", () => {
  const html = markup({ rows: [], empty: "Noch keine Position." });
  expect(html).toContain("Noch keine Position.");
  expect(html).not.toContain("k2-rowbox-head");
  expect(html).not.toContain('class="k2-rowbox-row"');
  expect(html).not.toContain('class="k2-rowbox-add"');
});
