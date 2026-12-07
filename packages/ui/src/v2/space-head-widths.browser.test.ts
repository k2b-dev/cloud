import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-space-head-widths.client";
import type { Widths } from "../../test/v2-space-head-widths.fixture";
import { foldScript } from "./fold-prepaint";

// The Space head beside its item (test/v2-space-head.fixture.tsx) at every width of its list pane from 556 to 1100 px,
// in Onest as the app ships it: the page the server sends, once its script has folded every head before the first
// paint (fold-prepaint.ts), is the page the browser keeps. Width rules for single parts were found wanting one band
// after the other (RV5921b to RV5921d: the open tab wrapped out of sight at 560 to 576, 640 to 700 px, and with longer
// words at 640 to 649 px); so every width is checked, for three lengths of the open tab's words.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const font = (weight: number) =>
  readFileSync(resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`)).toString(
    "base64",
  );
const fonts = [400, 500, 600]
  .map(
    (weight) =>
      `@font-face { font-family: "Onest"; font-weight: ${weight}; src: url(data:font/woff2;base64,${font(weight)}) format("woff2"); }`,
  )
  .join(" ");
const testCss =
  "html, body { margin: 0; } .case { position: relative; height: 120px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

// every 6 px (WebKit, slower to hydrate, every 12 px), and every 3 px where the live head starts to show its people
// (950 to 1010 px): about 20 s in Chromium, 25 s in WebKit
const step = browserName === "webkit" ? 12 : 6;
const panes = [
  ...new Set([
    ...Array.from({ length: Math.floor((1100 - 556) / step) + 1 }, (_, index) => 556 + step * index),
    ...Array.from({ length: 21 }, (_, index) => 950 + 3 * index),
  ]),
].sort((a, b) => a - b);
const labels = ["Tabelle", "Tabellenübersicht", "Projektübersicht"];

let browser: Browser;
let client: string;
let render: (widths: Widths) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-space-head-widths-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-space-head-widths.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("v2-space-head-widths.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** Each case's head: its list pane's width, whether its open tab stands whole on the head's line, and every control in sight with its place. */
const heads = (page: Page) =>
  page.evaluate(() => {
    const found: Record<string, { pane: number; open: boolean; head: string[] }> = {};
    for (const box of document.querySelectorAll<HTMLElement>(".case")) {
      const pane = box.querySelector<HTMLElement>('[data-k2-part="Pane"][aria-label="Aufgaben"]')!;
      const bar = pane.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-bar')!;
      const from = pane.getBoundingClientRect().left;
      // in sight: shown and not cut away whole by a box that clips it (a part that wrapped below a line of its own)
      const inSight = (element: HTMLElement) => {
        const own = element.getBoundingClientRect();
        if (!element.checkVisibility({ visibilityProperty: true }) || own.width < 1) return false;
        for (let around = element.parentElement; around && around !== box; around = around.parentElement) {
          const clip = getComputedStyle(around);
          if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
          const edge = around.getBoundingClientRect();
          if (Math.min(own.right, edge.right) - Math.max(own.left, edge.left) < 1) return false;
          if (Math.min(own.bottom, edge.bottom) - Math.max(own.top, edge.top) < 1) return false;
        }
        return true;
      };
      // the open tab whole: its words on its one line, and its box inside every box that clips it
      const open = [...bar.querySelectorAll<HTMLElement>('.k2-tab[aria-current="page"]')].some((tab) => {
        const own = tab.getBoundingClientRect();
        if (!inSight(tab) || tab.scrollWidth > tab.clientWidth + 0.5) return false;
        for (let around = tab.parentElement; around && around !== box; around = around.parentElement) {
          const clip = getComputedStyle(around);
          if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
          const edge = around.getBoundingClientRect();
          if (own.left < edge.left - 0.5 || own.right > edge.right + 0.5 || own.top < edge.top - 0.5 || own.bottom > edge.bottom + 1.5)
            return false;
        }
        return true;
      });
      const name = (element: HTMLElement) => (element.getAttribute("aria-label") || element.textContent || "").trim();
      const head = [...bar.querySelectorAll<HTMLElement>(".k2-tab, .k2-btn, .k2-chip, .k2-input, .k2-avs, .k2-fbar-results")]
        .filter(inSight)
        .map((element) => {
          const own = element.getBoundingClientRect();
          return `${name(element)} ${Math.round(own.left - from)}+${Math.round(own.width)}`;
        });
      found[box.dataset.case ?? ""] = { pane: Math.round(pane.getBoundingClientRect().width), open, head };
    }
    return found;
  });

for (const open of labels)
  test(`beside an item, "${open}" open, panes of 556 to 1100 px in Onest: the open tab whole before the page is alive, and the server's head the live one`, async () => {
    const widths: Widths = { open, panes };
    const server = render(widths);
    const page = await browser.newPage({ viewport: { width: 2 * Math.max(...panes) + 260, height: 900 } });
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<script>${foldScript}</script><style>${fonts}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-k2-host-navigation><div id="root"></div></body></html>`,
      );
      // the fonts first, as a page whose fonts are at hand: the page's script measures the words in them
      await page.evaluate(() => Promise.all(["400 14px", "500 14px", "600 14px"].map((font) => document.fonts.load(`${font} Onest`))));
      // the server's markup as the browser parses it: its scripts run where they stand
      await page.evaluate((html) => {
        const root = document.getElementById("root")!;
        const range = document.createRange();
        range.selectNodeContents(root);
        root.append(range.createContextualFragment(html));
      }, server.html);
      // settled: the server's page before it is alive is the subject: what its script folded before the first paint
      const sent = await heads(page);
      await page.evaluate((widths) => {
        window.__k2Widths = widths;
      }, widths);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
      await settled(page);
      const live = await heads(page);
      const problems: string[] = [];
      for (const pane of panes) {
        const before = sent[String(pane)]!;
        const after = live[String(pane)]!;
        if (before.pane !== pane) problems.push(`${pane}: the list pane is ${before.pane} px`);
        if (!before.open) problems.push(`${pane}: the open tab is cut before the page is alive (${before.head.join(", ")})`);
        if (JSON.stringify(before) !== JSON.stringify(after))
          problems.push(`${pane}: the head moves as the page comes alive: ${before.head.join(", ")} → ${after.head.join(", ")}`);
      }
      expect({ open, count: problems.length, first: problems.slice(0, 6) }).toEqual({ open, count: 0, first: [] });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
