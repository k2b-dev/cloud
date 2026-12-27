import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type { Around, Inside, Kind } from "../../test/escape-order.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// What opened last gets Escape first (#6741, #6742). The order in which things opened decides, not what they are, so this
// goes through every pair: what is open, and what was opened from inside it. Each pair runs on the page itself, where no
// layer of v2 is open below, and in a v2 dialog. A window, a popover, a list and an unfolded row hear the key in
// different places, and each pair of them once had its own way to go wrong.

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let script: string;
beforeAll(async () => {
  [script, browser] = await Promise.all([bundleV2Entry("escape-order.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const arounds: Around[] = ["window", "own window", "dialog", "classic dialog", "lightbox", "popover", "row", "entry"];
const insides: Inside[] = ["combobox", "select", "menu", "v2 menu", "people", "emoji"];
const isInside = (kind: Kind | undefined): kind is Inside => insides.some((inside) => inside === kind);

const typed = (level: number) => `Typed in level ${level}`;
/** What a person sees, in one line: the levels that are there with their text, an open list, and where the focus is. */
const read = async (page: Page) => {
  await settled(page);
  const { texts, list, focus } = await page.evaluate(() => {
    const focused = document.activeElement;
    const place = focused?.closest<HTMLElement>("[data-opener], [data-level]")?.dataset;
    return {
      texts: [...document.querySelectorAll<HTMLElement>("[data-level]")]
        .sort((a, b) => Number(a.dataset.level) - Number(b.dataset.level))
        .map((level) => level.querySelector<HTMLInputElement>(":scope > input")?.value ?? ""),
      list: [...document.querySelectorAll("[role=listbox], [role=menu], .k2b-avatar-stack__rows, .k2b-emoji-picker-popover")].some((list) =>
        list.checkVisibility(),
      ),
      focus: place?.opener ? `control ${place.opener}` : place?.level ? `text ${place.level}` : (focused?.tagName ?? "nothing"),
    };
  });
  return line(
    texts.map((text, level) => (text === typed(level) ? level : `${level} without its text`)),
    list,
    focus,
  );
};
const line = (levels: (number | string)[], list: boolean, focus: string) =>
  `levels ${levels.join(" ")}${list ? ", a list" : ""}, focus on ${focus}`;

/** What opens each kind, where it is not the only button. */
const controls: Partial<Record<Kind, string>> = {
  row: ".k2-row-expand:visible",
  entry: ".k2-event-toggle",
  combobox: "input",
  select: "input:not([type=hidden])",
};
/** Opens the chain with the keyboard, each thing from inside the one before, with something typed in every level. */
const open = async (page: Page, chain: Kind[]) => {
  await page.mouse.move(5, 890);
  await page.evaluate((next) => window.chain(next), chain);
  await page.getByLabel("Text 0").fill(typed(0));
  for (const [level, kind] of chain.entries()) {
    const opener = page.locator(`[data-opener="${level}"]`);
    await opener
      .locator(controls[kind] ?? "button")
      .first()
      .focus();
    if (kind === "combobox") await page.keyboard.type("al");
    else if (kind !== "select") await page.keyboard.press("Enter");
    // after a press on its edge the focus is on the picker itself, and only the browser closes it then
    if (kind === "emoji") await page.locator(".k2b-emoji-picker-popover").click({ position: { x: 2, y: 2 } });
    else if (isInside(kind))
      await page.locator("[role=option]:visible, [role=menuitem]:visible, .k2b-avatar-stack__row:visible").first().waitFor();
    else await page.getByLabel(`Text ${level + 1}`).fill(typed(level + 1));
    await settled(page);
  }
};

/** Opens the chain and closes it with Escape, one press for each thing in it, the last one first. */
const closesOneByOne = async (page: Page, chain: Kind[]) => {
  await open(page, chain);
  const last = chain.at(-1);
  const top = isInside(last) ? chain.length - 1 : chain.length;
  const levels = (up: number) => Array.from({ length: up + 1 }, (_, level) => level);
  const expected: string[] = [];
  if (isInside(last)) expected.push(line(levels(top), false, `control ${top}`));
  // a text that nobody chose from the list goes back to the one before, which takes one Escape of its own
  if (last === "combobox") expected.push(line(levels(top), false, `control ${top}`));
  // each thing that closes gives the focus back to the control it was opened with
  for (let level = top - 1; level >= 0; level--) expected.push(line(levels(level), false, `control ${level}`));

  const first = await read(page);
  const seen: string[] = [];
  for (const _ of expected) {
    await page.keyboard.press("Escape");
    seen.push(await read(page));
  }
  await page.evaluate(() => window.chain());
  await settled(page);
  expect({ chain, all: first.startsWith(line(levels(top), isInside(last), "")), seen }).toEqual({ chain, all: true, seen: expected });
};
/** Goes through all chains, so a rule that breaks several of them shows them together. */
const closeOneByOne = async (chains: Kind[][]) => {
  const wrong: string[] = [];
  const left = [...chains];
  // A page goes on with the next chain, because each one ends with everything closed; after a wrong one comes a new page.
  const worker = async () => {
    while (left.length > 0)
      await withPage(left[0]?.[0] === "sheet" ? 390 : 1440, async (page) => {
        for (let chain = left.shift(); chain; chain = left.shift()) {
          try {
            await closesOneByOne(page, chain);
          } catch (error) {
            wrong.push(`${chain.join(", ")}: ${error instanceof Error ? error.message : error}`);
            return;
          }
        }
      });
  };
  // most of the time a page waits for its next frame, so three of them share the browser
  await Promise.all([worker(), worker(), worker()]);
  expect(wrong).toEqual([]);
};

/** These stand at the end of the page, so nothing in them is inside what opened them. */
const apart: Kind[] = ["window", "own window", "classic dialog"];
const modal: Kind[] = ["classic dialog", "lightbox"];
const popovers: Kind[] = ["popover", "menu", "people", "emoji"];
/**
 * What the browser lets stand above each other. A native popover closes as soon as a native popover or a native modal
 * dialog opens outside of it, and nobody reaches a window behind a native modal dialog. Escape has no part in either.
 */
const possible = (chain: Kind[]) =>
  chain.every((kind, index) => {
    const before = chain.slice(0, index);
    const popover = before.findIndex((each) => popovers.includes(each));
    // on a phone the people open in a modal dialog of their own
    const leaves = (each: Kind) => apart.includes(each) || (each === "people" && chain[0] === "sheet");
    const outside = popover >= 0 && chain.slice(popover + 1, index + 1).some(leaves);
    if (outside && (popovers.includes(kind) || modal.includes(kind))) return false;
    return !(kind.endsWith("window") && before.some((each) => modal.includes(each)));
  });
const from = (under: Kind[], aboves: Kind[] = [...arounds, ...insides]) =>
  closeOneByOne(aboves.map((above) => [...under, above]).filter(possible));

describe("what opened last closes first", () => {
  for (const below of arounds) {
    test(`from the page: ${below}`, () => from([below]), 90_000);
    test(`from a dialog: ${below}`, () => from(["dialog", below]), 90_000);
  }
  // These let everything around them wait for what they hold, so the order among the things they hold counts too.
  for (const base of ["row", "entry", "sheet"] as const)
    for (const below of arounds) test(`from the details of: ${base}, ${below}`, () => from([base, below]), 90_000);
  for (const under of [[], ["dialog"]] satisfies Kind[][])
    test(
      `a popover between two windows: ${["page", ...under].join(", ")}`,
      () => from([...under, "window", "popover"], ["window"]),
      90_000,
    );
});
