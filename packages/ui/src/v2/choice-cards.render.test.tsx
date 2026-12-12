import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Choice cards`: the options as cards with a mark, the words and a quiet line, one of them chosen, still one group of
// native radio points (one tab stop, arrows move, the form sends the value). A choice of several ignores `cards`.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-choice-cards-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Choice } = await import("./index");
const options = [
  { value: "", label: "Leere Base", meta: "Noch ohne Tabellen", mark: { icon: "plus" } },
  { value: "inventar", label: "Inventar", meta: "Gegenstände, Bewegungen, Ausleihen", mark: { icon: "packages", color: "#b45309" } },
];

test("cards render one radio group: each card its mark, words and line; the chosen card is marked", () => {
  const html = renderToString(() =>
    createComponent(Choice, { name: "template", label: "Vorlage", cards: true, value: "inventar", options }),
  );
  expect(html).toContain('role="radiogroup"');
  expect(html).toContain("data-cards");
  const cards = [...html.matchAll(/<label class="k2-choice-card"([^>]*)>([\s\S]*?)<\/label>/g)];
  expect(cards).toHaveLength(2);
  expect(cards.map(([, attributes]) => attributes?.includes("data-checked"))).toEqual([false, true]);
  const [blank, inventar] = cards.map(([, , inner]) => inner ?? "");
  expect(blank).toContain('type="radio"');
  expect(blank).toContain('name="template"');
  expect(blank).toContain('class="k2-mk"');
  expect(inventar).toContain(">Inventar<");
  expect(inventar).toContain(">Gegenstände, Bewegungen, Ausleihen<");
  expect(inventar).toContain("--k2-c:#b45309");
});

test("a choice of several keeps its boxes: cards are for one to choose", () => {
  const html = renderToString(() =>
    // @ts-expect-error cards belong to a single choice only
    createComponent(Choice, { name: "kinds", multiple: true, cards: true, value: [], options }),
  );
  expect(html).not.toContain("data-cards");
  expect(html).not.toContain("k2-choice-card");
  expect(html).toContain('type="checkbox"');
});
