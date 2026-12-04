import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-shortcuts.client";
import { measureV2Layout } from "./testing";

// A status row that names its column's keys (test/v2-status-shortcuts.client.tsx): keycaps and a quiet word each, at
// the end of the statement and before the filter. They take only what the lead leaves, on one line, the later ones
// giving way whole; a touch screen does not show them, and nothing else in the row moves for that.

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-shortcuts.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async <T>(width: number, touch: boolean, run: (page: Page) => Promise<T>): Promise<T> => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    // the page sees the pointer it was given
    expect(await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)").matches)).toBe(touch);
    const result = await run(page);
    expect(errors).toEqual([]);
    return result;
  } finally {
    await page.close();
  }
};

type Box = { left: number; right: number; top: number; bottom: number };

/** The row's height and parts, and each shortcut: in sight and whole inside its group's one line, or not. */
const read = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("[data-k2-part='StatusRow']")!;
    const box = (element: Element | null | undefined): Box | null => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    const lead = row.querySelector<HTMLElement>(".k2-status-lead")!;
    const group = row.querySelector<HTMLElement>(".k2-status-keys")!;
    const strip = group.getBoundingClientRect();
    const keys = [...group.querySelectorAll<HTMLElement>(":scope > .k2-status-key")].map((key) => {
      const r = key.getBoundingClientRect();
      const shown =
        group.checkVisibility() &&
        r.width > 0 &&
        r.left >= strip.left - 0.5 &&
        r.right <= strip.right + 0.5 &&
        r.top >= strip.top - 0.5 &&
        r.bottom <= strip.bottom + 0.5;
      return {
        label: [...key.childNodes]
          .filter((node) => node.nodeType === 3)
          .map((node) => node.textContent)
          .join(""),
        shown,
      };
    });
    const label = group.querySelector<HTMLElement>(".k2-status-key");
    return {
      height: Math.round(row.getBoundingClientRect().height),
      row: box(row)!,
      lead: { box: box(lead)!, cut: lead.scrollWidth > lead.clientWidth + 0.5 },
      group: group.checkVisibility() ? box(group) : null,
      end: box(row.querySelector(".k2-bar-end > .k2-btn")),
      keys,
      colour: label ? getComputedStyle(label).color : "",
    };
  });

const axe = async (page: Page) => {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async () => {
    const result = await window.axe!.run("[data-k2-part='StatusRow']", {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
    return result.violations.map((found) => found.id);
  });
};

test("at 1440 the shortcuts stand whole at the end of the statement, before the filter, in a quiet colour", async () => {
  await withPage(1440, false, async (page) => {
    const found = await read(page);
    expect(found.height).toBe(52);
    expect(found.lead.cut).toBe(false);
    expect(found.keys).toEqual([
      { label: "Wählen", shown: true },
      { label: "Auf- und zuklappen", shown: true },
      { label: "Übernehmen", shown: true },
    ]);
    // after the lead, right before the filter: the end of the start
    expect(found.group!.left).toBeGreaterThan(found.lead.box.right);
    expect(found.group!.right).toBeLessThanOrEqual(found.end!.left);
    expect(found.end!.left - found.group!.right).toBeLessThanOrEqual(24);
    // the muted colour of the figures' words, not the text's
    const muted = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--k2-muted)";
      document.querySelector(".k2-ui")!.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    });
    expect(found.colour).toBe(muted);
    // both keyboards' caps of ⌘ ↵ are in the page; without an Apple keyboard named on <html> the other ones show
    const caps = await page.evaluate(() => {
      const shown = (selector: string) => [...document.querySelectorAll(selector)].map((key) => key.checkVisibility());
      return {
        other: shown(".k2-status-key [data-k2-kbd-other] .k2-kbd-key"),
        apple: shown(".k2-status-key [data-k2-kbd-apple] .k2-kbd-key"),
      };
    });
    expect(caps).toEqual({ other: [true, true], apple: [false, false] });
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});

test("at 390 with a mouse the lead keeps its words, the shortcuts take what is left and give way whole, the later first", async () => {
  await withPage(390, false, async (page) => {
    const found = await read(page);
    expect(found.height).toBe(52);
    expect(found.lead.cut).toBe(false);
    // the shortcuts in sight are the first ones, each whole; the later ones gave way whole
    const seen = found.keys.map((key) => key.shown);
    expect(seen).toEqual(seen.map((_, index) => index < seen.filter(Boolean).length));
    expect(seen[0]).toBe(true);
    expect(seen.at(-1)).toBe(false);
    // between the lead and the filter, which stays whole in the row
    expect(found.group!.left).toBeGreaterThanOrEqual(found.lead.box.right);
    expect(found.group!.right).toBeLessThanOrEqual(found.end!.left);
    expect(found.end!.right).toBeLessThanOrEqual(found.row.right);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await axe(page)).toEqual([]);
  });
});

for (const width of [1440, 390])
  test(`at ${width} a touch screen does not show the shortcuts, and the lead and the filter stand where they stand with a mouse`, async () => {
    const mouse = await withPage(width, false, read);
    const touch = await withPage(width, true, read);
    expect(touch.group).toBeNull();
    expect(touch.keys.every((key) => !key.shown)).toBe(true);
    expect([touch.height, touch.lead, touch.end]).toEqual([mouse.height, mouse.lead, mouse.end]);
  });
