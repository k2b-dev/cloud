import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tabs-room.client";
import { contrast } from "./colors";
import { measureV2Layout } from "./testing";

// Tabs beside a filled bar end (test/v2-tabs-room.client.tsx, the group record of Accounts): a tab is never cut, and
// the open tab stays on its line. A tab without room hides whole, the first one too, and is an entry of "More"; an open
// tab that would hide takes the place of the last tab before it instead (at 430 px); where not even it has room beside
// "More" (at 390 px with the long end), "More" stands for it. Nothing of the tabs lies over the bar's end.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tabs-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const expectEndColour = async (entry: Locator) => {
  const colours = await entry.evaluate((element) => {
    const icon = element.querySelector("[data-end] > .k2-icon");
    if (!icon) throw new Error("the entry lacks its trailing symbol");
    const label = element.querySelector(".k2-mi-label") ?? element;
    return { label: getComputedStyle(label).color, symbol: getComputedStyle(icon).color };
  });
  expect(colours.symbol).toBe(colours.label);
};

for (const width of [390, 430, 1440])
  for (const relations of [false, true])
    test(`${width} px, open tab ${relations ? "third" : "first"}: no tab is cut, the open tab stays, nothing lies over the end`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        if (relations)
          await page.evaluate(() => {
            window.__k2Relations = true;
          });
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const head = await page.evaluate(() => {
          const nav = document.querySelector(".k2-tabs-nav")!;
          const row = nav.querySelector(".k2-tabs")!.getBoundingClientRect();
          const end = document.querySelector(".k2-bar-end")!.getBoundingClientRect();
          const tabs = [...nav.querySelectorAll<HTMLElement>(".k2-tab")];
          const shown = tabs.filter((tab) => !tab.hasAttribute("data-overflow"));
          const name = (tab: Element) => tab.textContent?.replace(/\s+/g, "") ?? "";
          const leading = nav.querySelector(".k2-tabs > .k2-tab[aria-current] > .k2-icon")!;
          return {
            leadingKeepsAccent: getComputedStyle(leading).color !== getComputedStyle(leading.parentElement!).color,
            cut: shown
              .filter((tab) => {
                const box = tab.getBoundingClientRect();
                const inRow = !tab.closest(".k2-tabs") || (box.right <= row.right + 0.5 && box.top < row.bottom);
                return !inRow || tab.scrollWidth > tab.clientWidth + 1 || box.right > end.left + 0.5;
              })
              .map(name),
            open: tabs
              .filter((tab) => tab.getAttribute("aria-current") === "page")
              .map((tab) => [name(tab), tab.hasAttribute("data-overflow")]),
            shownTabs: shown.filter((tab) => !tab.hasAttribute("data-menu")).map(name),
            overEnd: nav.getBoundingClientRect().right > end.left + 0.5,
          };
        });
        expect(head.cut).toEqual([]);
        expect(head.leadingKeepsAccent).toBe(true);
        const open = relations ? "Relations" : "Members16";
        // from 430 px the open tab has room beside "More", so it stands on the line
        if (width >= 430) expect(head.open).toEqual([[open, false]]);
        // the open tab stays on its line; only where not even it has room beside "More" does "More" stand for it,
        // whole and marked as open, with no other tab before it
        if (head.open.some(([name, hidden]) => name === open && !hidden)) expect(head.open).toEqual([[open, false]]);
        else
          expect([head.shownTabs, head.open.filter(([, hidden]) => !hidden).map(([name]) => String(name).replace(/\+\d+$/, ""))]).toEqual([
            [],
            ["More"],
          ]);
        expect(head.overEnd).toBe(false);
        expect(
          (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems.filter((problem) => problem.includes("k2-tab")),
        ).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

// The real Spaces and Mail accents (their src/config.ts), through Workspace's public pageAccent contract or
// inherited from the page without supplied ink (v2's CSS mix fallback).
// Readable ink must cover page heads, standalone pane heads and the folded tab that stands for the open view.
for (const theme of ["light", "dark"] as const)
  for (const { accent, inherited } of [
    { accent: "#4d7c0f", inherited: false },
    { accent: "#0f766e", inherited: false },
    { accent: undefined, inherited: false },
    { accent: "#4d7c0f", inherited: true },
    { accent: "#0f766e", inherited: true },
  ])
    for (const place of ["page", "pane", "bar"] as const)
      test(`${theme}, ${accent ?? "no app colour"}${inherited ? " inherited" : ""}, ${place}: readable indicator`, async () => {
        const page = await browser.newPage({ viewport: { width: place === "bar" ? 390 : 1440, height: 700 } });
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="en"><head><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="${theme}"${inherited ? ` style="--k2-app:${accent}"` : ""}><div id="root"></div></body></html>`,
          );
          await page.evaluate(
            ({ accent, place }) => {
              window.__k2TabsAccent = accent;
              window.__k2TabsPlace = place === "bar" ? undefined : place;
              window.__k2Relations = true;
              // A long open view cannot fit beside the bar's end, so the real folding logic marks More as current.
              window.__k2TabsFolded = place === "bar";
            },
            { accent: inherited ? undefined : accent, place },
          );
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          await settled(page);
          const found = await page.evaluate((hasAccent) => {
            const tab = document.querySelector<HTMLElement>(".k2-tab[aria-current]:not([data-overflow])")!;
            const style = getComputedStyle(tab);
            const probe = document.createElement("i");
            tab.append(probe);
            const resolve = (token: string) => {
              probe.style.color = `var(${token})`;
              return getComputedStyle(probe).color;
            };
            const expected = resolve(hasAccent ? "--k2-app-text" : "--k2-blue");
            const label = resolve("--k2-text");
            let surface = "";
            for (let parent: Element | null = tab; parent; parent = parent.parentElement) {
              const background = getComputedStyle(parent).backgroundColor;
              if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") {
                surface = background;
                break;
              }
            }
            const canvas = document.createElement("canvas");
            const context = canvas.getContext("2d")!;
            const rgb = (colour: string): [number, number, number] => {
              context.fillStyle = colour;
              context.fillRect(0, 0, 1, 1);
              const pixel = context.getImageData(0, 0, 1, 1).data;
              return [pixel[0]!, pixel[1]!, pixel[2]!];
            };
            const result = {
              indicator: style.borderBottomColor,
              expected,
              ink: rgb(style.borderBottomColor),
              surface: rgb(surface),
              background: surface,
              label: style.color,
              expectedLabel: label,
              thickness: style.borderBottomWidth,
              more: tab.hasAttribute("data-menu"),
              height: (tab.closest(".k2-bar") ?? tab.closest(".k2-tabs-nav"))!.getBoundingClientRect().height,
            };
            probe.remove();
            return result;
          }, accent !== undefined);
          console.info(
            `Tab indicator ${theme} ${accent ?? "blue"}${inherited ? " inherited" : ""} ${place}: ${found.indicator} on ${found.background}, ${contrast(found.ink, found.surface).toFixed(2)}:1`,
          );
          expect(found.indicator).toBe(found.expected);
          expect(found.label).toBe(found.expectedLabel);
          expect(found.thickness).toBe("2px");
          expect(found.more).toBe(place === "bar");
          expect(found.height).toBe(place === "pane" || place === "bar" ? 44 : 56);
          expect(found.background).not.toBe("");
          expect(contrast(found.ink, found.surface)).toBeGreaterThanOrEqual(3);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });

for (const width of [1440, 390])
  test(`${width} px: trailing tab symbols are quiet, named only by the app, and follow folded tabs into More without changing height`, async () => {
    const pages = [];
    const heights: number[] = [];
    try {
      for (const marked of [false, true]) {
        const page = await browser.newPage({ viewport: { width, height: 700 } });
        pages.push(page);
        page.setDefaultTimeout(2000);
        const errors = pageErrors(page);
        const dist = resolve(import.meta.dir, "../../dist");
        await page.route("http://k2-tabs.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          });
        });
        await page.goto("http://k2-tabs.test/");
        await page.evaluate((value) => {
          window.__k2TabSymbols = value ? "marked" : "plain";
        }, marked);
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await page.evaluate(async () => {
          await Promise.all(["400 12px", "500 14px"].map((font) => document.fonts.load(`${font} 'IBM Plex Sans'`)));
          await document.fonts.load('16px "tabler-icons"');
        });
        await settled(page);
        heights.push(await page.locator('[data-slot="head"]').evaluate((head) => head.getBoundingClientRect().height));
        const nav = page.getByRole("navigation", { name: "Kundenansichten" });
        expect(await nav.locator('.k2-tab[href="?view=orders"] .k2-hidden-text').count()).toBe(0);
        expect(await nav.getByRole("button", { name: "Übersicht", exact: true }).count()).toBe(1);
        if (!marked) {
          expect(await nav.locator(".k2-hidden-text").count()).toBe(0);
          expect(await nav.locator('.k2-icon[data-tone="muted"]').count()).toBe(0);
        } else {
          const decorative = nav.getByRole("link", { name: "Bestellungen", exact: true });
          expect(await decorative.locator('.ti-star[aria-hidden="true"]').count()).toBe(1);
          expect(await decorative.locator(".k2-hidden-text").count()).toBe(0);
          await expectEndColour(decorative);
          await hoverInPlace(decorative);
          await settled(page);
          await expectEndColour(decorative);
          await decorative.focus();
          await settled(page);
          await expectEndColour(decorative);
          let leaving = nav.getByRole("link", { name: /Rechnungen.*öffnet eine andere Seite/ });
          if (width === 390) {
            expect(await nav.locator('.k2-tab[href="/invoices"]').getAttribute("data-overflow")).toBe("");
            await nav.getByRole("button", { name: /Mehr/ }).click();
            leaving = page.getByRole("menuitem", { name: /Rechnungen.*öffnet eine andere Seite/ });
            await leaving.waitFor();
            await settled(page);
          }
          expect(await leaving.count()).toBe(1);
          await leaving.waitFor({ state: "visible" });
          const arrow = leaving.locator('.ti-arrow-up-right[aria-hidden="true"]');
          expect(await arrow.count()).toBe(1);
          await expectEndColour(leaving);
          expect(await leaving.evaluate((entry) => entry.textContent)).toMatch(/Rechnungen\s*12, öffnet eine andere Seite/);
          expect(
            await arrow.evaluate((icon) => {
              const box = icon.getBoundingClientRect();
              const parent = icon.parentElement!.getBoundingClientRect();
              return box.width === 16 && box.height === 16 && box.right <= parent.right && box.bottom <= parent.bottom;
            }),
          ).toBe(true);
          expect(
            (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems.filter((problem) => problem.includes("k2-tab")),
          ).toEqual([]);
          if (width === 390) {
            await page.keyboard.press("Escape");
            await page.waitForFunction(() => !document.querySelector(".k2-menu"));
          }
          await page.evaluate(() => window.__k2ActivateSymbolTab?.());
          await settled(page);
          expect(await decorative.getAttribute("aria-current")).toBe("page");
          await expectEndColour(decorative);
        }
        expect(errors).toEqual([]);
      }
      expect(heights[1]).toBe(heights[0]);
    } finally {
      for (const page of pages) await page.close();
    }
  });
