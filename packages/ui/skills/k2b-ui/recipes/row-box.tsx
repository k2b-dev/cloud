// Recipe: an editor for rows of several fields (the positions of an offer). Each row is ONE box in field height; quiet
// vertical lines part the fields inside it, and space, never a line, parts the rows. A state (filled by AI, missing,
// wrong, locked, focus) stands on its cell, never on the box. The editor follows the width of its column, not the window.
// k2b-ui gap: v2 has no such part (#5197; it comes beside ListEditor, #5059 item 16), so this is a port recipe: the
// drawing stands in a Canvas, the controls in its cells are the real `Input` and `Select`. Replace it by the part then.

import { isComposingKey } from "@k2b/stdlib/browser";
import {
  Bar,
  Button,
  Canvas,
  Empty,
  Facts,
  Input,
  Menu,
  Nav,
  Pane,
  RecordHead,
  Section,
  Select,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import { createStore, produce, unwrap } from "solid-js/store";
import { Dynamic } from "solid-js/web";

type Field = "text" | "quantity" | "unit" | "price";
type Position = Record<Field, string> & { tax: string; ai?: readonly Field[] };

const positions: Position[] = [
  { text: "Garderobe, Eiche geölt, 180 × 40 cm", quantity: "1", unit: "Stück", price: "980,00", tax: "19 %" },
  { text: "Sitzbank mit Klappe", quantity: "1", unit: "Stück", price: "260,00", tax: "19 %", ai: ["text", "price"] },
  { text: "Wandhaken, Messing", quantity: "", unit: "Stück", price: "14,50", tax: "19 %" },
  { text: "Montage vor Ort", quantity: "3,5", unit: "Std.", price: "58,OO", tax: "19 %" },
];
const longPositions: Position[] = [
  {
    text: "Garderobe, Eiche geölt, 180 × 40 cm, mit zwölf Haken, Hutablage und einem Spiegel in der Mitte. Die Kanten sind gerundet, die Rückwand ist belüftet, und alle Beschläge lassen sich ohne Werkzeug nachstellen.",
    quantity: "1",
    unit: "Stück",
    price: "980,00",
    tax: "19 %",
  },
  {
    text: "Montage vor Ort, einschließlich Anfahrt, Schutz der Böden und Abtransport der Verpackung",
    quantity: "3,5",
    unit: "Std.",
    price: "58,00",
    tax: "19 %",
  },
];

const euro = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A number as a person writes it ("1.460,00"); `undefined` where it is none. */
const number = (text: string) => {
  const value = text.trim().replaceAll(".", "").replace(",", ".");
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
};
const net = (row: Position) => {
  const quantity = number(row.quantity);
  const price = number(row.price);
  return quantity === undefined || price === undefined ? undefined : Math.round(quantity * price * 100) / 100;
};
const money = (value: number | undefined) => (value === undefined ? "–" : euro.format(value));
const gross = (row: Position) => {
  const value = net(row);
  return value === undefined ? undefined : Math.round(value * 119) / 100;
};
/** What a person typed that is no number: it names the row's sentence under its box. */
const wrong = (row: Position, field: "quantity" | "price") => row[field] !== "" && number(row[field]) === undefined;
const missing = (row: Position, field: Field) => row.text !== "" && row[field] === "";
const article = { quantity: "Die Menge", price: "Der Preis" };
/** What is the matter with a cell, in words of its own. */
const problem = (row: Position, field: "quantity" | "price") =>
  wrong(row, field) ? `${article[field]} „${row[field]}“ ist keine Zahl.` : missing(row, field) ? `${article[field]} fehlt.` : undefined;

// The pattern's own CSS, as approved, on the v2 tokens alone: a mockup copies this block and marks the editor
// data-v2="RowBox". `.zk` draws the columns, `--zk-box` names the columns the box spans.
const pattern = `
.zk, .zk * { box-sizing: border-box; }
.zk { --zk-r: calc(var(--k2-r-control) - 1px); --zk-gap: 8px; --zk-sep: var(--k2-line); --zk-h: var(--k2-h-control); --zk-pad: calc((var(--zk-h) - 22px) / 2); display: grid; row-gap: var(--zk-gap); min-width: 0; }
.zk-head, .zk-row { display: grid; grid-template-columns: subgrid; grid-column: 1 / -1; min-width: 0; }
.zk-head { align-items: end; min-height: 20px; margin-bottom: -2px; font: var(--k2-t-meta); font-weight: 500; color: var(--k2-subtle); }
/* 1 px of the box + 8 px of the cell: a column head stands over its value */
.zk-head > span { padding: 0 9px; white-space: nowrap; }
.zk-head > .r, .zk-c.r { text-align: end; font-variant-numeric: tabular-nums; }
.zk-row { position: relative; row-gap: 6px; align-items: start; }
.zk-row:has(> .zk-msg) { padding-bottom: 4px; }
.zk-lead, .zk-tail { align-self: start; margin-top: 4px; }
.zk-box { grid-column: var(--zk-box, 1 / -1); display: grid; grid-template-columns: subgrid; min-width: 0; min-height: var(--zk-h); border: 1px solid var(--k2-line-control); border-radius: var(--k2-r-control); background: var(--k2-surface); overflow: hidden; }
.zk-c { position: relative; display: block; justify-self: stretch; align-self: stretch; min-width: 0; min-height: calc(var(--zk-h) - 2px); padding: var(--zk-pad) 8px; font: var(--k2-t-row); line-height: 20px; color: var(--k2-text); overflow-wrap: anywhere; cursor: text; }
.zk-c + .zk-c { border-inline-start: 1px solid var(--zk-sep); }
.zk-c.num { white-space: nowrap; }
.zk-c:has(> :is(input, select, textarea)) { padding: 0; }
.zk-c > :is(input, select, textarea) { display: block; width: 100%; min-width: 0; height: calc(var(--zk-h) - 2px); margin: 0; padding: 0 8px; border: 0; border-radius: 0; background: transparent; font: inherit; color: inherit; text-align: inherit; outline: 0; box-shadow: none; }
/* one text line high, so its text stands on the baseline of a textarea and of plain text in the row */
.zk-c > input { height: 20px; margin-block: var(--zk-pad); line-height: 20px; }
.zk-c > textarea { height: auto; min-height: calc(var(--zk-h) - 2px); padding: var(--zk-pad) 8px; line-height: 20px; resize: none; field-sizing: content; }
.zk-c > select { appearance: none; padding-right: 26px; text-overflow: ellipsis; cursor: pointer; background: no-repeat right 8px center / 14px url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2371717a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E"); }
.zk-c .ph, .zk-c > :is(input, textarea)::placeholder { color: var(--k2-subtle); opacity: 1; }
.zk-c b { font-weight: 500; }
@media not all and (min-width: 768px) {
  .zk { --zk-h: 44px; }
  .zk-c, .zk-c > :is(input, select, textarea) { font-size: 16px; }
}
/* states: always on the cell */
.zk-c[data-src="ai"] { background: var(--k2-ai-tint); }
.zk-c[data-need] { background: var(--k2-warn-tint); box-shadow: inset 0 0 0 1px var(--k2-warn-dot); }
.zk-c[data-invalid] { box-shadow: inset 0 0 0 1px var(--k2-bad); }
.zk-c[data-locked] { background: var(--k2-n100); color: var(--k2-subtle); cursor: default; }
.zk-c[data-locked] > select { background-image: none; padding-right: 8px; cursor: default; }
.zk-c:focus-visible, .zk-c:focus-within, .zk-c[data-focus] { outline: 2px solid var(--k2-blue); outline-offset: -2px; z-index: 1; }
.zk-c:is(:focus-visible, :focus-within, [data-focus]) + .zk-c { border-inline-start-color: transparent; }
/* corners: a cell at a corner of the box carries the box's inner radius there, or the box cuts its outline */
.zk-box > .zk-c:first-child { border-start-start-radius: var(--zk-r); border-end-start-radius: var(--zk-r); }
.zk-box > .zk-c:last-child { border-start-end-radius: var(--zk-r); border-end-end-radius: var(--zk-r); }
/* a sentence or a choice for the row: under its box, nearer to it than to the next row */
.zk-msg { grid-column: var(--zk-box, 1 / -1); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 16px; min-width: 0; padding: 0 9px; font: var(--k2-t-meta); color: var(--k2-text-2); }
.zk-msg[data-tone="bad"] { color: var(--k2-bad); }
.zk-msg[data-tone="warn"] { color: var(--k2-warn-ink); }
/* floors: the first cell (the long text) over the whole width, the others below it, each with its label */
.zk-box[data-floors] { grid-template-columns: var(--zk-floor-cols, repeat(auto-fit, minmax(0, 1fr))); }
.zk-box[data-floors] > .zk-c:first-child { grid-column: 1 / -1; border-radius: var(--zk-r) var(--zk-r) 0 0; border-bottom: 1px solid var(--zk-sep); }
.zk-box[data-floors] > .zk-c:nth-child(2) { border-inline-start-width: 0; border-end-start-radius: var(--zk-r); }
.zk-box[data-floors] > .zk-c[data-l] .ph.same { visibility: hidden; }
.zk-box[data-floors] > .zk-c:last-child { border-start-end-radius: 0; border-end-end-radius: var(--zk-r); }
.zk-box[data-floors] > .zk-c:nth-child(n+2) { padding-top: 5px; padding-bottom: 5px; }
.zk-box[data-floors] > .zk-c:nth-child(n+2) > input { margin-block: 0; }
.zk-box[data-floors] > .zk-c[data-l]:nth-child(n+2)::before { content: attr(data-l); display: block; font: var(--k2-t-meta); line-height: 16px; color: var(--k2-subtle); white-space: nowrap; }
`;

// Two floors: the text over the full width, the other fields below it with their labels.
const floors = `
  .positions .zk, .positions .zk[data-long] { --zk-gap: 12px; --zk-box: 2 / -1; grid-template-columns: 28px minmax(0, 1fr); }
  .positions .zk .zk-head { display: none; }
  .positions .zk .zk-box, .positions .zk .zk-box[data-floors] { grid-template-columns: 52px 84px minmax(0, 1fr) 56px minmax(0, 1fr) minmax(0, 1fr); }
  .positions .zk .zk-box > .zk-c:first-child { grid-column: 1 / -1; border-radius: var(--zk-r) var(--zk-r) 0 0; border-bottom: 1px solid var(--zk-sep); }
  .positions .zk .zk-box > .zk-c:nth-child(2) { border-inline-start-width: 0; border-end-start-radius: var(--zk-r); }
  .positions .zk .zk-box > .zk-c:last-child { border-start-end-radius: 0; border-end-end-radius: var(--zk-r); }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2) { padding: 5px 6px; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2):has(input, button) { padding: 5px 0; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c[data-l]:nth-child(n+2)::before { content: attr(data-l); display: block; font: var(--k2-t-meta); line-height: 16px; color: var(--k2-subtle); white-space: nowrap; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2):has(input, button)::before { padding-inline: 6px; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2) :is(span:has(> input), button, input:not(:where([aria-hidden]))) { min-height: 20px; height: 20px; padding-block: 0; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2) :is(button, input:not(:where([aria-hidden]))) { padding: 0 6px; }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c:nth-child(n+2) input::placeholder { color: transparent; }
  /* the row's menu stands in the box, top right; the text keeps its room */
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c textarea { padding-inline-end: 40px; }
  .positions .zk .zk-tail { position: absolute; z-index: 2; top: 0; inset-inline-end: 4px; }
`;

// This editor's own arrangement: its columns, the floors of a narrow column (container query), and the v2 controls that
// fill their cell without a frame of their own.
// The switch to floors follows from the columns' own minimums: 28 + 140 + 56 + 76 + 84 + 56 + 80 + 84 + 32 = 636 px, so
// the table starts at 641. An editor with fewer columns adds up its own and switches there.
const arrangement = `
.positions { container: zk / inline-size; padding: 0 var(--k2-edge) 16px; }
.positions .zk { --zk-box: 2 / -2; grid-template-columns: 28px minmax(140px, 1fr) minmax(56px, max-content) minmax(76px, max-content) minmax(84px, max-content) minmax(56px, max-content) minmax(80px, max-content) minmax(84px, max-content) 32px; }
.positions .zk-lead { display: grid; place-items: center; width: 20px; height: 28px; color: var(--k2-subtle); cursor: grab; }
.positions .zk-tail { display: grid; place-items: center; justify-self: end; height: var(--zk-h); margin: 0; }
.positions .add { padding-block-start: 4px; padding-inline-start: 28px; }
/* Empty brings the edge of its place itself */
.positions .none { margin-inline: calc(-1 * var(--k2-edge)); }
.positions .said { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
/* a control of v2 in a cell: the cell is its frame, so it takes the cell's width and never widens its column */
.positions .zk .zk-row .zk-box .zk-c:has(input, textarea, button) { padding: 0; }
.positions .zk .zk-row .zk-box .zk-c :is(span:has(> input, > textarea), button) { display: flex; gap: 2px; align-items: center; width: 100%; height: auto; min-height: calc(var(--zk-h) - 2px); border: 0; border-radius: 0; background: transparent; box-shadow: none; contain: inline-size; }
.positions .zk .zk-row .zk-box .zk-c :is(span:has(> input, > textarea)) { padding: 0; }
.positions .zk .zk-row .zk-box .zk-c button { padding: 0 8px; color: inherit; font-size: inherit; }
.positions .zk .zk-row .zk-box .zk-c :is(input:not(:where([aria-hidden])), textarea) { height: 20px; margin: 0; padding: 0 8px; font: inherit; line-height: 20px; color: inherit; }
.positions .zk .zk-row .zk-box .zk-c textarea { height: auto; min-height: calc(var(--zk-h) - 2px); max-height: none; padding: var(--zk-pad) 8px; overflow: hidden; }
/* floors: the label stands in the cell, the control under it */
.positions .zk .zk-row .zk-box[data-floors] .zk-c:nth-child(n+2):has(input, button) { padding: 5px 0; }
.positions .zk .zk-row .zk-box[data-floors] .zk-c:nth-child(n+2):has(input, button)::before { padding-inline: 8px; }
/* the label says it already, so a placeholder does not repeat it */
.positions .zk .zk-row .zk-box[data-floors] .zk-c:nth-child(n+2) input::placeholder { color: transparent; }
.positions .zk .zk-row .zk-box[data-floors] .zk-c:nth-child(n+2) :is(span:has(> input), button, input:not(:where([aria-hidden]))) { min-height: 20px; height: 20px; padding-block: 0; }
.positions .zk[data-long] { --zk-gap: 12px; --zk-floor-cols: minmax(56px, 0.6fr) minmax(76px, 0.8fr) minmax(0, 1.2fr) minmax(56px, 0.6fr) minmax(0, 1.2fr) minmax(0, 1.2fr); grid-template-columns: 28px minmax(0, 1fr) 32px; }
.positions .zk[data-long] .zk-head { display: none; }
@container zk (max-width: 640px) {
${floors}}
/* below 768 px a field has 16 px type, and the table's columns need more than any such window has */
@media not all and (min-width: 768px) {
  @container zk (max-width: 735px) {
${floors}  }
}
@container zk (max-width: 440px) {
  .positions .zk, .positions .zk[data-long] { --zk-box: 1 / -1; grid-template-columns: minmax(0, 1fr); }
  .positions .zk .zk-lead { display: none; }
  .positions .zk .zk-box, .positions .zk .zk-box[data-floors] { grid-template-columns: 50px 80px minmax(0, 1fr) 50px minmax(0, 1fr); }
  .positions .zk .zk-box > .zk-c:nth-child(6) { display: none; }
  .positions .add { padding-inline-start: 0; }
}
@container zk (max-width: 350px) {
  .positions .zk .zk-box, .positions .zk .zk-box[data-floors] { grid-template-columns: 60px 84px minmax(0, 1fr); }
  .positions .zk .zk-box > .zk-c:nth-child(2) { border-end-start-radius: 0; }
  .positions .zk .zk-box > .zk-c:nth-child(n+5) { border-block-start: 1px solid var(--zk-sep); }
  .positions .zk .zk-box > .zk-c:nth-child(5) { border-inline-start-width: 0; border-end-start-radius: var(--zk-r); }
  .positions .zk .zk-box > .zk-c:nth-child(7) { grid-column: 2 / -1; }
}
@media not all and (min-width: 768px) {
  @container zk (min-width: 441px) and (max-width: 735px) {
    .positions .zk .zk-box, .positions .zk .zk-box[data-floors] { grid-template-columns: 50px 78px minmax(0, 1fr) 50px minmax(0, 1fr) minmax(0, 1fr); }
  }
  .positions .zk .zk-row .zk-box:is([data-floors], *) .zk-c textarea { padding-inline-end: 48px; }
  .positions .zk .zk-tail { inset-inline-end: 0; width: 44px; }
}
`;

type CellProps = {
  /** Its column, for the label inside the cell of a narrow editor and for assistive technology. */
  label: string;
  class?: string;
  state?: "ai" | "need" | "invalid" | "locked";
  /** Drawn focus, for a picture of the states only. */
  focus?: boolean;
  /** It holds text only: computed, locked, or a picture. */
  text?: boolean;
  children: JSX.Element;
};
// A label around its control, so a press anywhere in the cell goes into the control; a computed or locked cell has none.
const Cell = (props: CellProps) => (
  <Dynamic
    component={props.text ? "div" : "label"}
    class={`zk-c${props.class ? ` ${props.class}` : ""}`}
    data-l={props.label}
    data-src={props.state === "ai" ? "ai" : undefined}
    data-need={props.state === "need" ? "" : undefined}
    data-invalid={props.state === "invalid" ? "" : undefined}
    data-locked={props.state === "locked" ? "" : undefined}
    data-focus={props.focus ? "" : undefined}
  >
    {props.children}
  </Dynamic>
);

const Head = () => (
  <div class="zk-head" aria-hidden="true">
    <span />
    <span>Beschreibung</span>
    <span class="r">Menge</span>
    <span>Einheit</span>
    <span class="r">Preis</span>
    <span class="r">Steuer</span>
    <span class="r">Netto</span>
    <span class="r">Brutto</span>
    <span />
  </div>
);

/** A text control in a cell, which says its error itself (k2b-ui gap: `Input` takes one only from its `Field`). */
const CellInput = (props: {
  label: string;
  value: string;
  placeholder?: string;
  required?: boolean;
  invalid?: boolean;
  described?: string;
  text?: boolean;
  onInput: (value: string) => void;
}) => {
  const [control, setControl] = createSignal<HTMLElement>();
  createEffect(() => {
    const element = control();
    if (!element) return;
    const say = (name: string, value: string | undefined) =>
      value === undefined ? element.removeAttribute(name) : element.setAttribute(name, value);
    say("aria-required", props.required ? "true" : undefined);
    say("aria-invalid", props.invalid ? "true" : undefined);
    say("aria-describedby", props.described);
  });
  return (
    <Input
      ref={setControl}
      label={props.label}
      value={props.value}
      placeholder={props.placeholder}
      onInput={props.onInput}
      {...(props.text ? { multiline: true, rows: 1 } : { inputMode: "decimal" as const, align: "end" as const })}
    />
  );
};

const newRow = (): Position => ({ text: "", quantity: "", unit: "Stück", price: "", tax: "19 %" });

function Positions(props: { rows: Position[]; long?: boolean; onRows: (rows: Position[]) => void }) {
  const toast = useToast();
  const [rows, setRows] = createStore<Position[]>(props.rows.map((row) => ({ ...row })));
  const [said, setSaid] = createSignal("");
  const id = createUniqueId();
  let grid!: HTMLDivElement;
  let dragged: Position | undefined;
  createEffect(() => props.onRows(rows.map((row) => ({ ...row }))));

  const controls = (index: number) => [
    ...(grid
      .querySelectorAll(".zk-row")
      [index]?.querySelectorAll<HTMLElement>(":is(input, textarea, button):not([tabindex='-1'], .zk-tail *)") ?? []),
  ];
  const add = () => {
    setRows(produce((list) => list.push(newRow())));
    controls(rows.length - 1)[0]?.focus();
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= rows.length) return;
    const cell = controls(from).indexOf(document.activeElement as HTMLElement);
    setRows(produce((list) => list.splice(to, 0, ...list.splice(from, 1))));
    // moving the row in the page drops the focus: it stays in the same cell
    if (cell >= 0) controls(to)[cell]?.focus();
    setSaid(`Position ${to + 1} von ${rows.length}`);
  };
  // a menu closes with its own focus first, then the row that took the place has it
  const focusSoon = (target: () => HTMLElement | null | undefined) => requestAnimationFrame(() => target()?.focus());
  const menuOf = (index: number) => grid.querySelectorAll(".zk-row")[index]?.querySelector<HTMLElement>(".zk-tail button");
  const moveByMenu = (from: number, to: number) => {
    move(from, to);
    focusSoon(() => menuOf(to));
  };
  const remove = (index: number) => {
    const [before, removed, after] = [rows[index - 1], unwrap(rows[index]!), rows.slice(index + 1)];
    setRows(produce((list) => list.splice(index, 1)));
    focusSoon(() => menuOf(Math.min(index, rows.length - 1)) ?? grid.parentElement?.querySelector<HTMLElement>(".none button"));
    toast("Position entfernt", {
      undo: () => {
        // only this row comes back, before the row it stood before; what was written meanwhile stays
        const next = after.map((row) => rows.indexOf(row)).find((at) => at >= 0);
        const at = next ?? (before ? rows.indexOf(before) : -1) + 1;
        setRows(produce((list) => list.splice(at, 0, removed)));
        focusSoon(() => menuOf(at));
      },
    });
  };
  const set = (index: number, field: Field, value: string) =>
    setRows(index, (row) => ({ ...row, [field]: value, ai: row.ai?.filter((each) => each !== field) }));
  // The keyboard of the pattern: Tab goes from cell to cell, Enter in the last cell adds the next row, Alt+Up and
  // Alt+Down move the row. Taken before the control, so a Select does not open on Alt+Down.
  const key = (event: KeyboardEvent, index: number) => {
    if (isComposingKey(event)) return;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      event.stopPropagation();
      move(index, index + (event.key === "ArrowUp" ? -1 : 1));
    } else if (event.key === "Enter" && index === rows.length - 1 && event.target === controls(index).at(-1)) {
      event.preventDefault();
      add();
    }
  };
  const drag = (event: DragEvent, index: number) => {
    if (!dragged) return;
    event.preventDefault();
    const from = rows.findIndex((row) => row === dragged);
    if (from !== -1 && from !== index) move(from, index);
  };
  return (
    <div class="positions">
      <style>{pattern + arrangement}</style>
      <div class="zk" data-v2="RowBox" data-long={props.long ? "" : undefined} ref={grid}>
        <Show when={rows.length > 0}>
          <Head />
        </Show>
        <For each={rows}>
          {(row, index) => {
            const name = () => `Position ${index() + 1}`;
            const message = `${id}-${createUniqueId()}`;
            const described = (field: "quantity" | "price") => (problem(row, field) ? `${message}-${field}` : undefined);
            // a sentence of its own for each cell: seen under the box where it is wrong, only heard where it is missing
            const sentences = (seen: boolean) => (
              <For each={["quantity", "price"] as const}>
                {(field) => (
                  <Show when={problem(row, field) !== undefined && wrong(row, field) === seen}>
                    <span id={`${message}-${field}`}>{problem(row, field)}</span>{" "}
                  </Show>
                )}
              </For>
            );
            const state = (field: Field) => {
              if ((field === "quantity" || field === "price") && wrong(row, field)) return "invalid" as const;
              if (missing(row, field)) return "need" as const;
              return row.ai?.includes(field) ? ("ai" as const) : undefined;
            };
            return (
              <div
                class="zk-row"
                role="group"
                aria-label={name()}
                on:keydown={{ handleEvent: (event: KeyboardEvent) => key(event, index()), capture: true }}
                onDragOver={(event) => drag(event, index())}
                onDrop={(event) => event.preventDefault()}
              >
                {/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer only; the keys move the row from any cell, and its menu does too */}
                <span
                  class="zk-lead"
                  draggable="true"
                  title="Ziehen oder Alt+↑/↓"
                  onDragStart={(event) => {
                    dragged = row;
                    event.dataTransfer?.setData("text/plain", name());
                  }}
                  onDragEnd={() => (dragged = undefined)}
                >
                  <i class="ti ti-grip-vertical" aria-hidden="true" />
                </span>
                <div class="zk-box" data-floors={props.long ? "" : undefined}>
                  <Cell label="Beschreibung" state={state("text")}>
                    <CellInput
                      text
                      label={`Beschreibung, ${name()}`}
                      placeholder="Beschreibung"
                      value={row.text}
                      onInput={(value) => set(index(), "text", value)}
                    />
                  </Cell>
                  <Cell label="Menge" class="num r" state={state("quantity")}>
                    <CellInput
                      label={`Menge, ${name()}`}
                      value={row.quantity}
                      placeholder="Menge"
                      required
                      invalid={wrong(row, "quantity")}
                      described={described("quantity")}
                      onInput={(value) => set(index(), "quantity", value)}
                    />
                  </Cell>
                  <Cell label="Einheit" state={state("unit")}>
                    <Select
                      label={`Einheit, ${name()}`}
                      options={["Stück", "Std.", "m", "m²"]}
                      value={row.unit}
                      onChange={(value) => set(index(), "unit", value)}
                    />
                  </Cell>
                  <Cell label="Preis" class="num r" state={state("price")}>
                    <CellInput
                      label={`Preis, ${name()}`}
                      value={row.price}
                      placeholder="Preis"
                      required
                      invalid={wrong(row, "price")}
                      described={described("price")}
                      onInput={(value) => set(index(), "price", value)}
                    />
                  </Cell>
                  {/* comes from the offer's tax rate, so it cannot be changed here */}
                  <Cell text label="Steuer" class="num r" state="locked">
                    {row.tax}
                  </Cell>
                  <Cell text label="Netto" class="num r">
                    {money(net(row))}
                  </Cell>
                  <Cell text label="Brutto" class="num r">
                    {money(gross(row))}
                  </Cell>
                </div>
                <div class="zk-tail">
                  <Menu
                    label={`Weitere Aktionen, ${name()}`}
                    items={[
                      {
                        label: "Nach oben",
                        icon: "arrow-up",
                        meta: "Alt ↑",
                        disabled: index() === 0,
                        onClick: () => moveByMenu(index(), index() - 1),
                      },
                      {
                        label: "Nach unten",
                        icon: "arrow-down",
                        meta: "Alt ↓",
                        disabled: index() === rows.length - 1,
                        onClick: () => moveByMenu(index(), index() + 1),
                      },
                      "separator",
                      { label: "Entfernen", icon: "trash", danger: true, onClick: () => remove(index()) },
                    ]}
                  />
                </div>
                <div class="said">{sentences(false)}</div>
                <Show when={wrong(row, "quantity") || wrong(row, "price")}>
                  <div class="zk-msg" data-tone="bad">
                    <span>{sentences(true)}</span>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <Show
        when={rows.length > 0}
        fallback={
          <div class="none">
            <Empty icon="list" text="Noch keine Position." action={{ label: "Position hinzufügen", icon: "plus", onClick: add }} />
          </div>
        }
      >
        <div class="add">
          <Button variant="ghost" icon="plus" onClick={add}>
            Position
          </Button>
        </div>
      </Show>
      <div class="said" role="status">
        {said()}
      </div>
    </div>
  );
}

type Props = { rows?: Position[]; long?: boolean };

export default function OfferPositions(props: Props) {
  const initial = () => props.rows ?? (props.long ? longPositions : positions);
  const [rows, setRows] = createSignal(initial());
  const total = () => rows().reduce((sum, row) => sum + (net(row) ?? 0), 0);
  const tax = () => Math.round(total() * 19) / 100;
  return (
    <Workspace
      sidebar={
        <Nav
          title="Werkstatt"
          icon="hammer"
          groups={[
            {
              items: [
                { label: "Angebote", icon: "file-invoice", current: true, count: 4 },
                { label: "Aufträge", icon: "clipboard-list", count: 34 },
                { label: "Kunden", icon: "users", count: 412 },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <RecordHead
              name="Garderobe mit Bank"
              mark={{ icon: "file-invoice", color: "#2563eb" }}
              ids={[{ label: "Angebot", value: "AN-2611-018" }]}
            />
          }
          end={<Button variant="primary">Speichern</Button>}
        />
      }
    >
      <Pane.Split>
        <Pane label="Angebot">
          <Section title="Positionen" count={rows().length}>
            {/* no height: the drawing is as high as its rows */}
            <Canvas label="Positionen">
              <Positions rows={initial()} long={props.long} onRows={setRows} />
            </Canvas>
          </Section>
        </Pane>
        <Pane label="Summe" width={{ min: 240, default: 280 }}>
          <Section title="Summe">
            <Facts
              items={[
                { label: "Netto", value: `${euro.format(total())} €` },
                { label: "Umsatzsteuer", value: `${euro.format(tax())} €` },
                { label: "Brutto", value: `${euro.format(total() + tax())} €` },
              ]}
            />
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}

// Every state at a first, a middle and a last cell, and the drawn focus: the picture of the pattern, not a screen.
const still: NonNullable<CellProps["state"]>[] = ["ai", "need", "invalid", "locked"];
const words = { ai: "von der KI gefüllt", need: "fehlt", invalid: "Fehler", locked: "gesperrt" };
function StateSheet() {
  return (
    <Workspace head={<Bar start={<Text type="body">Positionen, alle Zustände</Text>} />}>
      <Pane label="Zustände">
        <Section
          title="Zustände an jeder Ecke"
          summary="Ein Zustand steht an der Zelle; eine Zelle an einer Ecke trägt die innere Rundung des Kastens."
        >
          <Canvas label="Zustände der Zellen">
            <div class="positions">
              <style>{pattern + arrangement}</style>
              <For each={[false, true]}>
                {(long) => (
                  <div class="zk" data-v2="RowBox" data-long={long ? "" : undefined} style={{ "margin-top": "12px" }}>
                    <Show when={!long}>
                      <Head />
                    </Show>
                    <For each={[...still, "focus" as const]}>
                      {(state) => (
                        <For each={[0, 3, 6]}>
                          {(place) => (
                            <div class="zk-row">
                              <span class="zk-lead" />
                              <div class="zk-box" data-floors={long ? "" : undefined}>
                                <For
                                  each={[
                                    ["Beschreibung", state === "focus" ? "Fokus" : words[state]],
                                    ["Menge", "2"],
                                    ["Einheit", "Stück"],
                                    ["Preis", "14,50"],
                                    ["Steuer", "19 %"],
                                    ["Netto", "29,00"],
                                    ["Brutto", "34,51"],
                                  ]}
                                >
                                  {([label, value], index) => (
                                    <Cell
                                      text
                                      label={label!}
                                      class={index() === 0 || index() === 2 ? undefined : "num r"}
                                      state={index() === place && state !== "focus" ? state : undefined}
                                      focus={index() === place && state === "focus"}
                                    >
                                      {value}
                                    </Cell>
                                  )}
                                </For>
                              </div>
                              <span class="zk-tail" />
                            </div>
                          )}
                        </For>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </Canvas>
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  "long texts": () => <OfferPositions long />,
  "one row": () => <OfferPositions rows={positions.slice(1, 2)} />,
  empty: () => <OfferPositions rows={[]} />,
  cells: () => <StateSheet />,
};
