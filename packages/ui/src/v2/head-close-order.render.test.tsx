import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A head's own "…" stands right before its closing ×, from the server's page on: a record's head (`RecordHead` as a
// pane's head, with the line it shows once scrolled) and a head `Bar` read "…", then ×, and the Tab key goes the same
// way. A head without a ×, and a closing button with words (a dialog's "Abbrechen"), keep the "…" at the end.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-head-close-order-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Bar, Button, Pane, RecordHead } = await import("./index");

const close = () => createComponent(Button, { icon: "x", variant: "ghost", label: "Schließen", closes: true });
const copy = () => createComponent(Button, { icon: "copy", children: "Kopieren" });
const cancel = () => createComponent(Button, { closes: true, children: "Abbrechen" });
/** The order of the deeds, the own "…" and the closing buttons in the server's markup. */
const order = (render: () => JSX.Element) =>
  [...renderToString(render).matchAll(/class="k2-bar-fold"|data-closes|>Kopieren<|>Abbrechen</g)].map(([found]) =>
    found === 'class="k2-bar-fold"' ? "…" : found === "data-closes" ? "×" : found.slice(1, -1),
  );
const record = (actions: () => JSX.Element[]) => () =>
  createComponent(Pane, {
    label: "Freigabe",
    get head() {
      return createComponent(RecordHead, {
        name: "Front für Kundin",
        get actions() {
          return actions();
        },
      });
    },
  });
const bar = (end: () => JSX.Element[]) => () =>
  createComponent(Bar, {
    start: "Freigaben",
    get end() {
      return end();
    },
  });

test('a record\'s head and its line put their own "…" right before the closing ×', () => {
  const found = order(record(() => [copy(), close()]));
  expect(found.length).toBeGreaterThan(0);
  expect(found.join(" ")).toMatch(/^(Kopieren … × ?)+$/);
});

test('a head bar puts its own "…" right before the closing ×', () => {
  expect(order(bar(() => [copy(), close()]))).toEqual(["Kopieren", "…", "×"]);
});

test('without a ×, and before a closing button with words, the "…" stays at the end', () => {
  expect(order(record(() => [copy()])).join(" ")).toMatch(/^(Kopieren … ?)+$/);
  expect(order(bar(() => [copy()]))).toEqual(["Kopieren", "…"]);
  expect(order(bar(() => [copy(), cancel()]))).toEqual(["Kopieren", "×", "Abbrechen", "…"]);
});
