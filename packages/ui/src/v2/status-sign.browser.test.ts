import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-sign.client";
import { measureV2Layout } from "./testing";

// A status row that says how a list stands (test/v2-status-sign.client.tsx, Pulse's sources): the sign of its state
// before the statement, in its colour, and its key figures, which stay on the phone in the row's one line where they
// fit, whole. The row keeps the mockup's 52 px (44 in a head's block) with or without them.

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
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-sign.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, flags: string, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__k2StatusSign = ${JSON.stringify(flags)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The row's height, its sign and lead on one line, and each figure: in sight, whole, inside the row. */
const read = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("[data-k2-part='StatusRow']")!;
    const box = row.getBoundingClientRect();
    const sign = row.querySelector<HTMLElement>(".k2-status-sign");
    const lead = row.querySelector<HTMLElement>(".k2-status-lead")!.getBoundingClientRect();
    // a figure in sight stands whole in the figures' one line; one that gave way wrapped out of it, whole
    const strip = row.querySelector<HTMLElement>(".k2-status-facts")?.getBoundingClientRect();
    const facts = [...row.querySelectorAll<HTMLElement>(".k2-fact")].map((fact) => {
      const r = fact.getBoundingClientRect();
      const inside =
        !!strip &&
        r.width > 0 &&
        r.left >= strip.left - 0.5 &&
        r.right <= strip.right + 0.5 &&
        r.top >= strip.top - 0.5 &&
        r.bottom <= strip.bottom + 0.5 &&
        r.right <= box.right + 0.5;
      return { text: fact.textContent, shown: getComputedStyle(fact).display !== "none" && inside, below: r.top >= lead.bottom - 1 };
    });
    const signBox = sign?.getBoundingClientRect();
    return {
      height: Math.round(box.height),
      sign: sign
        ? {
            status: sign.dataset.status,
            colour: getComputedStyle(sign).color,
            before: signBox!.right <= lead.left,
            sameLine: Math.abs(signBox!.top + signBox!.height / 2 - (lead.top + lead.height / 2)) <= 1,
            hidden: sign.querySelector(".k2-icon")?.getAttribute("aria-hidden") ?? sign.getAttribute("aria-hidden"),
          }
        : null,
      facts,
      ends: [...row.querySelectorAll<HTMLElement>(".k2-bar-end > .k2-btn")].map((button) => {
        const r = button.getBoundingClientRect();
        return r.width > 0 && r.right <= box.right + 0.5;
      }),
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

for (const flags of ["", "head"])
  test(`at 1440${flags ? " in a head's block" : ""}: the sign stands before the statement in its colour, the figures after it in the one line`, async () => {
    await withPage(1440, flags, async (page) => {
      const found = await read(page);
      expect(found.sign).toEqual({ status: "warn", colour: found.sign!.colour, before: true, sameLine: true, hidden: "true" });
      // the colour of waiting, as a tile's figure has it
      const ink = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--k2-warn-ink)";
        document.querySelector(".k2-ui")!.append(probe);
        const colour = getComputedStyle(probe).color;
        probe.remove();
        return colour;
      });
      expect(found.sign!.colour).toBe(ink);
      expect(found.facts.map((fact) => [fact.text, fact.shown, fact.below])).toEqual([
        ["14 aktuell", true, false],
        ["zuletzt vor 5 Min.", true, false],
      ]);
      expect(found.ends).toEqual([true, true]);
      expect(found.height).toBe(flags ? 44 : 52);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(await axe(page)).toEqual([]);
    });
  });

for (const flags of ["", "head"])
  test(`at 390${flags ? " in a head's block" : ""}: the figures stay in the row's one line where they fit, whole, and the row keeps its height`, async () => {
    await withPage(390, flags, async (page) => {
      const found = await read(page);
      expect(found.sign).toMatchObject({ status: "warn", before: true, sameLine: true });
      // the mockup's one line: 52 px, 44 in a head's block
      expect(found.height).toBe(flags ? 44 : 52);
      // the figures in sight are the first ones, each whole, in the lead's line; the later ones gave way whole
      const seen = found.facts.map((fact) => fact.shown);
      expect(seen).toEqual(seen.map((_, index) => index < seen.filter(Boolean).length));
      expect(found.facts.filter((fact) => fact.shown).every((fact) => !fact.below)).toBe(true);
      // the end is whole and in the row as before, folded where it has no room (bar-fold)
      expect(found.ends.every(Boolean)).toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(await axe(page)).toEqual([]);
    });
  });

test("at 390 a row without figures keeps its one line of 52 px and has no sign", async () => {
  await withPage(390, "plain", async (page) => {
    const found = await read(page);
    expect([found.height, found.sign, found.facts]).toEqual([52, null, []]);
  });
});

// Mail's kept conversations: the select-all box, the lead, two figures and a spark of 30 days as the only part of the
// end, in a head's block. The lead wins: the spark gives way, whole, before the lead is cut for it, so the lead has all
// of the start's room on the phone (Mail's German lead is longer than a phone's row beside the box and ends in "…" at
// its own length, never at the spark's). On a wide screen both stand whole.
for (const width of [390, 1440])
  test(`at ${width} a spark at the end ${width < 1024 ? "gives way before the lead is cut for it" : "stays beside the whole lead"}`, async () => {
    await withPage(width, "spark head", async (page) => {
      const found = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>("[data-k2-part='StatusRow']")!;
        const lead = row.querySelector<HTMLElement>(".k2-status-lead")!;
        const spark = row.querySelector<HTMLElement>(".k2-spark")!;
        // where the lead is cut (at its own length: Mail's German lead is longer than a phone's row in some engines)
        const cut = lead.scrollWidth > lead.clientWidth + 0.5;
        return {
          lead: lead.textContent,
          // a cut lead: the spark that gave way takes none of the row's room from the start
          room: !cut || row.querySelector<HTMLElement>(".k2-bar-end")!.getBoundingClientRect().width <= 8,
          spark: spark.getBoundingClientRect().width > 0 && spark.checkVisibility(),
          facts: [...row.querySelectorAll<HTMLElement>(".k2-fact")].map((fact) => fact.getBoundingClientRect().width > 0),
        };
      });
      expect(found).toEqual({
        lead: "214 aufbewahrte Unterhaltungen",
        room: true,
        spark: width >= 1024,
        facts: [true, true],
      });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  });
