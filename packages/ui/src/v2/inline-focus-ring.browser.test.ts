import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-inline-ring.client";

// The focus ring of every control in a line of things (`Inline`) stands whole, also in an `Inline` inside another (W9 in
// #4415: the "Hinzufügen" of Cloud's people picker showed its ring only at its sides; the line cut it above and below).
// The keyboard walks test/v2-inline-ring.client.tsx at 1440 and 390 px; each ring (its outline or its outer shadow)
// must lie inside the clip of every box up to the page (its overflow clip or its clip path), in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-inline-ring.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The focused control: its name, how far its ring reaches out of it, and each side a box cuts it on. */
const focusedRing = () => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement) || !focused.closest(".k2-inline")) return null;
  const style = getComputedStyle(focused);
  let reach = 0;
  if (style.outlineStyle !== "none") {
    // an `auto` outline paints its own ring of about 2 px however thin its width says
    const width =
      style.outlineStyle === "auto" ? Math.max(2, Number.parseFloat(style.outlineWidth)) : Number.parseFloat(style.outlineWidth);
    reach = Math.max(reach, width + Number.parseFloat(style.outlineOffset));
  }
  for (const shadow of style.boxShadow === "none" ? [] : style.boxShadow.split(/,(?![^(]*\))/)) {
    if (shadow.includes("inset")) continue;
    const [x = 0, y = 0, blur = 0, spread = 0] = [...shadow.replace(/\([^)]*\)/g, "").matchAll(/(-?[\d.]+)px/g)].map((match) =>
      Number(match[1]),
    );
    reach = Math.max(reach, Math.max(Math.abs(x), Math.abs(y)) + blur + spread);
  }
  const box = focused.getBoundingClientRect();
  const ring = { left: box.left - reach, right: box.right + reach, top: box.top - reach, bottom: box.bottom + reach };
  const cuts: string[] = [];
  for (let parent = focused.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const clips = getComputedStyle(parent);
    const outer = parent.getBoundingClientRect();
    const name = parent.classList[0] ?? parent.tagName.toLowerCase();
    // a clip path `inset(…)` cuts at the border box moved in by its lengths (out where they are negative)
    const inset = /^inset\(([^)]*)\)/.exec(clips.clipPath)?.[1];
    if (inset) {
      const [top = 0, right = top, bottom = top, left = right] = [...inset.matchAll(/(-?[\d.]+)px/g)].map((match) => Number(match[1]));
      if (ring.left < outer.left + left - 0.5) cuts.push(`left by ${name}`);
      if (ring.right > outer.right - right + 0.5) cuts.push(`right by ${name}`);
      if (ring.top < outer.top + top - 0.5) cuts.push(`top by ${name}`);
      if (ring.bottom > outer.bottom - bottom + 0.5) cuts.push(`bottom by ${name}`);
    }
    if (clips.overflowX === "visible" && clips.overflowY === "visible") continue;
    const margin =
      clips.overflowX === "clip" || clips.overflowY === "clip" ? Number.parseFloat(clips.getPropertyValue("overflow-clip-margin")) || 0 : 0;
    const edge = {
      left: outer.left + parent.clientLeft - margin,
      top: outer.top + parent.clientTop - margin,
      right: outer.left + parent.clientLeft + parent.clientWidth + margin,
      bottom: outer.top + parent.clientTop + parent.clientHeight + margin,
    };
    if (clips.overflowX !== "visible" && ring.left < edge.left - 0.5) cuts.push(`left by ${name}`);
    if (clips.overflowX !== "visible" && ring.right > edge.right + 0.5) cuts.push(`right by ${name}`);
    if (clips.overflowY !== "visible" && ring.top < edge.top - 0.5) cuts.push(`top by ${name}`);
    if (clips.overflowY !== "visible" && ring.bottom > edge.bottom + 0.5) cuts.push(`bottom by ${name}`);
  }
  return { at: (focused.textContent ?? focused.getAttribute("aria-label") ?? "").trim(), reach, cuts };
};

for (const width of [1440, 390])
  test(`${width} px: the focus ring of every control in a line of things stands whole, also in a line inside a line`, async () => {
    const phone = width < 1024;
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const seen: NonNullable<ReturnType<typeof focusedRing>>[] = [];
      // the keyboard's way through the lines, once: the chip's ×, "Hinzufügen", "Freigeben" and "Gruppe hinzufügen",
      // which starts its line with its surface and ring past the edge (`flush`)
      for (let step = 0; step < 4; step++) {
        await page.keyboard.press("Tab");
        await settled(page);
        const ring = await page.evaluate(focusedRing);
        if (ring) seen.push(ring);
      }
      expect(seen.map((ring) => ring.at)).toContain("Hinzufügen");
      expect(seen.map((ring) => ring.at)).toContain("Gruppe hinzufügen");
      expect(seen.filter((ring) => ring.reach <= 0).map((ring) => ring.at)).toEqual([]);
      expect(seen.filter((ring) => ring.cuts.length > 0).map((ring) => `${ring.at}: ${ring.cuts.join(", ")}`)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
