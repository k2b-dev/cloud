import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../test/browser";
import { islandPage, shipped, testIslandRecipes } from "../../test/v2-islands.browser-suite";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

// Neighbouring primitives keep their spacing and lines beside up to three empty islands in a row and in an island of
// their own, and real content between two of a kind still takes it away, as without islands.
test("groups, fields and cells keep their spacing beside empty islands, and content between them still counts", async () => {
  const empty = (count: number) => "<solid-island></solid-island>".repeat(count);
  const notice = '<div class="k2-notice">Hinweis</div>';
  for (const count of [0, 1, 2, 3])
    for (const between of ["", notice])
      for (const wrapped of [false, true]) {
        const second = (html: string) => (wrapped ? `<solid-client>${html}</solid-client>` : html);
        const gap = `${empty(count)}${between}${between ? empty(count) : ""}`;
        const html =
          `<div class="k2-sec"><div class="k2-sh"><h3>Titel</h3></div><section class="k2-group" id="g1"></section>${gap}${second('<section class="k2-group" id="g2"></section>')}</div>` +
          `<div class="k2-sec"><div class="k2-field" id="f1"></div>${gap}${second('<div class="k2-field" id="f2"></div>')}</div>` +
          `<div class="k2-cells"><div class="k2-cell" id="c1"></div>${empty(count)}${second('<div class="k2-cell" id="c2"></div>')}</div>`;
        const opened = await islandPage(browser, shipped, `<div style="display:block">${html}</div>`, 1440);
        try {
          const look = await opened.evaluate(() => {
            const style = (id: string) => getComputedStyle(document.getElementById(id)!);
            return [style("g2").marginTop, style("f2").marginTop, style("c1").borderLeftWidth, style("c2").borderLeftWidth];
          });
          const spaced = between ? "0px" : "12px";
          expect(look, `${count} empty, ${between ? "a notice between" : "neighbours"}, ${wrapped ? "in an island" : "plain"}`).toEqual([
            spaced,
            spaced,
            "0px",
            "1px",
          ]);
        } finally {
          await opened.close();
        }
      }
}, 90_000);

test("the initial tabular search hides only the adjacent bar in the workspace head across islands", async () => {
  const bar = '<div class="k2-bar"></div>';
  const canvas = '<div class="k2-canvas"></div>';
  const head = (content: string) => `<div class="k2-slot" data-slot="head">${content}</div>`;
  const gap = "<solid-island></solid-island>".repeat(3);
  const html =
    '<div class="k2-ws-main">' +
    head(bar + gap + `<solid-client>${canvas}</solid-client>`) +
    '<div class="k2-split"><section class="k2-pane" data-tabular-first data-tabular>' +
    head(bar + canvas) +
    "</section></div></div>";
  const opened = await islandPage(browser, shipped, html, 1440);
  try {
    const hidden = () =>
      opened.locator(".k2-bar, .k2-canvas").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display === "none"));
    expect(await hidden()).toEqual([true, false, false, false]);
    await opened
      .locator("solid-island")
      .first()
      .evaluate((node) => node.append(document.createElement("span")));
    expect(await hidden()).toEqual([false, false, false, false]);
    await opened
      .locator("solid-island")
      .first()
      .evaluate((node) => node.replaceChildren());
    await opened.locator(".k2-pane").evaluate((node) => node.removeAttribute("data-tabular"));
    expect(await hidden()).toEqual([false, true, false, false]);
  } finally {
    await opened.close();
  }
});

// Only one of the two buttons may empty a search: the browser's own, or the one that the field brings along. The end of
// a field can stand in an island, and it comes and goes while a person types.
test("a search hides the browser's button exactly while it has a button of its own, also when its end changes", async () => {
  const end = (content: string) => `<span class="k2-input-end">${content}</span>`;
  const own = end('<button class="k2-btn" data-variant="text">Clear</button>');
  const island = (content: string) => `<solid-client>${content}</solid-client>`;
  const field = (rest: string) => `<div class="k2-input" data-search="" style="width:320px"><input type="search">${rest}</div>`;
  const opened = await islandPage(browser, shipped, `<div style="display:block">${field("")}</div>`, 1440);
  try {
    /** Whether a press where the browser draws its button empties the field. */
    const browserButton = async () => {
      const input = opened.locator("input");
      await input.fill("Ada");
      await settled(opened);
      const box = (await input.boundingBox())!;
      await opened.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
      return (await input.inputValue()) === "";
    };
    const show = (rest: string) => opened.locator(".k2-input").evaluate((node, html) => (node.outerHTML = html), field(rest));
    expect(await browserButton()).toBe(true);
    for (const [name, rest, shown] of [
      ["a unit at the end", end("kg"), true],
      ["a button of its own", own, false],
      ["a button of its own in an island", island(own), false],
    ] as const) {
      await show(rest);
      expect(await browserButton(), name).toBe(shown);
    }
    await opened.locator(".k2-input-end").evaluate((node) => node.before(document.createElement("i")));
    expect(await browserButton(), "something came before the end in its island").toBe(false);
    await opened.locator("solid-client").evaluate((node) => node.replaceChildren());
    expect(await browserButton(), "the button of its own went").toBe(true);
    await opened.locator("solid-client").evaluate((node, html) => (node.innerHTML = html), own);
    expect(await browserButton(), "the button of its own came back").toBe(false);
  } finally {
    await opened.close();
  }
}, 30_000);

testIslandRecipes(1440, () => browser);
