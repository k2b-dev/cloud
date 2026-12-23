import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let markup: string;
let client: string;
beforeAll(async () => {
  [browser, markup, client] = await Promise.all([launchBrowser(), serverMarkup("../v2-number-links"), demoBundle("../v2-number-links")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("retargeting a list link cannot invalidate ancestors through an href attribute test", () => {
  // A URL change keeps the link a link. Match :any-link in relational selectors.
  expect(css).not.toMatch(/:has\([^{}()]*\[href\]/);
});

test("the server sends number targets once and leaves state and linked tile content alone", () => {
  for (const href of ["#accounts", "#documents", "#unread", "#today", "#archive", "#tables", "#projects"])
    expect(markup.match(new RegExp(`href="${href}"`, "g"))).toHaveLength(1);
  for (const href of ["#waiting", "#delayed", "#low", "#active"]) expect(markup).not.toContain(`href="${href}"`);
  expect(markup).not.toContain("Open documents");
});

for (const width of [1440, 390])
  test(`${width}: number links keep a quiet target, work by keyboard and skip clipped facts`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://number-links.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://number-links.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.locator("#root").evaluate((root) => {
            root.replaceChildren();
          });
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const links = await page.locator(".k2-number-link[href]").evaluateAll((links) =>
          links.map((link) => {
            const box = link.getBoundingClientRect();
            let top = box.top,
              bottom = box.bottom;
            for (let parent = link.parentElement; parent; parent = parent.parentElement) {
              if (["hidden", "clip", "auto", "scroll"].includes(getComputedStyle(parent).overflowY)) {
                const clip = parent.getBoundingClientRect();
                top = Math.max(top, clip.top);
                bottom = Math.min(bottom, clip.bottom);
              }
            }
            return {
              arrow: link.querySelector("[aria-hidden=true]")?.textContent,
              ink: getComputedStyle(link).color === getComputedStyle(link.parentElement!).color,
              underline: getComputedStyle(link).textDecorationLine,
              width: box.width,
              height: box.height,
              visibleHeight: Math.max(0, bottom - top),
            };
          }),
        );
        expect(links).toHaveLength(6);
        if (width === 390)
          for (const link of links) {
            expect(link.width).toBeGreaterThanOrEqual(24);
            expect(link.height).toBeGreaterThanOrEqual(24);
            if (link.visibleHeight > 0) expect(link.visibleHeight).toBeGreaterThanOrEqual(24);
          }
        expect(links.every((link) => link.arrow === "›" && link.ink && link.underline === "none")).toBe(true);
      }
      const clipped = await page.locator(".k2-status-facts > .k2-fact").evaluateAll((facts) =>
        facts.map((fact) => ({
          away: fact.getBoundingClientRect().top >= fact.parentElement!.getBoundingClientRect().bottom - 1,
          inert: (fact as HTMLElement).inert,
        })),
      );
      expect(clipped.every((fact) => fact.away === fact.inert)).toBe(true);
      if (width === 390) expect(clipped.some((fact) => fact.away)).toBe(true);
      await page.getByRole("link", { name: "Accounts: 128", exact: true }).focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => location.hash === "#accounts");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

for (const width of [1440, 390])
  test(`${width}: long number links clip words before the chevron and keep touch targets without taller rows`, async () => {
    const [longMarkup, longClient] = await Promise.all([serverMarkup("../v2-number-links-long"), demoBundle("../v2-number-links-long")]);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.route("http://number-links-long.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${longMarkup}</div></body></html>`,
            });
      });
      await page.goto("http://number-links-long.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const read = () =>
        // a figure's value stands in its held place (`.k2-held`), which has no box: the link is measured in its `b`
        page.locator(".k2-status-lead > a, .k2-figure b > .k2-held > a, .k2-tile-stat > a").evaluateAll((links) =>
          links.map((link) => {
            const box = link.getBoundingClientRect();
            let around = link.parentElement!;
            while (getComputedStyle(around).display === "contents") around = around.parentElement!;
            const parent = around.getBoundingClientRect();
            const value = link.querySelector(".k2-number-link-value");
            const arrow = link.querySelector("[aria-hidden]")?.getBoundingClientRect();
            return {
              width: box.width,
              height: box.height,
              parentWidth: parent.width,
              textWidth: value?.clientWidth ?? 0,
              textFull: value?.scrollWidth ?? 0,
              ellipsis: value ? getComputedStyle(value).textOverflow : "none",
              arrowVisible: !!arrow && arrow.right <= parent.right + 1 && arrow.left >= parent.left,
            };
          }),
        );
      let serverBoxes: Awaited<ReturnType<typeof read>> | undefined;
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.locator("#root").evaluate((root) => {
            root.replaceChildren();
          });
          await page.addScriptTag({ content: longClient });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const boxes = await read();
        console.info("number-link boxes", width, JSON.stringify(boxes));
        if (serverBoxes) expect(boxes).toEqual(serverBoxes);
        else serverBoxes = boxes;
        expect(boxes).toHaveLength(3);
        for (const box of boxes) {
          expect(box.width).toBeLessThanOrEqual(width);
          expect(box.textWidth).toBeGreaterThan(24);
          expect(box.ellipsis).toBe("ellipsis");
          expect(box.arrowVisible).toBe(true);
          expect(box.height).toBeGreaterThanOrEqual(24);
        }
        expect(boxes[0]!.textFull).toBeGreaterThan(boxes[0]!.textWidth);
        if (width === 390) for (const box of boxes) expect(box.textFull).toBeGreaterThan(box.textWidth);
        const heights = await page
          .locator("[data-k2-part=StatusRow], .k2-tile-stat")
          .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
        expect(heights[0]).toBe(52);
        expect(heights[1]).toBe(52);
        expect(heights[2]).toBe(heights[3]);
        // a stat never leaves its tile, linked or not
        const stats = await page.locator(".k2-tile-stat").evaluateAll((stats) =>
          stats.map((stat) => ({
            over: stat.getBoundingClientRect().right - stat.closest(".k2-tile")!.getBoundingClientRect().right,
            cut: (stat.querySelector(".k2-number-link-value, .k2-tile-stat-label") as HTMLElement).scrollWidth > 0,
          })),
        );
        expect(stats).toHaveLength(2);
        for (const stat of stats) expect(stat.over).toBeLessThanOrEqual(0);
        // the sign of a large figure stands in the middle of its number, as beside the status row's lead
        const offsets = await page.locator(".k2-figures-value a, .k2-status-lead > a").evaluateAll((links) =>
          links.map((link) => {
            const middle = (element: Element) => {
              const box = element.getBoundingClientRect();
              return (box.top + box.bottom) / 2;
            };
            return Math.abs(middle(link.querySelector("[aria-hidden]")!) - middle(link.querySelector(".k2-number-link-value")!));
          }),
        );
        for (const offset of offsets) expect(offset).toBeLessThanOrEqual(1);
      }
    } finally {
      await page.close();
    }
  });

for (const width of [1440, 390])
  test(`${width}: a linked lead with room shows all its words and breaks no layout rule (#5198)`, async () => {
    const [leadMarkup, leadClient] = await Promise.all([serverMarkup("../v2-number-links-lead"), demoBundle("../v2-number-links-lead")]);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://number-links-lead.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${leadMarkup}</div></body></html>`,
            });
      });
      await page.goto("http://number-links-lead.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.locator("#root").evaluate((root) => {
            root.replaceChildren();
          });
          await page.addScriptTag({ content: leadClient });
          await page.waitForFunction(() => window.__mounted === true);
        }
        await settled(page);
        const leads = await page.locator(".k2-status-lead > a").evaluateAll((links) =>
          links.map((link) => {
            const value = link.querySelector<HTMLElement>(".k2-number-link-value")!;
            return { cut: value.scrollWidth - value.clientWidth, height: link.getBoundingClientRect().height };
          }),
        );
        expect(leads).toEqual([
          { cut: 0, height: 24 },
          { cut: 0, height: 24 },
        ]);
        expect(
          await page.locator("[data-k2-part=StatusRow]").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height)),
        ).toEqual([52, 52]);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
