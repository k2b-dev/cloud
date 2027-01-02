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

const { Choice, Mark } = await import("./index");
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
  const cards = [...html.matchAll(/<label class="k2-tile-button"([^>]*)>([\s\S]*?)<\/label>/g)];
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
  expect(html).not.toContain("k2-tile-button");
  expect(html).toContain('type="checkbox"');
});

test("a card without a mark has no empty place for one, so its words keep the same distance to the edge", () => {
  const html = renderToString(() =>
    createComponent(Choice, { name: "kind", label: "Art", cards: true, options: [{ value: "a", label: "A", meta: "Erste" }, options[0]!] }),
  );
  expect([...html.matchAll(/class="k2-tile-button-visual"/g)]).toHaveLength(1);
  expect(html).toContain('class="k2-mk"');
  expect(html).not.toContain("k2-tile-button-picture");
});

test("a picture stands before the words, hidden from assistive technology, and takes the place of the mark", () => {
  const html = renderToString(() =>
    createComponent(Choice, {
      name: "kind",
      label: "Art",
      cards: true,
      value: "a",
      get options() {
        return [
          { value: "a", label: "A", meta: "Erste", picture: createComponent(Mark, { icon: "folder" }) },
          { value: "b", label: "B", meta: "Zweite", picture: createComponent(Mark, { icon: "file" }) },
        ];
      },
    }),
  );
  expect(html).toContain('data-pictures="2"');
  expect([...html.matchAll(/<span class="k2-tile-button-picture" aria-hidden="true">/g)]).toHaveLength(2);
  expect([...html.matchAll(/class="k2-mk"/g)]).toHaveLength(2);
  expect(html.indexOf("k2-tile-button-picture")).toBeLessThan(html.indexOf("k2-tile-button-copy"));
});

test("a card whose line can change holds the room of the other line without saying it", () => {
  const html = renderToString(() =>
    createComponent(Choice, {
      name: "kind",
      label: "Art",
      cards: true,
      value: "a",
      options: [
        { value: "a", label: "A", meta: "Erste", reserve: "Die andere" },
        { value: "b", label: "B", meta: "Zweite" },
      ],
    }),
  );
  expect([...html.matchAll(/data-other="([^"]*)"/g)].map((match) => match[1])).toEqual(["Die andere"]);
  expect(html.replace(/<[^>]*>/g, " ")).not.toContain("Die andere");
});

test("options of words alone, and cards with a plain line, carry nothing of an end or a lock", () => {
  const plain = ["Abholung", "Lieferung"];
  for (const html of [
    renderToString(() => createComponent(Choice, { name: "way", options: plain })),
    renderToString(() => createComponent(Choice, { name: "way", multiple: true, options: plain })),
    renderToString(() => createComponent(Choice, { name: "way", inline: true, options: [{ value: "a", label: "A", meta: "Erste" }] })),
    renderToString(() => createComponent(Choice, { name: "template", cards: true, options })),
  ])
    expect(html).not.toMatch(/data-(lines|ends|unavailable)|k2-choice-(copy|end|room|need|meta|reason)|aria-(posinset|setsize)/);
});

test("a column of points shows the quiet line too, which describes the option and is no part of its name", () => {
  const html = renderToString(() =>
    createComponent(Choice, { name: "way", options: [{ value: "a", label: "Abholung", meta: "Bis 18 Uhr" }] }),
  );
  const id = html.match(/<span class="k2-choice-line" id="([^"]+)"/)?.[1];
  expect(html).toContain('aria-label="Abholung"');
  expect(html).toContain(`aria-describedby="${id}"`);
  expect(html).toContain("Bis 18 Uhr");
});
