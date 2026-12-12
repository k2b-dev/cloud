import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The server sends a way across, without `data-fold`: only a measuring in the browser folds it, the page's script
// before the first paint (fold-prepaint.ts) or the live way. `vertical` runs down at every width from the server on.
// The page's script carries the measuring of the steps' words, a function that stands on its own.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-steps-fold-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Steps, foldScript } = await import("./index");

const items = [
  { label: "Angekommen", meta: "28. Nov.", state: "done" },
  { label: "Eingestellt", meta: "12 von 30 Artikeln", state: "partial", share: 0.4 },
  { label: "Ausgelaufen", state: "next" },
] as const;

/** The way's list tag as the server sends it. */
const list = (vertical?: boolean) =>
  renderToString(() => createComponent(Steps, { label: "Weg der Einlieferung", items, vertical })).match(/<ol[^>]*>/)?.[0] ?? "";

test("the server sends a way across, without a fold, and every step's words whole", () => {
  const html = renderToString(() => createComponent(Steps, { label: "Weg der Einlieferung", items }));
  expect({ fold: list().includes("data-fold"), vertical: list().includes("data-vertical") }).toEqual({ fold: false, vertical: false });
  expect([...html.matchAll(/<span class="k2-step-label">([^<]*)<\/span>/g)].map(([, label]) => label)).toEqual([
    "Angekommen",
    "Eingestellt",
    "Ausgelaufen",
  ]);
});

test("`vertical` runs down from the server on", () => {
  expect({ fold: list(true).includes("data-fold"), vertical: list(true).includes("data-vertical") }).toEqual({
    fold: false,
    vertical: true,
  });
});

test("the page's script measures the ways of steps before the first paint", () => {
  expect(foldScript).toContain(".k2-steps:not([data-vertical])");
  expect(foldScript).toContain("data-k2-measuring");
});
