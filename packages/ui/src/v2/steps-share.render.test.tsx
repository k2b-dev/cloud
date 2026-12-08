import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A partly done step's `share` reaches the server's markup as `--k2-step-share` on its step, held to 0 … 1; without a
// finite share the step has none and the stylesheet's half stands. Steps counts nothing itself.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-steps-share-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Steps } = await import("./index");

/** Each step's state and its `--k2-step-share` (`null` without one), in order. */
const shares = (items: Parameters<typeof Steps>[0]["items"]) =>
  [...renderToString(() => createComponent(Steps, { label: "Weg", items })).matchAll(/<li([^>]*)>/g)].map(([, attributes]) => [
    attributes?.match(/data-state="([^"]+)"/)?.[1],
    attributes?.match(/--k2-step-share:\s*([^;"]+)/)?.[1] ?? null,
  ]);

test("a partly done step carries its share, held to 0 … 1; without one, the stylesheet's half", () => {
  expect(
    shares([
      { label: "Eingestellt", meta: "12 von 30 Artikeln", state: "partial", share: 12 / 30 },
      { label: "Ausgezahlt", state: "partial" },
      { label: "Ausgelaufen", state: "partial", share: -0.25 },
      { label: "Abgerechnet", state: "partial", share: 1.4 },
      { label: "Abgeholt", state: "partial", share: Number.NaN },
      { label: "Angekommen", state: "done" },
    ]),
  ).toEqual([
    ["partial", "0.4"],
    ["partial", null],
    ["partial", "0"],
    ["partial", "1"],
    ["partial", null],
    ["done", null],
  ]);
});
