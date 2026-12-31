import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { paintedContrast } from "../../test/painted-contrast";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-choice-lines.client";
import type { Scene } from "../../test/v2-choice-lines.fixture";
import type { ChoiceLine as Line } from "./choice-lines";

// Options of a Choice with an end and a quiet line people should notice: as points, as boxes and as cards. Made on the server and hydrated, so every test starts from the picture a person sees first.
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss = "html, body { margin: 0; } #root { padding: 16px; } .ti { display: inline-block; width: 1em; height: 1em; }";
const kinds = ["points", "boxes", "cards"] as const;

let browser: Browser;
let client: string;
let server: (scene: Scene) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-choice-lines-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-choice-lines.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: (scene: Scene) => { html: string; script: string } }>,
    bundleV2Entry("v2-choice-lines.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [server, client, browser] = [render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** `drawn`: the server sent nothing, so the browser draws the scene. */
type Options = { width?: number; dark?: boolean; touch?: boolean; scale?: number; drawn?: boolean };
const boxesOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-k2-part="Choice"] label, [data-k2-part="Choice"] label *')].map((part) =>
      JSON.stringify(part.getBoundingClientRect()),
    ),
  );
const withScene = async (scene: Scene, run: (page: Page) => Promise<void>, options: Options = {}) => {
  const { width = 640, dark = false, touch = false, scale = 1, drawn = false } = options;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, deviceScaleFactor: scale });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const { html, script } = server(scene);
    await page.setContent(
      `<!doctype html><html lang="${scene.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root">${drawn ? "" : html}</div></body></html>`,
    );
    await settled(page);
    const first = await boxesOf(page);
    await page.evaluate((scene) => {
      window.__k2ChoiceScene = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Live === true);
    await settled(page);
    // nothing jumps when the page becomes live
    if (!drawn) expect(await boxesOf(page)).toEqual(first);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
type Option = NonNullable<Parameters<Window["__choice"]["update"]>[0]>[number];
const option = (page: Page, value: string) => page.locator(`input[value="${value}"]`);
const card = (page: Page, value: string) => page.locator("label", { has: option(page, value) });
/** What the form sends now, what `onChange` was called with, and which options show as chosen. */
const state = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => ({
    sent: new FormData(document.querySelector("form")!).getAll("invoice"),
    calls: window.__choice.calls,
    shown: [...document.querySelectorAll("label")]
      .filter((label) => label.querySelector(".k2-mark [data-checked], .k2-chip[data-pressed]"))
      .map((label) => label.querySelector("input")!.value),
  }));
};
const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : document.activeElement?.role));

for (const kind of kinds) {
  test(`${kind}: the ends stand beside the words in every option or below them in every option, at every width`, () =>
    withScene({ kind, lang: "de" }, async (page) => {
      const found = await page.evaluate(() => {
        const root = document.getElementById("root")!;
        const at = (width: number) => {
          root.style.width = `${width}px`;
          const labels = [...document.querySelectorAll("label")];
          const edge = (part: Element) => Math.round(part.getBoundingClientRect().right * 10) / 10;
          const forms = labels.map((label) => {
            const words = label.querySelector(".k2-choice-text, .k2-tile-button-title")!.getBoundingClientRect();
            const end = label.querySelector<HTMLElement>(".k2-choice-end")!;
            const box = end.getBoundingClientRect();
            const whole = label.getBoundingClientRect();
            const cut =
              box.right > whole.right || box.left < whole.left || end.scrollWidth > end.clientWidth + 1 || box.bottom > whole.bottom;
            const lines = end.firstElementChild!.getClientRects()[0]!.height > 25 ? "wrapped" : "";
            const thin = words.width < 100 && label.innerText.length > 100 ? "thin" : "";
            return `${box.top >= words.bottom ? "below" : box.top === words.top ? "beside" : "between"}${cut ? " cut" : ""}${lines}${thin}`;
          });
          const line = new Set(labels.map((label) => edge(label.querySelector(".k2-choice-end")!) - edge(label))).size;
          const wide = document.documentElement.scrollWidth > innerWidth ? " page scrolls" : "";
          return `${[...new Set(forms)].join("|")}${forms[0] === "beside" ? ` ${line}` : ""}${wide}`;
        };
        const range = (from: number, to: number, step: number) =>
          Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, index) => from + index * step);
        const coarse = range(260, 600, 10);
        // every pixel around the place where they change
        const flip = coarse.find((width) => at(width).startsWith("beside"))!;
        const widths = [...new Set([...coarse, ...range(flip - 20, flip + 10, 1)])].sort((one, other) => one - other);
        const up = widths.map(at);
        const down = [...widths].reverse().map(at).reverse();
        return { up, down };
      });
      expect(found.down).toEqual(found.up);
      // one form and then the other, and the ends of all options on one line
      expect(found.up.filter((form, index) => form !== found.up[index - 1])).toEqual(["below", "beside 1"]);
    }));

  test(`${kind}: a press on the words, the line or the end chooses the option, and the arrow keys walk the points`, () =>
    withScene({ kind, lang: "en", value: ["b"] }, async (page) => {
      const several = kind === "boxes";
      let chosen = ["b"];
      const calls: (string | string[])[] = [];
      for (const [value, part] of [
        ["a", ".k2-choice-end"],
        ["d", ".k2-choice-meta"],
        ["c", ".k2-choice-end-meta"],
      ] as const) {
        await card(page, value).locator(part).click();
        chosen = several ? [...chosen, value].sort() : [value];
        calls.push(several ? chosen : value);
        expect(await state(page)).toEqual({ sent: chosen, calls, shown: chosen });
      }
      if (several) return;
      await page.getByRole("button", { name: "before" }).focus();
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("c");
      await page.keyboard.press("ArrowDown");
      expect(await focused(page)).toBe("d");
      expect((await state(page)).sent).toEqual(["d"]);
    }));

  test(`${kind}: a finger has 44 px for every option and chooses with a tap anywhere on it`, () =>
    withScene(
      { kind, lang: "de", value: [] },
      async (page) => {
        expect(await page.locator("label").evaluateAll((all) => all.every((one) => one.getBoundingClientRect().height >= 44))).toBe(true);
        await card(page, "c").locator(".k2-choice-end").tap();
        expect((await state(page)).sent).toEqual(["c"]);
      },
      { width: 390, touch: true },
    ));

  test(`${kind}: a screen reader hears the words as the name, and the end, the line, the error once each`, () =>
    withScene({ kind, lang: "en", error: "Choose an open invoice." }, async (page) => {
      const heard = (value: string) =>
        option(page, value).evaluate((input) => ({
          name: input.getAttribute("aria-label"),
          about: (input.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent),
        }));
      expect(await heard("b")).toEqual({
        name: "Invoice 2026-121 for the collective order of the bicycle workshop with spare parts",
        about: [
          "€1,234.50 → €1,254.50",
          "12 → 13 articles",
          "Different address: 3 Harbour Street, 54321 Exampleton",
          "Choose an open invoice.",
        ],
      });
      expect(await heard("d")).toEqual({
        name: "Invoice 2026-130",
        about: ["−€44.00", "1 article", "14 Linden Road, 12345 Sampletown", "Choose an open invoice."],
      });
      // what measures the room is no text of the page
      expect(await page.getByText("€1,234.50", { exact: false }).count()).toBe(1);
      for (const need of await page.locator(".k2-choice-need").all())
        expect(await need.evaluate((one) => [one.textContent?.trim(), one.ariaHidden, one.clientHeight])).toEqual(["", "true", 0]);
    }));

  test(`${kind}: a quiet line that changes moves nothing beside an end, at every width`, () =>
    withScene(
      { kind, lang: "en" },
      async (page) => {
        const heights = await page.evaluate(() => {
          const root = document.getElementById("root")!;
          const quiet = "Same address";
          const strong = { icon: "map-pin", strong: "Different address:", text: "3 Harbour Street, Exampleton" };
          const widths = Array.from({ length: 111 }, (_, index) => 260 + index * 4);
          return [
            [quiet, strong],
            [strong, quiet],
          ].map(([meta, reserve]) => {
            window.__choice.setOptions((all) =>
              all.map(({ value }, index) => ({
                value,
                label: `Invoice ${index}`,
                end: { text: "€1,234.50 → €1,254.50", meta: "2 → 3 articles" },
                meta,
                reserve,
              })),
            );
            return widths.map((width) => {
              root.style.width = `${width}px`;
              const ends = [...document.querySelectorAll(".k2-choice-end")].map((end) => end.getBoundingClientRect().left);
              return [document.querySelector('[data-k2-part="Choice"]')!.getBoundingClientRect().height, ...ends].join();
            });
          });
        });
        expect(heights[1]).toEqual(heights[0]!);
        // both forms were there
        expect(new Set(heights[0]).size).toBeGreaterThan(2);
      },
      { width: 1440 },
    ));

  test(`${kind}: a line keeps its height when it changes places with \`reserve\`, also where it only just fits`, () =>
    withScene(
      { kind, lang: "de" },
      async (page) => {
        const found = await page.evaluate(() => {
          const root = document.getElementById("root")!;
          const short = { strong: "Abholung" };
          const lines: Line[] = [
            { icon: "map-pin", strong: "Andere Adresse in einer anderen Stadt", text: "Am Hafen 3" },
            { strong: "Andere Adresse:", text: "Tulpenweg 7, 54321 Beispielstadt" },
            { icon: "map-pin", strong: "Different address", text: "AV Wharf 3" },
            "Lindenweg 14, 12345 Musterstadt, im Hof links",
          ];
          const show = (meta: Line, reserve: Line) =>
            window.__choice.setOptions((all) =>
              all.map(({ value }) => ({ value, label: `Rechnung ${value}`, end: { text: "10.064,90 € → 10.084,90 €" }, meta, reserve })),
            );
          const heights = (widths: number[]) =>
            widths.map((width) => {
              root.style.width = `${width}px`;
              return document.querySelector('[data-k2-part="Choice"]')!.getBoundingClientRect().height;
            });
          return lines.map((line) => {
            show(line, short);
            root.style.width = "900px";
            const words = document.querySelector(".k2-choice-line")!.lastChild!;
            const range = document.createRange();
            range.selectNodeContents(words);
            const [text, room] = [range.getBoundingClientRect(), document.querySelector(".k2-choice-meta")!.getBoundingClientRect()];
            // the width at which the line fits exactly, and a few steps of 1/64 px, the finest a browser lays out
            const exact = 900 - (room.right - text.right);
            const widths = Array.from({ length: 9 }, (_, index) => exact + (index - 4) / 64);
            const one = heights(widths);
            show(short, line);
            return { one, other: heights(widths) };
          });
        });
        for (const { one, other } of found) {
          expect(other).toEqual(one);
          // the line fitted at some of the widths and not at others
          expect(new Set(one).size).toBe(2);
        }
      },
      // one card in each row
      { width: 1000 },
    ));

  for (const [lang, amount] of [
    ["en", "€10,064.90 → €10,084.90"],
    ["de", "10.064,90 € → 10.084,90 €"],
    ["de", "12 €"],
  ] as const)
    test(`${kind}: the words and the quiet line keep whole words with ${amount}, at every width`, () =>
      withScene(
        { kind, lang, options: "amounts" },
        async (page) => {
          const found = await page.evaluate((amount) => {
            const root = document.getElementById("root")!;
            // one word that is wider than the room a quiet line asks for, plain, stronger, and beside a sign
            const word = "Bundesausbildungsförderungsgesetz";
            const metas = [
              word,
              { icon: "map-pin", strong: `${word}:`, text: "Lindenweg 14" },
              "Lindenweg 14",
              { strong: "Neu", text: word },
            ];
            window.__choice.setOptions((all) =>
              all.map((one, index) => ({
                ...one,
                picture: undefined,
                end: { text: amount },
                meta: metas[index],
              })),
            );
            const range = document.createRange();
            const lines = () => new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
            const wide = () => [...range.getClientRects()].reduce((sum, rect) => sum + rect.width, 0);
            const wrong: string[] = [];
            const torn = (part: Element, room: number, width: number) => {
              const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
              for (let text = texts.nextNode(); text; text = texts.nextNode())
                for (const word of text.textContent!.matchAll(/\S+/g)) {
                  range.setStart(text, word.index);
                  range.setEnd(text, word.index + word[0].length);
                  // only a word that is wider than the whole option may break
                  if (lines() > 1 && wide() <= room) wrong.push(`${width} ${word[0]}`);
                }
            };
            for (let width = 260; width <= 760; width += 4) {
              root.style.width = `${width}px`;
              for (const line of document.querySelectorAll(".k2-choice-meta > .k2-choice-line:not([data-other])")) {
                const sign = line.querySelector(".k2-icon") ? 18 : 0;
                torn(line, line.closest(".k2-choice-copy, .k2-tile-button-copy")!.clientWidth - sign, width);
              }
              for (const part of document.querySelectorAll(".k2-choice-text, .k2-tile-button-title")) {
                torn(part, Number.POSITIVE_INFINITY, width);
                range.selectNodeContents(part);
                if (lines() > 6) wrong.push(`${width} ${lines()} lines`);
              }
            }
            return wrong;
          }, amount);
          expect(found).toEqual([]);
        },
        { width: 1440 },
      ));

  for (const drawn of [false, true])
    test.skipIf(browserName !== "chromium")(
      `${kind}: Chromium hands each line to a screen reader as its words, ${drawn ? "drawn in the browser" : "from the server"}`,
      () =>
        withScene(
          { kind, lang: "en" },
          async (page) => {
            const cdp = await page.context().newCDPSession(page);
            const { nodes } = await cdp.send("Accessibility.getFullAXTree");
            const heard = nodes
              .filter((node) => node.role?.value === (kind === "boxes" ? "checkbox" : "radio"))
              .map((node) => String(node.description?.value));
            const hint = "The article leaves this invoice.";
            expect(heard).toEqual([
              `€64.90 → €84.90 2 → 3 articles 14 Linden Road, 12345 Sampletown ${hint}`,
              `€1,234.50 → €1,254.50 12 → 13 articles Different address: 3 Harbour Street, 54321 Exampleton ${hint}`,
              `€12 → €32 1 → 2 articles Pickup ${hint}`,
              `−€44.00 1 article 14 Linden Road, 12345 Sampletown ${hint}`,
            ]);
          },
          { drawn },
        ),
    );
}

// the marks alone can look right while the browser holds another answer, so every step reads both
for (const kind of [...kinds, "chips", "several"] as const)
  for (const [holder, how] of [
    ["the page holds the value", {}],
    ["the choice holds the value", { own: true }],
    ["the page answers later or refuses", { late: true }],
  ] as const)
    test(`${kind}: the form sends what shows as chosen after every step of a long walk, ${holder}`, () =>
      withScene({ kind, lang: "en", value: ["a"], required: true, ...how }, async (page) => {
        const wrong = await page.evaluate(
          ({ several, own, late }) => {
            let waiting = false;
            let seed = 7026;
            const random = (below: number) => {
              seed = (seed * 48271) % 2147483647;
              return seed % below;
            };
            const values = ["a", "b", "c", "d", "e"];
            const some = (from: string[]) => from.filter(() => random(4) < 2);
            const inputs = () => [...document.querySelectorAll<HTMLInputElement>("label input")];
            const chosen = (from: string[]) => (several ? some(from) : [from[random(from.length)]!]);
            // new objects each time, as a page makes them that builds its options from its data, or some or all of them kept
            const known = new Map<string, Option>();
            const list = () => {
              const next = some(values);
              if (!next.length) next.push(values[random(5)]!);
              if (random(3) === 0) next.reverse();
              const ends = random(2) === 0;
              const kept = random(3);
              return next.map((value) => {
                const before = known.get(value);
                if (before && random(2) < kept) return before;
                const option = { value, label: `Invoice ${value}`, ...(ends ? { end: { text: "12 €" } } : {}) };
                known.set(value, option);
                return option;
              });
            };
            const steps = {
              press: () => {
                const all = inputs();
                const input = all[random(all.length)]!;
                input.click();
                waiting ||= late;
                return input.value;
              },
              value: () => {
                if (own) return;
                const next = chosen(inputs().map((one) => one.value));
                window.__choice.update(undefined, next);
                return next;
              },
              options: () => {
                const next = list();
                window.__choice.update(next);
                return next.map((one) => one.value);
              },
              // a new list and a new value in one update
              both: () => {
                const next = list();
                const value = own ? undefined : chosen(next.map((one) => one.value));
                window.__choice.update(next, value);
                return `${next.map((one) => one.value)} with ${value}`;
              },
              answer: () => {
                const refuses = random(3) === 0;
                window.__choice.answer(refuses);
                waiting = false;
                return refuses ? "no" : "yes";
              },
            };
            const names = ["press", "press", "press", "value", "options", "both", "both", late ? "answer" : "both"] as const;
            const path: string[] = [];
            for (let step = 0; step < 300; step++) {
              const name = names[random(names.length)]!;
              path.push(`${name} ${steps[name]() ?? ""}`);
              // until the page has answered, the browser shows the form what the person pressed last
              if (waiting) continue;
              const all = inputs();
              const form = document.querySelector("form")!;
              const list = (some: HTMLInputElement[]) => some.map((one) => one.value).join();
              const shown = all.filter((one) => one.closest("label")!.querySelector(".k2-mark [data-checked], .k2-chip[data-pressed]"));
              // an option that shows as chosen answers a required choice
              const found = `holds ${list(all.filter((one) => one.checked))} sends ${new FormData(form).getAll("invoice")} ${!shown.length || form.checkValidity()}`;
              if (found !== `holds ${list(shown)} sends ${list(shown)} true`)
                return `step ${step}, ${path.slice(-6).join("; ")}: shows ${list(shown)} ${found}`;
            }
            return "";
          },
          { several: kind === "boxes" || kind === "several", own: "own" in how, late: "late" in how },
        );
        expect(wrong).toBe("");
      }));

for (const kind of [...kinds, "chips", "several"] as const)
  for (const options of ["plain", "invoices"] as const)
    test(`${kind}: a person can change their mind while the page has not answered yet, ${options}`, () =>
      withScene({ kind, lang: "en", options, value: ["a"], late: true }, async (page) => {
        const several = kind === "boxes" || kind === "several";
        const answer = async () => {
          await page.evaluate(() => window.__choice.answer());
          return state(page);
        };
        const calls: (string | string[])[] = [];
        await card(page, "b").click();
        // the page has not answered: the old option still shows as chosen
        expect((await state(page)).shown).toEqual(["a"]);
        await card(page, several ? "b" : "a").click();
        calls.push(...(several ? [["a", "b"], ["a"]] : ["b", "a"]));
        expect(await answer()).toEqual({ sent: ["a"], calls, shown: ["a"] });
        if (several) return;
        // the same by the arrow keys
        await option(page, "a").focus();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowUp");
        calls.push("b", "a");
        expect(await answer()).toEqual({ sent: ["a"], calls, shown: ["a"] });
        // a second press on the same option tells the page nothing new
        await card(page, "b").click();
        await card(page, "b").click();
        calls.push("b");
        expect(await answer()).toEqual({ sent: ["b"], calls, shown: ["b"] });
      }));

for (const kind of kinds)
  test(`${kind}: an option that leaves and a new order take no press back while the page has not answered yet`, () =>
    withScene({ kind, lang: "en", options: "plain", value: ["a"], late: true }, async (page) => {
      const several = kind === "boxes";
      const between = {
        "one leaves": () => window.__choice.setOptions((all) => all.filter((one) => one.value !== "d")),
        "a new order": () => window.__choice.setOptions((all) => [...all].reverse()),
      };
      const calls: (string | string[])[] = [];
      for (const [name, change] of Object.entries(between)) {
        await card(page, "b").click();
        await page.evaluate(change);
        await card(page, several ? "b" : "a").click();
        calls.push(...(several ? [["a", "b"], ["a"]] : ["b", "a"]));
        await page.evaluate(() => window.__choice.answer());
        expect({ name, ...(await state(page)) }).toEqual({ name, sent: ["a"], calls, shown: ["a"] });
      }
    }));

for (const lang of ["de", "en"] as const)
  for (const [options, columns] of [
    ["amounts", 2],
    ["amounts3", 3],
  ] as const)
    test(`cards keep an amount of five digits on one line at every width of a wide window, ${options} ${lang}`, () =>
      withScene(
        { kind: "cards", lang, options },
        async (page) => {
          const found = await page.evaluate(() => {
            const root = document.getElementById("root")!;
            root.style.boxSizing = "content-box";
            const labels = [...document.querySelectorAll("label")];
            const at = (width: number) => {
              root.style.width = `${width}px`;
              const boxes = labels.map((label) => label.getBoundingClientRect());
              const beside = boxes.filter((box) => box.top === boxes[0]!.top).length;
              const forms = labels.map((label, index) => {
                const end = label.querySelector(".k2-choice-end")!;
                const words = label.querySelector(".k2-tile-button-title")!.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(end.firstElementChild!);
                const rects = [...range.getClientRects()];
                const lines = new Set(rects.map((rect) => Math.round(rect.top))).size;
                const cut = rects.some((rect) => rect.left < boxes[index]!.left + 12 || rect.right > boxes[index]!.right - 12);
                return `${end.getBoundingClientRect().top >= words.bottom ? "below" : "beside"}${lines === 1 ? "" : " wrapped"}${cut ? " cut" : ""}`;
              });
              return `${beside} ${[...new Set(forms)].join("|")}`;
            };
            const widths = Array.from({ length: 180 }, (_, index) => 280 + index * 5);
            return { up: widths.map(at), down: [...widths].reverse().map(at).reverse() };
          });
          expect(found.down).toEqual(found.up);
          expect(found.up.filter((form, index) => form !== found.up[index - 1])).toEqual([
            "1 below",
            "1 beside",
            `${columns} below`,
            `${columns} beside`,
          ]);
        },
        { width: 1440 },
      ));

test("cards in a dialog of the usual width on a wide screen keep amounts whole, and nothing moves when a person chooses", () =>
  withScene(
    { kind: "cards", lang: "de", options: "amounts", dialog: "usual" },
    async (page) => {
      const before = await boxesOf(page);
      const tall = await page
        .locator(".k2-choice-end > span:first-child")
        .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
      expect(tall).toEqual([20, 20, 20, 20]);
      await card(page, "b").click();
      await settled(page);
      expect(await page.locator("input:checked").getAttribute("value")).toBe("b");
      expect(await boxesOf(page)).toEqual(before);
    },
    { width: 1440, drawn: true },
  ));

for (const dark of [false, true])
  test(`words, lines and ends keep 4.5 : 1 in ${dark ? "dark" : "light"} mode, on a chosen card too`, () =>
    withScene(
      { kind: "cards", lang: "en", value: ["b"] },
      async (page) => {
        const parts = [".k2-tile-button-title", ".k2-choice-end", ".k2-choice-end-meta", ".k2-choice-meta", ".k2-choice-strong"];
        const samples = ["a", "b", "d"].flatMap((value) =>
          parts
            .filter((part) => value === "b" || part !== ".k2-choice-strong")
            .map((part) => ({
              name: `${value} ${part}`,
              selector: `label:has(input[value="${value}"]) ${part}`,
              ground: `label:has(input[value="${value}"])`,
            })),
        );
        const found = await paintedContrast(page, samples);
        expect(Object.entries(found).filter(([, contrast]) => contrast < 4.5)).toEqual([]);
        // nothing around the words takes their strength away
        expect(
          await page.locator(parts.join()).evaluateAll((all) =>
            all.every((one) => {
              for (let at: Element | null = one; at; at = at.parentElement) if (getComputedStyle(at).opacity !== "1") return false;
              return true;
            }),
          ),
        ).toBe(true);
      },
      { dark },
    ));

/** The colour in the middle of each side of a card, just inside its edge. */
const sides = async (page: Page, target: Locator, scale: number) => {
  await settled(page);
  const box = (await target.boundingBox())!;
  const [left, top] = [Math.floor(box.x), Math.floor(box.y)];
  const clip = { x: left, y: top, width: Math.ceil(box.width) + 2, height: Math.ceil(box.height) + 2 };
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ png, box, scale }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [picture.width, picture.height];
      const pixels = canvas.getContext("2d")!;
      pixels.drawImage(picture, 0, 0);
      // of the first two device pixels inside an edge the bluer one: an edge between two pixels is drawn on both
      const blue = (x: number, y: number, dx: number, dy: number) =>
        [0, 1].some((step) => {
          const [r = 0, , b = 0] = pixels.getImageData(Math.floor(x * scale) + dx * step, Math.floor(y * scale) + dy * step, 1, 1).data;
          return b - r > 60;
        });
      const [right, bottom] = [box.x + box.width - 1 / scale, box.y + box.height - 1 / scale];
      const [midX, midY] = [box.x + box.width / 2, box.y + box.height / 2];
      return [blue(box.x, midY, 1, 0), blue(right, midY, -1, 0), blue(midX, box.y, 0, 1), blue(midX, bottom, 0, -1)];
    },
    { png, box: { ...box, x: box.x - left, y: box.y - top }, scale },
  );
};

for (const scale of [1, 2]) {
  const scene: Scene = { kind: "cards", lang: "en", value: ["a"] };
  const whole = [true, true, true, true];
  test(`the frame of a chosen card is whole beside others and while one is hovered, at ${scale * 100} %`, () =>
    withScene(
      scene,
      async (page) => {
        const none = [false, false, false, false];
        expect(await sides(page, card(page, "a"), scale)).toEqual(whole);
        for (const beside of ["b", "c"]) expect(await sides(page, card(page, beside), scale)).toEqual(none);
        for (const under of ["a", "b"]) {
          await hoverInPlace(card(page, under), { x: 40, y: 20 });
          expect(await sides(page, card(page, "a"), scale)).toEqual(whole);
        }
      },
      { width: 1200, scale },
    ));

  test(`the frame of a chosen card is whole while it has the focus, at ${scale * 100} %`, () =>
    withScene(
      scene,
      async (page) => {
        await option(page, "a").focus();
        await page.keyboard.press("ArrowDown");
        expect(await sides(page, card(page, "b"), scale)).toEqual(whole);
      },
      { width: 1200, scale },
    ));
}

test("options that get an end later, and lose it again, keep the answer and its place", () =>
  withScene({ kind: "points", lang: "en", options: "plain", value: ["b"] }, async (page) => {
    const plain = await boxesOf(page);
    const chosen = { sent: ["b"], calls: [], shown: ["b"] };
    await page.evaluate(() =>
      window.__choice.setOptions((all) => all.map((one) => ({ ...one, picture: undefined, end: { text: "12 €" } }))),
    );
    expect(await state(page)).toEqual(chosen);
    expect(await page.locator(".k2-choice-end").count()).toBe(4);
    await page.evaluate(() => window.__choice.setOptions((all) => all.map(({ value, label }) => ({ value, label }))));
    expect(await state(page)).toEqual(chosen);
    expect(await boxesOf(page)).toEqual(plain);
  }));

for (const kind of kinds)
  test(`${kind}: the form sends the new value when the group gets its first end or loses its last one with it`, () =>
    withScene({ kind, lang: "en", options: "plain", value: ["a"] }, async (page) => {
      const wrong = await page.evaluate(() => {
        const found: string[] = [];
        const values = ["a", "b", "c"];
        const plain = (value: string) => ({ value, label: `Invoice ${value}` });
        const show = (next: Parameters<typeof window.__choice.update>[0], value: string, step: string) => {
          window.__choice.update(next, [value]);
          const sent = new FormData(document.querySelector("form")!).getAll("invoice").join();
          const shown = [...document.querySelectorAll("label")]
            .filter((label) => label.querySelector(".k2-mark [data-checked]"))
            .map((label) => label.querySelector("input")!.value)
            .join();
          if (sent !== value || shown !== value) found.push(`${step}: shows ${shown} sends ${sent}`);
        };
        // each option is the same object as before or a new one, in every mix, in the old order and turned around
        for (let mix = 0; mix < 8; mix++)
          for (const turned of [false, true])
            for (const from of values)
              for (const to of values) {
                const before = values.map(plain);
                const after = before.map((option, index) => (mix & (1 << index) ? option : plain(option.value)));
                if (turned) after.reverse();
                const end = { value: "e", label: "Invoice e", end: { text: "12 €" } };
                const step = `${from} to ${to}, mix ${mix}${turned ? " turned" : ""}`;
                window.__choice.update([plain("e")], ["e"]);
                show(before, from, `${step}, before`);
                show([...after, end], to, `${step}, first end`);
                show(before, from, `${step}, last end`);
              }
        return found;
      });
      expect(wrong).toEqual([]);
    }));

for (const kind of ["points", "cards", "chips"] as const)
  test(`${kind}: the form sends the new value when the list changes with it, whichever options are the same objects`, () =>
    withScene({ kind, lang: "en", options: "plain", value: ["a"], required: true }, async (page) => {
      const wrong = await page.evaluate(() => {
        const found: string[] = [];
        const values = ["a", "b", "c"];
        const plain = (value: string) => ({ value, label: `Invoice ${value}` });
        const orders = ["abc", "acb", "bac", "bca", "cab", "cba"];
        const form = document.querySelector("form")!;
        for (let mix = 0; mix < 8; mix++)
          for (const order of orders)
            for (const from of values)
              for (const to of values) {
                const before = values.map(plain);
                window.__choice.update(before, [from]);
                const after = before.map((option, index) => (mix & (1 << index) ? option : plain(option.value)));
                window.__choice.update(
                  [...order].map((value) => after[values.indexOf(value)]!),
                  [to],
                );
                const sent = new FormData(form).getAll("invoice").join();
                const shown = [...document.querySelectorAll("label")]
                  .filter((label) => label.querySelector(".k2-mark [data-checked], .k2-chip[data-pressed]"))
                  .map((label) => label.querySelector("input")!.value)
                  .join();
                if (sent !== to || shown !== to || !form.checkValidity())
                  found.push(`${from} to ${to}, ${order}, mix ${mix}: shows ${shown} sends ${sent}`);
              }
        return found;
      });
      expect(wrong).toEqual([]);
    }));

test("a line that can change keeps the height of the longer one, also when only one of them is stronger", () =>
  withScene(
    { kind: "points", lang: "en", options: "plain", value: ["b"] },
    async (page) => {
      const show = (which: "quiet" | "strong") =>
        page.evaluate((which) => {
          const quiet = "As before";
          const strong = {
            icon: "map-pin",
            strong: "Different address, which needs far more room than the line before",
            text: "3 Harbour Street",
          };
          const [meta, reserve] = which === "quiet" ? [quiet, strong] : [strong, quiet];
          window.__choice.setOptions((all) => all.map((one) => ({ value: one.value, label: one.label, meta, reserve })));
        }, which);
      const heights = async () => {
        await settled(page);
        return page.locator("label").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
      };
      await show("quiet");
      const quiet = await heights();
      expect(await card(page, "a").innerText()).toBe("Option a\nAs before");
      await show("strong");
      expect(await heights()).toEqual(quiet);
    },
    { width: 320 },
  ));
