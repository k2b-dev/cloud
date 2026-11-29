import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { axeViolations } from "./testing";

// The shared axe check of `@k2b/ui/v2/testing` (WCAG 2.1 A and AA), on markup ported from a mockup into a Canvas as the
// port standard has it (lane XP's "My work"): a "…" button with no name and a quiet time in a grey that is too light are
// what axe-core reports; the same markup with a name and the token's ink passes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const port = (fixed: boolean) =>
  `<main><h1>My work</h1><div data-k2-canvas><div class="xp-mw" data-port><ul class="xp-lst"><li class="xp-it">` +
  '<a href="#item">Confirm the hall booking</a>' +
  `<span class="xp-when" style="color:${fixed ? "var(--k2-muted)" : "#c8c8cc"}">Thu 26</span>` +
  `<button type="button" class="k2-btn" data-icon-only=""${fixed ? ' aria-label="More actions for “Confirm the hall booking”"' : ""}><i class="ti ti-dots"></i></button>` +
  "</li></ul></div></div></main>";

const open = async (body: string, width: number): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width, height: 600 } });
  await page.setContent(
    `<!doctype html><html lang="en"><head><title>Port</title><style>${css}</style></head><body class="k2-ui">${body}</body></html>`,
  );
  await settled(page);
  return page;
};

for (const width of [1440, 1024, 390])
  test(`at ${width}: axe reports a nameless button and a grey too light for its text, one line each; the fixed port passes`, async () => {
    const broken = await open(port(false), width);
    try {
      const found = await axeViolations(broken);
      expect(found).toEqual([
        // each with axe's own words and the shortest selector of the element it found
        expect.stringMatching(/^button-name \(critical\): Buttons must have discernible text — 1× button$/),
        expect.stringMatching(/^color-contrast \(serious\): .+ — 1× span$/),
      ]);
      // a test scopes the check to a part, and leaves out a rule with its reason
      expect(await axeViolations(broken, { root: "h1" })).toEqual([]);
      expect(await axeViolations(broken, { disable: ["color-contrast"] })).toEqual(found.slice(0, 1));
    } finally {
      await broken.close();
    }
    const fixed = await open(port(true), width);
    try {
      expect(await axeViolations(fixed)).toEqual([]);
      // a whole page also needs its landmarks; this one has them
      expect(await axeViolations(fixed, { page: true })).toEqual([]);
    } finally {
      await fixed.close();
    }
  });
