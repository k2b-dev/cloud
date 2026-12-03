import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-scrolls.client";

// A head that scrolls away (`Pane headScrolls`, recipe record-scroll.tsx; mockup warenfluss/waren-app-grob v46): the
// server draws the full head and its line unseen; scrolled until no more of the head is in sight than the line covers,
// the line shows over the pane's top and the tabs stick under it. Nothing jumps, the state changes once each way, the
// line is hidden from assistive technology and the Tab key, and the focus never lands behind it.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-head-scrolls-")), "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-head-scrolls.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(serverFile) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-head-scrolls.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Live = "server" | "render" | "attach";
const withPage = async (width: number, live: Live, run: (page: Page) => Promise<void>, motion: "reduce" | "no-preference" = "reduce") => {
  const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: motion });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    if (live !== "server") {
      await page.evaluate((live) => {
        window.__headLive = live;
      }, live);
      await page.addScriptTag({ content: client });
      await page
        .waitForFunction(() => window.__k2Live === true)
        .catch((error: unknown) => {
          throw new Error(`not live: ${errors.join(" | ")}`, { cause: error });
        });
      // the watcher loads on its own: the pane says its state once it watches
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-scrolls] > .k2-scroll > [data-slot='head']") !== null);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const pane = ".k2-pane[data-head-scrolls]";
const scrollTo = (page: Page, top: number) =>
  page.evaluate(
    ({ pane, top }) =>
      new Promise<void>((done) => {
        document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!.scrollTop = top;
        // an observer answers after the next frame
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
    { pane, top },
  );

/** Where the parts stand, from the pane's top, and whether the line shows. */
const look = (page: Page) =>
  page.evaluate((pane) => {
    const root = document.querySelector<HTMLElement>(pane)!;
    const top = root.getBoundingClientRect().top;
    const line = root.querySelector<HTMLElement>(".k2-ohead-line")!;
    const tabs = root.querySelector<HTMLElement>(".k2-ohead-tabs")!;
    const style = getComputedStyle(line);
    return {
      rolled: root.hasAttribute("data-head-rolled"),
      opacity: Number(style.opacity),
      presses: style.pointerEvents,
      line: Math.round(line.getBoundingClientRect().height),
      tabs: Math.round(tabs.getBoundingClientRect().top - top),
      scroll: Math.round(root.querySelector<HTMLElement>(":scope > .k2-scroll")!.getBoundingClientRect().top - top),
    };
  }, pane);

for (const width of [1440, 390]) {
  test(`${width}: the server draws the full head and its line unseen, out of reach`, async () => {
    await withPage(width, "server", async (page) => {
      const found = await look(page);
      expect(found.rolled).toBe(false);
      expect(found.opacity).toBe(0);
      expect(found.presses).toBe("none");
      expect(await page.locator(`${pane} .k2-ohead-line`).getAttribute("aria-hidden")).toBe("true");
      // the head is the page's heading, once
      expect(await page.getByRole("heading", { level: 1 }).allTextContents()).toEqual(["Einlieferung EL-2611-00038"]);
    });
  });

  for (const live of ["render", "attach"] as const)
    test(`${width}, ${live}: scrolled down and up in 3 px steps, nothing jumps and the line changes once each way`, async () => {
      await withPage(width, live, async (page) => {
        // the whole pass in the page, one frame after each step (an observer answers after the next frame)
        const found = await page.evaluate(async (pane) => {
          const root = document.querySelector<HTMLElement>(pane)!;
          const scroll = root.querySelector<HTMLElement>(":scope > .k2-scroll")!;
          const height = scroll.scrollHeight;
          const marks: boolean[] = [];
          const watch = new MutationObserver(() => marks.push(root.hasAttribute("data-head-rolled")));
          watch.observe(root, { attributes: true, attributeFilter: ["data-head-rolled"] });
          const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const steps = [
            ...Array.from({ length: 120 }, (_, index) => index * 3),
            ...Array.from({ length: 120 }, (_, index) => 357 - index * 3),
          ];
          const drift = new Set<number>();
          let deepest = 0;
          for (const top of steps) {
            scroll.scrollTop = top;
            await frame();
            deepest = Math.max(deepest, scroll.scrollTop);
            // where the first row of the column stands in the column's content: the same at every step
            drift.add(Math.round(scroll.querySelector(".k2-sec .k2-row")!.getBoundingClientRect().top + scroll.scrollTop));
          }
          watch.disconnect();
          return { drift: drift.size, grew: scroll.scrollHeight - height, marks, deepest };
        }, pane);
        console.info("head scrolls pass", width, live, JSON.stringify(found));
        expect(found.drift).toBe(1);
        expect(found.grew).toBe(0);
        expect(found.marks).toEqual([true, false]);
      });
    }, 30_000);

  test(`${width}: scrolled away, the line shows over the pane's top and the tabs stick under it`, async () => {
    await withPage(width, "render", async (page) => {
      await scrollTo(page, 400);
      const found = await look(page);
      expect(found.rolled).toBe(true);
      expect(found.opacity).toBe(1);
      expect(found.presses).toBe("auto");
      // 56 px over the column; on the phone 44 px in the place of the way back, the tabs right under it
      expect(found.line).toBe(width < 768 ? 44 : 56);
      expect(found.tabs).toBe(found.line);
      expect(found.scroll).toBe(width < 768 ? 44 : 0);
      const line = await page.evaluate((pane) => {
        const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
        const shown = (selector: string) =>
          [...line.querySelectorAll<HTMLElement>(selector)].filter((part) => part.checkVisibility()).length;
        return {
          name: line.querySelector(".k2-ohead-line-name")!.textContent,
          back: shown(".k2-ohead-line-back .k2-btn"),
          sign: shown(".k2-ohead-line-sign"),
          facts: [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-fact")].filter((fact) => {
            const box = fact.getBoundingClientRect();
            const room = line.querySelector(".k2-ohead-line-facts")!.getBoundingClientRect();
            return fact.checkVisibility() && box.top >= room.top && box.bottom <= room.bottom;
          }).length,
          // no copy is a stop of the Tab key
          stops: [...line.querySelectorAll<HTMLElement>("a[href], button")].filter((control) => control.tabIndex >= 0).length,
          deeds: shown(".k2-ohead-line-end .k2-btn"),
        };
      }, pane);
      expect(line.name).toBe("Einlieferung EL-2611-00038");
      expect(line.sign).toBe(1);
      expect(line.stops).toBe(0);
      expect(line.deeds).toBe(2);
      if (width < 768) {
        expect(line.back).toBe(1);
        expect(line.facts).toBe(0);
      } else {
        expect(line.back).toBe(0);
        // the quiet line and the facts that fit, from the first
        expect(line.facts).toBeGreaterThanOrEqual(3);
      }
    });
  });

  test(`${width}: a row that takes the focus stands below the line and the tabs`, async () => {
    await withPage(width, "render", async (page) => {
      await scrollTo(page, 400);
      // the row just under the tabs, half hidden behind them, takes the focus
      const found = await page.evaluate((pane) => {
        const root = document.querySelector<HTMLElement>(pane)!;
        const tabs = root.querySelector(".k2-ohead-tabs")!.getBoundingClientRect();
        const rows = [...root.querySelectorAll<HTMLElement>(".k2-sec .k2-row")];
        const hidden = rows.find((row) => row.getBoundingClientRect().top < tabs.bottom && row.getBoundingClientRect().bottom > tabs.top)!;
        hidden.querySelector<HTMLElement>("a")!.focus();
        return { tabs: tabs.bottom, row: hidden.getBoundingClientRect().top };
      }, pane);
      expect(found.row).toBeGreaterThanOrEqual(found.tabs - 0.5);
    });
  });
}

test("the line fades in 140 ms; with reduced motion it is there at once", async () => {
  await withPage(
    1440,
    "render",
    async (page) => {
      expect(await page.locator(`${pane} .k2-ohead-line`).evaluate((line) => getComputedStyle(line).transitionDuration)).toBe("0.14s");
    },
    "no-preference",
  );
  await withPage(1440, "render", async (page) => {
    expect(await page.locator(`${pane} .k2-ohead-line`).evaluate((line) => getComputedStyle(line).transitionDuration)).toBe("0s");
  });
});
