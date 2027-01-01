import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Kind } from "../../test/v2-one-edge.client";
import { measureV2Layout } from "./testing";

// One edge (test/v2-one-edge.client.tsx). A dialog leaves as much room at the right of its buttons and under them as at
// its left, in every kind of foot; `Popover foot` does the same and draws no line. In a detail column the head of a
// section, its words, its facts and the icons of its events start at one x, in a v2 side pane, in ported markup and in
// a section of a v1 DetailPanel.

const css = ["../styles/index.css", "v2.css"].map((file) => readFileSync(resolve(import.meta.dir, file), "utf8")).join("\n");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-one-edge.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1024 });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui k2b-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The room around the last button: from the title's left edge, the button's right and its bottom to the surface. */
const room = (page: Page, surface: string, title: string) =>
  page.evaluate(
    ([surface, title]) => {
      const box = document.querySelector<HTMLElement>(surface!)!;
      // inside the surface's own hairline
      const frame = box.getBoundingClientRect();
      const outer = {
        left: frame.left + box.clientLeft,
        right: frame.left + box.clientLeft + box.clientWidth,
        bottom: frame.top + box.clientTop + box.clientHeight,
      };
      const words = box.querySelector(title!)!;
      const range = document.createRange();
      range.selectNodeContents(words);
      const buttons = [...box.querySelectorAll<HTMLElement>('[data-slot="foot"] .k2-btn, .k2-pop-foot .k2-btn')].map((button) =>
        button.getBoundingClientRect(),
      );
      const round = (value: number) => Math.round(value * 10) / 10;
      return {
        left: round(range.getBoundingClientRect().left - outer.left),
        right: round(outer.right - Math.max(...buttons.map((button) => button.right))),
        bottom: round(outer.bottom - Math.max(...buttons.map((button) => button.bottom))),
        // a line anywhere between the content and the buttons
        lines: [
          ...box.querySelectorAll<HTMLElement>('[data-slot="foot"], [data-slot="foot"] > *, .k2-pop-foot, .k2-pop-foot > .k2-bar'),
        ].filter((part) => {
          const style = getComputedStyle(part);
          return Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.borderBottomWidth) > 0;
        }).length,
      };
    },
    [surface, title],
  );

for (const width of [1440, 390]) {
  const edge = width < 1024 ? 16 : 20;
  for (const kind of ["question", "form", "wide", "status", "wrapped", "stage"] satisfies Kind[])
    test(`at ${width} the foot of a ${kind} dialog leaves the same room right, below and at the left`, async () => {
      await withPage(width, async (page) => {
        await page.evaluate((kind) => window.__k2OneEdge!(kind), kind);
        await page.locator(".k2-dialog").waitFor();
        await settled(page);
        expect(await room(page, ".k2-dialog", ".k2-dialog-title")).toEqual({
          left: edge,
          right: edge,
          bottom: edge,
          lines: kind === "stage" ? 1 : 0,
        });
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
      });
    });

  test(`at ${width} the line of a docked UnsavedBar is lower than a foot with buttons, and a dialog without buttons ends one edge under its content`, async () => {
    await withPage(width, async (page) => {
      const show = async (kind: Kind) => {
        await page.evaluate((kind) => window.__k2OneEdge!(kind), kind);
        await page.locator(".k2-dialog").waitFor();
        await settled(page);
      };
      const foot = () => page.locator('.k2-dialog > [data-slot="foot"] > .k2-bar').evaluate((bar) => bar.getBoundingClientRect().height);
      // an ordinary dialog keeps the height of its buttons
      await show("question");
      expect(await foot()).toBe(width < 1024 ? 80 : 76);
      await show("unsaved");
      expect(await foot()).toBe(width < 1024 ? 52 : 44);
      await show("empty");
      const under = await page.evaluate(() => {
        const dialog = document.querySelector(".k2-dialog")!.getBoundingClientRect();
        return Math.round(dialog.bottom - document.querySelector(".k2-dialog-body > :last-child")!.getBoundingClientRect().bottom);
      });
      expect(under).toBe(edge);
    });
  });

  test(`at ${width} the buttons of a panel stand one edge from its right and its bottom, without a line`, async () => {
    await withPage(width, async (page) => {
      await page.getByRole("button", { name: "Fällig" }).click();
      await page.locator(".k2-pop-foot").waitFor();
      await settled(page);
      expect(await room(page, ".k2-pop", ".k2-pop-title")).toEqual({ left: 16, right: 16, bottom: 16, lines: 0 });
      // on the phone they are a sheet's buttons
      const height = await page
        .locator(".k2-pop-foot .k2-btn")
        .first()
        .evaluate((button) => button.getBoundingClientRect().height);
      expect(height).toBe(width < 1024 ? 48 : 36);
      expect((await measureV2Layout(page, { root: ".k2-pop" })).problems).toEqual([]);
    });
  });

  test(`at ${width} a long panel scrolls above its buttons, which stay in view`, async () => {
    await withPage(width, async (page) => {
      await page.getByRole("button", { name: "Felder" }).click();
      await page.locator(".k2-pop-foot").waitFor();
      await settled(page);
      const found = () =>
        page.evaluate(() => {
          const surface = document.querySelector(".k2-pop")!;
          const pop = surface.getBoundingClientRect();
          const body = document.querySelector<HTMLElement>(".k2-pop-body")!;
          const button = document.querySelector(".k2-pop-foot .k2-btn")!.getBoundingClientRect();
          return {
            scrolls: body.scrollHeight > body.clientHeight,
            inside: pop.top >= 0 && pop.bottom <= innerHeight + 0.5,
            bottom: Math.round(pop.top + surface.clientTop + surface.clientHeight - button.bottom),
          };
        });
      expect(await found()).toEqual({ scrolls: true, inside: true, bottom: 16 });
      await page.locator(".k2-pop-body").evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
      await settled(page);
      expect(await found()).toEqual({ scrolls: true, inside: true, bottom: 16 });
    });
  });
}

test("a detail column has one left edge: heads, words, facts and the icons of events", async () => {
  await withPage(1440, async (page) => {
    const found = await page.evaluate(() => {
      const left = (element: Element) => {
        // an event's icon stands in the middle of its column, so the column is what starts at the edge
        if (element.matches(".k2-row-lead")) return Math.round(element.getBoundingClientRect().left);
        const range = document.createRange();
        range.selectNodeContents(element);
        return Math.round(range.getBoundingClientRect().left);
      };
      const lefts = (root: Element, selector: string) => [...root.querySelectorAll(selector)].map(left);
      const side = document.querySelector(".k2-pane[data-side]")!;
      const own = side.querySelector('[data-probe="port"]')!;
      const bare = side.querySelector('[data-probe="bare"]')!;
      const panel = side.querySelector('[data-probe="panel"]')!;
      const paneLeft = side.getBoundingClientRect().left;
      const relative = (values: number[]) => values.map((value) => value - Math.round(paneLeft));
      return {
        pane: relative([
          ...lefts(side, ".k2-scroll > .k2-sec .k2-sh > :is(h2, h3)"),
          ...lefts(side, ".k2-scroll > .k2-sec .k2-text"),
          ...lefts(side, ".k2-scroll > .k2-sec .k2-row-lead"),
        ]),
        own: relative([...lefts(own, "h3"), ...lefts(own, ".k2-row-lead"), ...lefts(own, ".k2-disc-title"), ...lefts(own, "dt")]),
        bare: relative([...lefts(bare, "h3"), ...lefts(bare, ".k2-row-lead")]),
        // how far the tint of the open event reaches past its icon, and a notice's tint past its sign
        tint: Math.round(
          left(bare.querySelector("[data-selected] > .k2-row-lead")!) -
            bare.querySelector(".k2-row[data-selected]")!.getBoundingClientRect().left,
        ),
        notice: Math.round(
          panel.querySelector(".k2-notice > .k2-icon")!.getBoundingClientRect().left -
            panel.querySelector(".k2-notice")!.getBoundingClientRect().left,
        ),
        panel: [...panel.querySelectorAll(".k2-row-lead")].map((lead) =>
          Math.round(lead.getBoundingClientRect().left - panel.getBoundingClientRect().left),
        ),
      };
    });
    // two heads, one text, two events and two placeholders
    expect(found.pane.length).toBe(7);
    expect(new Set(found.pane)).toEqual(new Set([20]));
    // the port's own padding of 24 px is its edge: a head, two lists of events, the placeholders, the fold and its fact
    expect(found.own.length).toBe(9);
    expect(new Set(found.own)).toEqual(new Set([24]));
    // own markup without `data-port`: a head, two events and two placeholders on its padding
    expect(found.bare).toEqual([24, 24, 24, 24, 24]);
    expect(found.tint).toBe(8);
    expect(found.panel).toEqual([0, 0, 0, 0]);
    expect(found.notice).toBe(12);
    expect((await measureV2Layout(page, { root: ".k2-ws" })).problems).toEqual([]);
  });
});

test("the chevron of a fold in a detail column shows on hover and on keyboard focus, and nothing moves", async () => {
  await withPage(1440, async (page) => {
    const head = page.getByRole("button", { name: "Mehr zur Aufgabe" });
    const look = () =>
      head.evaluate((button) => {
        const chevron = button.querySelector(".k2-icon")!;
        const title = button.querySelector(".k2-disc-title")!.getBoundingClientRect();
        return { opacity: getComputedStyle(chevron).opacity, title: [title.left, title.top, title.width] };
      });
    await page.mouse.move(4, 4);
    await settled(page);
    const rest = await look();
    expect(rest.opacity).toBe("0");
    await hoverInPlace(head);
    await settled(page);
    expect(await look()).toEqual({ ...rest, opacity: "1" });
    await page.mouse.move(4, 4);
    await head.press("Shift");
    await head.focus();
    await settled(page);
    expect(await look()).toEqual({ ...rest, opacity: "1" });
  });
});
