import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import "../../test/solid-ssr-preload";
import { hairline, heights, textEdge } from "./tokens";

const { Bar, Button, Input, Pane, StatusRow, Tabs, Workspace } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

const bar = (tabs = false) =>
  createComponent(Bar, {
    get start() {
      return tabs ? createComponent(Tabs, { label: "Views", items: [{ label: "All", current: true, href: "#all" }] }) : undefined;
    },
    get end() {
      return [
        createComponent(Button, { children: "View" }),
        createComponent(Input, { type: "search", label: "Search", icon: "search" }),
        createComponent(Button, { icon: "dots", label: "More", variant: "ghost" }),
      ];
    },
  });

const markup = renderToString(() =>
  createComponent(Workspace, {
    get head() {
      return bar(true);
    },
    get children() {
      return [
        createComponent(Pane, {
          label: "List",
          get head() {
            return bar(true);
          },
          get status() {
            return bar();
          },
          get children() {
            return [bar(), "Content"];
          },
        }),
        createComponent(Pane, {
          label: "List with a status row",
          get head() {
            return bar(true);
          },
          get status() {
            return createComponent(StatusRow, { lead: "12 items" });
          },
        }),
        createComponent(Pane, {
          label: "Detail",
          detail: true,
          get head() {
            return bar();
          },
        }),
      ];
    },
  }),
);

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 1280, 1024, 390])
  test(`${width} px: the workspace, list, toolbar and detail centre every control above their line`, async () => {
    const phone = width < textEdge.phoneBelow;
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: phone });
    try {
      await page.setContent(
        `<!doctype html><style>${css}body{margin:0;display:flex;height:100vh}</style><body class="k2-ui">${markup}</body>`,
      );
      await settled(page);
      const measure = () =>
        page.locator('[data-k2-part="Bar"]').evaluateAll((bars) =>
          bars.map((bar) => {
            const box = bar.getBoundingClientRect();
            // In a two-row block measure the first row, above the status.
            const line = bar.parentElement?.hasAttribute("data-block")
              ? bar.querySelector(":scope > .k2-bar-start")!.getBoundingClientRect().bottom
              : box.bottom - Number.parseFloat(getComputedStyle(bar).borderBottomWidth);
            const controls = [...bar.querySelectorAll(":scope > .k2-bar-end > :is(.k2-btn, .k2-input)")].map((control) => {
              const rect = control.getBoundingClientRect();
              return { height: rect.height, above: rect.top - box.top, below: line - rect.bottom };
            });
            return { height: box.height, controls };
          }),
        );
      const rows = await measure();
      const head = phone ? heights.tabs : heights.head;
      // The 48 px list head has a hairline and, below 1080 px of pane, a second row of 44 px.
      // A flow bar makes room for a phone field. The detail adds 8 px above and below it and its hairline.
      expect(rows.map((row) => row.height)).toEqual([
        head,
        head,
        heights.bar,
        phone ? heights.status : heights.bar,
        width - 2 * hairline.width >= 1080 ? 49 : 93,
        phone ? 44 + 16 + 1 : heights.head,
      ]);
      for (const row of rows) {
        expect(row.controls).toHaveLength(3);
        for (const control of row.controls) {
          expect(control.height).toBeGreaterThanOrEqual(heights.controlSmall);
          expect(Math.abs(control.above - control.below)).toBeLessThanOrEqual(1);
          // A 36 px button in a 44 px head leaves 3.5 px on each side inside its hairline.
          expect(control.below).toBeGreaterThanOrEqual(3);
        }
      }
      for (const search of await page.getByRole("searchbox").all()) {
        await search.focus();
        await settled(page);
        expect(await measure()).toEqual(rows);
        if (phone && (await search.evaluate((input) => Boolean(input.closest(".k2-slot"))))) {
          expect((await search.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        }
      }
    } finally {
      await page.close();
    }
  });
