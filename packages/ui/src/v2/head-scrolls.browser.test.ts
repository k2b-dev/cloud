import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-scrolls.client";

// A head that scrolls away (`Pane headScrolls`, recipe record-scroll.tsx; a consuming app's mockup, v46): the
// server draws the full head and its line unseen; scrolled until no more of the head is in sight than the line covers,
// the line shows over the pane's top and the tabs stick under it. Nothing jumps, the state changes once each way, the
// line is hidden from assistive technology and the Tab key, and the focus never lands behind it.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// `HEAD_SCROLLS_SHOTS=<dir>` also saves pictures of the record at the top and scrolled, on the phone and wide
const shots = process.env.HEAD_SCROLLS_SHOTS;
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
/** For the pictures only: the icon font, as `scripts/v2-preview.ts` draws the recipes (the checks never need it). */
const icons = () => {
  const dist = resolve(import.meta.dir, "../../node_modules/@tabler/icons-webfont/dist");
  if (!shots || !existsSync(resolve(dist, "tabler-icons.min.css"))) return "";
  const font = readFileSync(resolve(dist, "fonts/tabler-icons.woff2")).toString("base64");
  return readFileSync(resolve(dist, "tabler-icons.min.css"), "utf8").replace(
    /@font-face\{[^}]*\}/,
    `@font-face{font-family:"tabler-icons";font-display:block;src:url(data:font/woff2;base64,${font}) format("woff2")}`,
  );
};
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

type Live = "server" | "render" | "attach" | "sheet" | "dialog" | "split" | "hydrate" | "room" | "crowded" | "article" | "controlled";
/** What the last page warned of in the console, from its first line on. */
let warnings: string[] = [];
const withPage = async (width: number, live: Live, run: (page: Page) => Promise<void>, motion: "reduce" | "no-preference" = "reduce") => {
  const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: motion });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  warnings = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  try {
    await page.setContent(
      `<!doctype html><html lang="${["server", "render", "attach", "hydrate"].includes(live) ? "en-GB" : "de"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss}${icons()}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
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
      // the watch has started: the pane says so once it observes its head (a sheet takes no head that scrolls away)
      if (live !== "sheet" && live !== "controlled")
        await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-scrolls][data-head-watched]") !== null);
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
  if (width >= 1024)
    test(`${width}: the server draws the full head and its line unseen, out of reach`, async () => {
      await withPage(width, "server", async (page) => {
        const found = await look(page);
        expect(found.rolled).toBe(false);
        expect(found.opacity).toBe(0);
        expect(found.presses).toBe("none");
        // unseen and out of reach without any script: inert and hidden, so no Tab stop lands in it
        expect(
          await page
            .locator(`${pane} .k2-ohead-line`)
            .evaluate((line) => ({ inert: line instanceof HTMLElement && line.inert, shown: getComputedStyle(line).visibility })),
        ).toEqual({ inert: true, shown: "hidden" });
        const stops: boolean[] = [];
        for (let step = 0; step < 12; step++) {
          await page.keyboard.press("Tab");
          stops.push(
            await page.evaluate(() => document.activeElement?.closest(".k2-ohead-line") !== null && document.activeElement !== null),
          );
        }
        expect(stops.filter(Boolean)).toEqual([]);
        // the head is the page's heading, once
        expect(await page.getByRole("heading", { level: 1 }).allTextContents()).toEqual(["Service request SR-2611-00038"]);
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
        // on the phone no line comes: the pane never turns
        expect(found.marks).toEqual(width < 1024 ? [] : [true, false]);
      });
    }, 30_000);

  // The name wins over the facts: the facts go whole first, and only a name longer than the line itself is cut, once
  // no fact stands beside it (Mail's reader head, cloud-dev/mail-composer-v4 v2).
  // (the line of a wide screen; on the phone the head scrolls away whole)
  if (width >= 1024)
    test(`${width}: in the line the name stays whole while facts give way, and is cut only once no fact stands`, async () => {
      await withPage(width, "render", async (page) => {
        await scrollTo(page, 400);
        const measure = (name: string) =>
          page.evaluate(
            ({ pane, name }) => {
              const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
              const title = line.querySelector<HTMLElement>(".k2-ohead-line-name")!;
              title.textContent = name;
              const room = line.querySelector(".k2-ohead-line-facts")!.getBoundingClientRect();
              const facts = [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-fact")].filter((fact) => {
                const box = fact.getBoundingClientRect();
                return (
                  box.width > 0 &&
                  box.left >= room.left &&
                  box.right <= room.right + 0.5 &&
                  box.top >= room.top &&
                  box.bottom <= room.bottom
                );
              }).length;
              // a fact on the shown row stands there whole: none is cut at the row's end
              const halves = [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-fact")].filter((fact) => {
                const box = fact.getBoundingClientRect();
                return box.top < room.bottom && box.right > room.right + 0.5;
              }).length;
              return { cut: title.scrollWidth > title.clientWidth + 0.5, facts, halves };
            },
            { pane, name },
          );
        // a name that fills most of the line: whole, and the facts that no longer fit beside it are gone
        const long = await measure("Oak boards quote · Delivery date for the North workshop, Hillside House and Linden Café");
        expect(long.cut).toBe(false);
        expect(long.halves).toBe(0);
        // a name longer than the line: cut, and no fact stands beside it
        const endless = await measure("Quote for oak boards – delivery date ".repeat(12));
        expect(endless).toEqual({ cut: true, facts: 0, halves: 0 });
        // name lengths between: whatever stands beside the name stands whole
        for (const words of ["Quote for oak boards – delivery date", "Oak boards quote · Delivery date for the North workshop"])
          expect((await measure(words)).halves).toBe(0);

        // In both directions, at every width of the name (in 2 px steps), a fact that shows stands inside its row and
        // touches neither the name nor the deeds (in RTL the row's start is on the right, beside the name).
        for (const dir of ["ltr", "rtl"] as const) {
          const found = await page.evaluate(
            ({ pane, dir }) => {
              document.documentElement.dir = dir;
              const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
              const title = line.querySelector<HTMLElement>(".k2-ohead-line-name")!;
              const end = line.querySelector<HTMLElement>(".k2-ohead-line-end")!;
              const facts = line.querySelector<HTMLElement>(".k2-ohead-line-facts")!;
              const meets = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5;
              title.textContent = "Quote";
              const widths: number[] = [];
              for (let width = 60; width <= line.clientWidth; width += 2) {
                // the name as wide as `width`, as a longer or shorter name would be
                title.style.flex = "none";
                title.style.width = `${width}px`;
                const row = facts.getBoundingClientRect();
                const others = [title.getBoundingClientRect(), end.getBoundingClientRect()];
                const clash = [...facts.querySelectorAll<HTMLElement>(".k2-ohead-line-fact")]
                  .map((fact) => fact.getBoundingClientRect())
                  .filter((box) => box.width > 0 && box.top < row.bottom)
                  .some((box) => box.left < row.left - 0.5 || box.right > row.right + 0.5 || others.some((other) => meets(box, other)));
                if (clash) widths.push(width);
              }
              title.style.removeProperty("flex");
              title.style.removeProperty("width");
              return widths;
            },
            { pane, dir },
          );
          expect({ dir, found }).toEqual({ dir, found: [] });
        }
        await page.evaluate(() => document.documentElement.removeAttribute("dir"));
      });
    });

  if (width >= 1024)
    test(`${width}: scrolled away, the line shows over the pane's top and the tabs stick under it`, async () => {
      await withPage(width, "render", async (page) => {
        await scrollTo(page, 400);
        const found = await look(page);
        if (shots) await page.screenshot({ path: resolve(shots, `${width}-gescrollt.png`) });
        expect(found.rolled).toBe(true);
        expect(found.opacity).toBe(1);
        expect(found.presses).toBe("auto");
        // 56 px over the column, the tabs right under it
        expect(found.line).toBe(56);
        expect(found.tabs).toBe(found.line);
        expect(found.scroll).toBe(0);
        const line = await page.evaluate((pane) => {
          const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
          const shown = (selector: string) =>
            [...line.querySelectorAll<HTMLElement>(selector)].filter((part) => part.checkVisibility()).length;
          return {
            name: line.querySelector(".k2-ohead-line-name")!.textContent,
            back: shown(".k2-ohead-line-back .k2-btn"),
            // no sign beside the name (the problem stays in the head): a symbol stands only in the mark, the deeds and
            // the way back
            signs: [...line.querySelectorAll<HTMLElement>(".k2-icon")].filter(
              (icon) => icon.checkVisibility() && !icon.closest(".k2-mk, .k2-av, .k2-ohead-line-end, .k2-ohead-line-back"),
            ).length,
            facts: [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-fact")].filter((fact) => {
              const box = fact.getBoundingClientRect();
              const room = line.querySelector(".k2-ohead-line-facts")!.getBoundingClientRect();
              return fact.checkVisibility() && box.top >= room.top && box.bottom <= room.bottom;
            }).length,
            // shown, its deeds are there to reach; what repeats the head is hidden from assistive technology
            inert: line.inert,
            repeats: [".k2-ohead-line-name", ".k2-ohead-line-facts"].map((part) => line.querySelector(part)?.getAttribute("aria-hidden")),
            deeds: shown(".k2-ohead-line-end .k2-btn"),
          };
        }, pane);
        expect(line.name).toBe("Service request SR-2611-00038");
        expect(line.signs).toBe(0);
        expect(line.inert).toBe(false);
        expect(line.repeats).toEqual(["true", "true"]);
        expect(line.deeds).toBe(2);
        // a name that fills the line still keeps the deeds at a distance: at least as far as the deeds from each other
        const room = await page.evaluate((pane) => {
          const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
          const name = line.querySelector<HTMLElement>(".k2-ohead-line-name")!;
          const before = name.textContent;
          name.textContent = "Service request SR-2611-00038 · Erika Brandl, IT team, installation at the northern branch ".repeat(3);
          const deeds = [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-end > .k2-btn")].map((deed) => deed.getBoundingClientRect());
          const found = {
            name: Math.round(deeds[0]!.left - name.getBoundingClientRect().right),
            deeds: Math.round(deeds[1]!.left - deeds[0]!.right),
          };
          name.textContent = before;
          return found;
        }, pane);
        expect(room.name).toBeGreaterThanOrEqual(Math.max(room.deeds, 16));
        // the line's first deed takes the focus and stands in sight
        await page.locator(`${pane} .k2-ohead-line-end .k2-btn`).first().focus();
        expect(await page.evaluate(() => document.activeElement?.closest(".k2-ohead-line") !== null)).toBe(true);
        expect(line.back).toBe(0);
        // the quiet line and the facts that fit, from the first; a fact with a link stays in the head alone
        expect(line.facts).toBeGreaterThanOrEqual(3);
        expect(await page.locator(`${pane} .k2-ohead-line`).getByText("CT-2610-00012").count()).toBe(0);
      });
    });

  if (width >= 1024)
    test(`${width}: a row that takes the focus stands below the line and the tabs`, async () => {
      await withPage(width, "render", async (page) => {
        await scrollTo(page, 400);
        // the row just under the tabs, half hidden behind them, takes the focus
        const found = await page.evaluate((pane) => {
          const root = document.querySelector<HTMLElement>(pane)!;
          const tabs = root.querySelector(".k2-ohead-tabs")!.getBoundingClientRect();
          const rows = [...root.querySelectorAll<HTMLElement>(".k2-sec .k2-row")];
          const hidden = rows.find(
            (row) => row.getBoundingClientRect().top < tabs.bottom && row.getBoundingClientRect().bottom > tabs.top,
          )!;
          hidden.querySelector<HTMLElement>("a")!.focus();
          return { tabs: tabs.bottom, row: hidden.getBoundingClientRect().top };
        }, pane);
        expect(found.row).toBeGreaterThanOrEqual(found.tabs - 0.5);
      });
    });

  if (width >= 1024)
    test(`${width}: a link in the head under the line, such as in its problem, comes out from under it when it takes the focus`, async () => {
      await withPage(width, "render", async (page) => {
        // the head scrolled just past its turn: its last line (the problem) stands under the line
        const found = await page.evaluate(async (pane) => {
          const root = document.querySelector<HTMLElement>(pane)!;
          const scroll = root.querySelector<HTMLElement>(":scope > .k2-scroll")!;
          const head = scroll.querySelector<HTMLElement>(".k2-ohead")!;
          const line = root.querySelector<HTMLElement>(".k2-ohead-line")!;
          const link = head.querySelector<HTMLElement>(".k2-ohead-problem a")!;
          const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          // the line covers its height of the column, less what stands above the column (the way back on the phone)
          scroll.scrollTop = head.offsetHeight - Math.max(0, line.offsetHeight - scroll.offsetTop) + 4;
          await frame();
          const before = {
            rolled: root.hasAttribute("data-head-rolled"),
            under: link.getBoundingClientRect().top < line.getBoundingClientRect().bottom,
          };
          link.focus();
          await frame();
          const edge = root.hasAttribute("data-head-rolled") ? line.getBoundingClientRect().bottom : scroll.getBoundingClientRect().top;
          return { before, top: link.getBoundingClientRect().top, edge, focused: document.activeElement === link };
        }, pane);
        expect(found.before).toEqual({ rolled: true, under: true });
        expect(found.focused).toBe(true);
        expect(found.top).toBeGreaterThanOrEqual(found.edge - 0.5);
      });
    });
}

test("the line fades in 140 ms; with reduced motion it is there at once", async () => {
  await withPage(
    1440,
    "render",
    async (page) => {
      // the fade, and its leaving the reach once it has ended
      expect(await page.locator(`${pane} .k2-ohead-line`).evaluate((line) => getComputedStyle(line).transitionDuration)).toBe("0.14s, 0s");
    },
    "no-preference",
  );
  await withPage(1440, "render", async (page) => {
    expect(await page.locator(`${pane} .k2-ohead-line`).evaluate((line) => getComputedStyle(line).transitionDuration)).toBe("0s");
    await scrollTo(page, 400);
    expect(await page.locator(`${pane} .k2-ohead-line`).evaluate((line) => getComputedStyle(line).transitionDuration)).toBe("0s");
  });
});

/** The deeds of the head, its line and the way back within reach, by name: in sight, and in no `inert` part of the page. */
const reachable = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(":is(.k2-ohead .k2-ohead-end, .k2-ohead-line, .k2-pane-back) :is(a[href], button)")]
      .filter((control) => !control.closest("[inert]") && control.checkVisibility({ visibilityProperty: true }))
      .map((control) => (control.getAttribute("aria-label") ?? control.textContent ?? "").trim()),
  );
const once = (names: readonly string[], name: string) => names.filter((found) => found === name).length;
const rolledNow = (page: Page, rolled: boolean) =>
  page.waitForFunction(({ pane, rolled }) => document.querySelector(pane)?.hasAttribute("data-head-rolled") === rolled, { pane, rolled });

for (const width of [1440, 390]) {
  test(`${width}: each deed is within reach once, with the head and with its line`, async () => {
    await withPage(width, "render", async (page) => {
      for (const top of [0, 400]) {
        await scrollTo(page, top);
        await rolledNow(page, width >= 1024 && top > 0);
        const names = await reachable(page);
        expect([once(names, "Service plan"), once(names, "More actions"), once(names, "Service requests")]).toEqual([
          1,
          1,
          width < 1024 ? 1 : 0,
        ]);
      }
    });
  });

  if (width >= 1024)
    test(`${width}: a deed keeps the focus while the head scrolls away and back`, async () => {
      await withPage(width, "render", async (page) => {
        const where = () =>
          page.evaluate(() => {
            const focused = document.activeElement;
            return {
              name: (focused?.getAttribute("aria-label") ?? focused?.textContent ?? "").trim(),
              place: focused?.closest(".k2-ohead-line")
                ? "line"
                : focused?.closest(".k2-ohead")
                  ? "head"
                  : focused?.closest(".k2-pane-back")
                    ? "back"
                    : "elsewhere",
            };
          });
        await page.locator(`${pane} .k2-ohead .k2-ohead-end .k2-btn`).first().focus();
        expect(await where()).toEqual({ name: "Service plan", place: "head" });
        await scrollTo(page, 400);
        await rolledNow(page, true);
        expect(await where()).toEqual({ name: "Service plan", place: "line" });
        await scrollTo(page, 0);
        await rolledNow(page, false);
        expect(await where()).toEqual({ name: "Service plan", place: "head" });
      });
    });
}

/** Where the focus stands: the deed's name and side, and the overlays open now. */
const focusNow = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    return {
      name: (focused?.getAttribute("aria-label") ?? focused?.textContent ?? "").trim(),
      place: focused?.closest(".k2-ohead-line") ? "line" : focused?.closest(".k2-ohead") ? "head" : "elsewhere",
      open: [...document.querySelectorAll<HTMLElement>("[role='menu'], [role='alertdialog'], [role='dialog']")].filter((overlay) =>
        overlay.checkVisibility(),
      ).length,
    };
  });

// on the phone no line comes, so the head never turns there
for (const width of [1440])
  test(`${width}: a deed's open menu stays open while the head turns; closed, its deed's twin takes the focus`, async () => {
    await withPage(width, "render", async (page) => {
      for (const [side, top, rolled, twin] of [
        [".k2-ohead .k2-ohead-end", 400, true, "line"],
        [".k2-ohead-line-end", 0, false, "head"],
      ] as const) {
        await page.locator(`${pane} ${side} > .k2-btn[aria-label='More actions']`).focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.activeElement?.closest("[role='menu']") !== null);
        await scrollTo(page, top);
        await rolledNow(page, rolled);
        // the menu waits on the change: open, its entry keeps the focus and still answers the keys
        expect((await focusNow(page)).open).toBe(1);
        expect(await page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("menuitem");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelector("[role='menu']:not([hidden])")?.checkVisibility() !== true);
        await settled(page);
        expect(await focusNow(page)).toEqual({ name: "More actions", place: twin, open: 0 });
      }
    });
  });

// on the phone no line comes, so the head never turns there
for (const width of [1440])
  test(`${width}: a deed's dialog closes after the head turned, and gives the focus to its deed's twin`, async () => {
    await withPage(
      width,
      "dialog",
      async (page) => {
        for (const [side, top, rolled, twin] of [
          [".k2-ohead .k2-ohead-end", 400, true, "line"],
          [".k2-ohead-line-end", 0, false, "head"],
        ] as const) {
          await page.locator(`${pane} ${side} .k2-btn`, { hasText: "Stornieren" }).focus();
          await page.keyboard.press("Enter");
          await page.getByRole("alertdialog").waitFor();
          await scrollTo(page, top);
          await rolledNow(page, rolled);
          await page.keyboard.press("Escape");
          await page.getByRole("alertdialog").waitFor({ state: "hidden" });
          await page.waitForFunction(
            (twin) => document.activeElement?.closest(twin === "line" ? ".k2-ohead-line" : ".k2-ohead") != null,
            twin,
          );
          expect(await focusNow(page)).toEqual({ name: "Stornieren", place: twin, open: 0 });
        }
      },
      "no-preference",
    );
  });

// on the phone no line comes, so the head never turns there
for (const width of [1440])
  test(`${width}: an overlay that leaves without giving the focus back lets the waiting change follow`, async () => {
    await withPage(width, "render", async (page) => {
      // an overlay of the page, outside the pane, holds the focus while the head scrolls away
      await page.evaluate(() => {
        const overlay = document.createElement("div");
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-label", "Fremd");
        overlay.id = "foreign-overlay";
        const button = document.createElement("button");
        button.textContent = "Im Overlay";
        overlay.append(button);
        document.body.append(overlay);
        button.focus();
      });
      await scrollTo(page, 400);
      await rolledNow(page, true);
      // waiting: the line came within reach, the head's deeds stay
      expect(once(await reachable(page), "Service plan")).toBe(2);
      expect(await page.locator(pane).getAttribute("data-head-held")).toBe("");
      // the overlay goes, the focus falls to the page: no focus comes back
      await page.evaluate(() => document.getElementById("foreign-overlay")!.remove());
      await page.waitForFunction((pane) => !document.querySelector(pane)!.hasAttribute("data-head-held"), pane);
      await settled(page);
      expect(once(await reachable(page), "Service plan")).toBe(1);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });
  });

/** On the phone: the way back, the deeds at its end, the head and its parts, where they stand and what shows. */
const phoneLook = (page: Page) =>
  page.evaluate((pane) => {
    const root = document.querySelector<HTMLElement>(pane)!;
    const scroll = root.querySelector<HTMLElement>(":scope > .k2-scroll")!;
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect ? [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)] : null;
    };
    const shown = (selector: string) =>
      [...root.querySelectorAll<HTMLElement>(selector)].filter((part) => part.checkVisibility({ visibilityProperty: true })).length;
    const deeds = [...root.querySelectorAll<HTMLElement>(".k2-ohead-line-end .k2-btn")].filter((deed) => deed.checkVisibility());
    const back = root.querySelector(":scope > .k2-pane-back");
    return {
      rolled: root.hasAttribute("data-head-rolled"),
      back: box(back),
      deeds: deeds.map(box),
      // each deed at the way back's end is what stands on top there, and within reach
      onTop: deeds.every((deed) => {
        const rect = deed.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)?.closest(".k2-btn") === deed;
      }),
      inert: deeds.some((deed) => deed.closest("[inert]") !== null),
      // nothing of a line: no name, no facts, no sign
      line: shown(":is(.k2-ohead-line-name, .k2-ohead-line-facts, .k2-ohead-line-sign)"),
      headDeeds: shown(".k2-ohead > .k2-ohead-top > .k2-ohead-end .k2-btn"),
      // how far the head is gone: its bottom under the column's top while in sight
      headGone: Math.round(scroll.getBoundingClientRect().top - root.querySelector(".k2-ohead")!.getBoundingClientRect().bottom),
      tabsGone: Math.round(
        scroll.getBoundingClientRect().top - (root.querySelector(".k2-ohead-tabs")?.getBoundingClientRect().bottom ?? 0),
      ),
      backName: back?.querySelector(".k2-btn")?.getBoundingClientRect().right ?? 0,
    };
  }, pane);

test("390: the head scrolls away whole and no line comes; the way back stays, with the head's deeds at its end", async () => {
  await withPage(390, "render", async (page) => {
    const top = await phoneLook(page);
    if (shots) await page.screenshot({ path: resolve(shots, "390-oben.png") });
    expect(top.rolled).toBe(false);
    expect(top.line).toBe(0);
    // the deeds stand at the way back's end once (the head's own give way), as symbols, before its name ends
    expect(top.headDeeds).toBe(0);
    expect(top.deeds.length).toBe(2);
    expect(
      top.deeds.every((deed) => deed !== null && deed[1]! >= top.back![1]! && deed[1]! + deed[3]! <= top.back![1]! + top.back![3]!),
    ).toBe(true);
    expect(top.backName).toBeLessThanOrEqual(Math.min(...top.deeds.map((deed) => deed![0]!)));
    expect(top.onTop).toBe(true);
    expect(top.inert).toBe(false);
    const names = await reachable(page);
    expect([once(names, "Service plan"), once(names, "More actions"), once(names, "Service requests")]).toEqual([1, 1, 1]);

    await scrollTo(page, 600);
    await settled(page);
    if (shots) await page.screenshot({ path: resolve(shots, "390-gescrollt.png") });
    const down = await phoneLook(page);
    // the head and its tabs are gone, no line came, and the way back and its deeds stand where they stood
    expect(down.headGone).toBeGreaterThan(0);
    expect(down.tabsGone).toBeGreaterThan(0);
    expect({ rolled: down.rolled, line: down.line, back: down.back, deeds: down.deeds, onTop: down.onTop, inert: down.inert }).toEqual({
      rolled: false,
      line: 0,
      back: top.back,
      deeds: top.deeds,
      onTop: true,
      inert: false,
    });
    expect(await reachable(page)).toEqual(names);
  });
});

test("390: the server draws the way back with the head's deeds at its end, out of reach until the page is alive", async () => {
  await withPage(390, "server", async (page) => {
    const found = await phoneLook(page);
    expect({ rolled: found.rolled, line: found.line, headDeeds: found.headDeeds, deeds: found.deeds.length, inert: found.inert }).toEqual({
      rolled: false,
      line: 0,
      headDeeds: 0,
      deeds: 2,
      inert: true,
    });
  });
});

for (const width of [1440, 390])
  test(`${width}: beside its list, the line or the deeds at the way back's end stand on top of the pane`, async () => {
    await withPage(width, "split", async (page) => {
      await scrollTo(page, 400);
      if (width >= 1024) await rolledNow(page, true);
      await settled(page);
      // neither the column's fade nor anything else covers them
      const top = await page.evaluate(
        ({ pane, wide }) => {
          const parts = [
            ...document.querySelectorAll<HTMLElement>(`${pane} ${wide ? ".k2-ohead-line-name" : ".k2-ohead-line-end .k2-btn"}`),
          ].filter((part) => part.checkVisibility());
          const column = document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!;
          return {
            onTop:
              parts.length > 0 &&
              parts.every((part) => {
                const rect = part.getBoundingClientRect();
                const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                return hit !== null && part.contains(hit);
              }),
            // on the phone the column does without its fade, which would cut them away above it
            fade: getComputedStyle(column).maskImage !== "none",
          };
        },
        { pane, wide: width >= 1024 },
      );
      expect(top).toEqual({ onTop: true, fade: width >= 1024 });
    });
  });

for (const width of [1440, 390])
  test(`${width}: deeds (a button, a menu) and a fact for a wide screen only are there on a wide screen only`, async () => {
    await withPage(width, "split", async (page) => {
      const names = () =>
        page.evaluate(
          (pane) =>
            // a deed that stands, or that folded into the head's "…" where it had no room beside the name; not the "…"
            [...document.querySelectorAll<HTMLElement>(`${pane} :is(.k2-ohead .k2-ohead-end, .k2-ohead-line-end) > .k2-btn`)]
              .filter((deed) => deed.checkVisibility({ visibilityProperty: true }) || deed.hasAttribute("data-k2-folded"))
              .map((deed) => (deed.getAttribute("aria-label") ?? deed.textContent ?? "").trim()),
          pane,
        );
      // at the top: the head's deeds; on the phone those at the way back's end, without the ones for a wide screen only
      expect(await names()).toEqual(
        width < 1024
          ? ["Laufzettel", "Weitere Aktionen"]
          : ["Archivieren", "Später", "Markieren", "Hinweis", "Laufzettel", "Weitere Aktionen"],
      );
    });
    await withPage(width, "render", async (page) => {
      const facts = await page.evaluate(
        (pane) =>
          [...document.querySelectorAll<HTMLElement>(`${pane} .k2-ohead .k2-ohead-fact`)]
            .filter((fact) => fact.checkVisibility())
            .map((fact) => fact.querySelector("dt")!.textContent),
        pane,
      );
      expect(facts).toEqual(width < 1024 ? ["Updated", "Expected", "Locations"] : ["Updated", "Expected", "Locations", "Contract"]);
    });
  });

test("between the phone and a wide window the line comes and goes as the head stands", async () => {
  await withPage(1440, "render", async (page) => {
    await scrollTo(page, 600);
    await rolledNow(page, true);
    await page.setViewportSize({ width: 390, height: 700 });
    await rolledNow(page, false);
    await settled(page);
    const phone = await phoneLook(page);
    expect({ line: phone.line, deeds: phone.deeds.length, inert: phone.inert }).toEqual({ line: 0, deeds: 2, inert: false });
    await page.setViewportSize({ width: 1440, height: 700 });
    await scrollTo(page, 600);
    await rolledNow(page, true);
    await settled(page);
    const names = await reachable(page);
    expect([once(names, "Service plan"), once(names, "More actions")]).toEqual([1, 1]);
  });
});

/** Waits until the focus stands in `place`; else says where it stands, and whether the head has turned. */
const focusIn = (page: Page, place: ".k2-ohead" | ".k2-ohead-line") =>
  page
    .waitForFunction((place) => document.activeElement?.closest(place) != null, place)
    .catch(async (error: unknown) => {
      const now = await page.evaluate(() => ({
        focus: `${document.activeElement?.tagName} ${(document.activeElement?.textContent ?? "").trim().slice(0, 20)}`,
        rolled: document.querySelector(".k2-pane[data-head-scrolls]")?.hasAttribute("data-head-rolled"),
        width: window.innerWidth,
      }));
      throw new Error(`the focus is not in ${place}: ${JSON.stringify(now)}`, { cause: error });
    });

/** The focused deed: its name and its place (the head, the line or its end at the way back, the pane's way back). */
const focusPlace = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    return {
      name: (focused?.getAttribute("aria-label") ?? focused?.textContent ?? "").trim(),
      place: focused?.closest(".k2-ohead-line") ? "line" : focused?.closest(".k2-ohead") ? "head" : "elsewhere",
    };
  });

test("narrowed at the top, the deeds at the way back's end are within reach and a deed keeps the focus, both ways", async () => {
  await withPage(1440, "render", async (page) => {
    await page.locator(`${pane} .k2-ohead .k2-ohead-end .k2-btn`, { hasText: "Service plan" }).focus();
    await page.setViewportSize({ width: 390, height: 700 });
    await focusIn(page, ".k2-ohead-line");
    await settled(page);
    const phone = await phoneLook(page);
    expect({ deeds: phone.deeds.length, onTop: phone.onTop, inert: phone.inert }).toEqual({ deeds: 2, onTop: true, inert: false });
    expect(await focusPlace(page)).toEqual({ name: "Service plan", place: "line" });
    await page.setViewportSize({ width: 1440, height: 700 });
    await focusIn(page, ".k2-ohead");
    expect(await focusPlace(page)).toEqual({ name: "Service plan", place: "head" });
  });
});

test("a deed's menu open while the window narrows stays open or closes; then the deed at the way back's end has the focus", async () => {
  await withPage(1440, "render", async (page) => {
    await page.locator(`${pane} .k2-ohead .k2-ohead-end > .k2-btn[aria-label='More actions']`).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.closest("[role='menu']") !== null);
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    // its deed has gone from the head: the menu may stay open with its entry focused, or close on its own
    if (await page.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem")) await page.keyboard.press("Escape");
    await focusIn(page, ".k2-ohead-line");
    expect(await focusPlace(page)).toEqual({ name: "More actions", place: "line" });
  });
});

// a menu and a panel that turn into sheets on the phone, and a menu that stays beside its button there (keepFocus)
for (const [deed, overlay] of [
  ["Später", "menu"],
  ["Markieren", "menu"],
  ["Hinweis", "dialog"],
] as const)
  test(`a ${overlay} of a deed that drops away (${deed}) closes when the window narrows, and the focus stays on a deed in sight`, async () => {
    await withPage(1440, "split", async (page) => {
      await page.locator(`${pane} .k2-ohead .k2-ohead-end .k2-btn[aria-label='${deed}']:visible`).click();
      await page.getByRole(overlay).waitFor();
      await page.setViewportSize({ width: 390, height: 700 });
      // closed the usual way, not left open beside a button that has gone
      await page.getByRole(overlay).waitFor({ state: "hidden" });
      // its deed has gone on the phone, and so has its twin at the way back's end: the focus stands on a control of
      // the pane in sight and within reach (the way back or the "…"), never on the page or on what has gone
      await settled(page);
      expect(
        await page.evaluate((pane) => {
          const focused = document.activeElement;
          return (
            focused instanceof HTMLElement &&
            focused.closest(pane) !== null &&
            focused.matches("a[href], button") &&
            focused.checkVisibility({ visibilityProperty: true }) &&
            focused.closest("[inert]") === null
          );
        }, pane),
      ).toBe(true);
    });
  });

test("390: a panel that drops away, which its caller opens on the phone itself, stays open", async () => {
  await withPage(390, "controlled", async (page) => {
    await page.evaluate(() => window.__openPanel?.(true));
    await page.getByRole("dialog").waitFor();
    await settled(page);
    // only the turn to the phone closes it, not its caller opening it there: once the page settled, it is still open
    await page.getByRole("dialog").waitFor({ state: "visible" });
    expect(await page.evaluate(() => document.querySelector("[role='dialog']")?.checkVisibility() === true)).toBe(true);
  });
});

test("without a way back, a deed of the line that has the focus hands it to the head's when the window narrows", async () => {
  await withPage(1440, "dialog", async (page) => {
    await scrollTo(page, 400);
    await rolledNow(page, true);
    await page.locator(`${pane} .k2-ohead-line-end .k2-btn`, { hasText: "Stornieren" }).focus();
    await page.setViewportSize({ width: 390, height: 700 });
    await focusIn(page, ".k2-ohead");
    expect(await focusPlace(page)).toEqual({ name: "Stornieren", place: "head" });
  });
});

test('390: two deeds with words and "…" fit the way back\'s end as square symbols, and a long way back ends before them', async () => {
  await withPage(390, "room", async (page) => {
    const found = await page.evaluate((pane) => {
      const root = document.querySelector<HTMLElement>(pane)!;
      const back = root.querySelector<HTMLElement>(":scope > .k2-pane-back")!;
      const name = back.querySelector<HTMLElement>(".k2-btn")!.getBoundingClientRect();
      const deeds = [...root.querySelectorAll<HTMLElement>(".k2-ohead-line-end .k2-btn")].filter((deed) => deed.checkVisibility());
      const boxes = deeds.map((deed) => deed.getBoundingClientRect());
      return {
        count: deeds.length,
        square: boxes.every((box) => Math.round(box.width) === Math.round(box.height)),
        frameless: deeds.every((deed) => {
          const style = getComputedStyle(deed);
          return style.borderTopColor === "rgba(0, 0, 0, 0)" && style.backgroundColor === "rgba(0, 0, 0, 0)";
        }),
        nameEndsBefore: name.right <= Math.min(...boxes.map((box) => box.left)) + 0.5,
        inRow: boxes.every((box) => box.right <= back.getBoundingClientRect().right + 0.5),
      };
    }, pane);
    expect(found).toEqual({ count: 3, square: true, frameless: true, nameEndsBefore: true, inRow: true });
  });
});

test("390: more deeds at the way back's end than its room is warned of while developing, and each still answers", async () => {
  await withPage(390, "crowded", async (page) => {
    await scrollTo(page, 10);
    await settled(page);
    expect((await phoneLook(page)).onTop).toBe(true);
  });
  expect(warnings.some((warning) => warning.startsWith("Pane headScrolls: 4 deeds"))).toBe(true);
});

// the recipe's facts hold a link (JSX): read twice, it was made twice on the server, and hydration broke
test("390: the server's page hydrates with the deeds at the way back's end, and they come within reach", async () => {
  await withPage(390, "hydrate", async (page) => {
    const found = await phoneLook(page);
    expect({ line: found.line, headDeeds: found.headDeeds, deeds: found.deeds.length, onTop: found.onTop, inert: found.inert }).toEqual({
      line: 0,
      headDeeds: 0,
      deeds: 2,
      onTop: true,
      inert: false,
    });
    // the head is the page's heading once, and its deeds are there once
    expect(await page.getByRole("heading", { level: 1 }).allTextContents()).toEqual(["Service request SR-2611-00038"]);
    const names = await reachable(page);
    expect([once(names, "Service plan"), once(names, "More actions"), once(names, "Service requests")]).toEqual([1, 1, 1]);
  });
});

test("a phone's sheet takes no head that scrolls away, on the desktop and the phone, and when the window changes", async () => {
  await withPage(1440, "sheet", async (page) => {
    const look = () =>
      page.evaluate(() => {
        const sheet = document.querySelector<HTMLElement>(".k2-pane[data-detail]")!;
        return {
          scrolls: sheet.hasAttribute("data-head-scrolls"),
          line: sheet.querySelector(".k2-ohead-line") !== null,
          above: sheet.querySelector(':scope > [data-slot="head"] > .k2-ohead') !== null,
        };
      });
    expect(await look()).toEqual({ scrolls: false, line: false, above: true });
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    expect(await look()).toEqual({ scrolls: false, line: false, above: true });
    await page.setViewportSize({ width: 1440, height: 700 });
    await settled(page);
    expect(await look()).toEqual({ scrolls: false, line: false, above: true });
  });
});

for (const width of [390, 1180])
  test(`a short split column passes scrolling to the record and keeps its lead value at ${width}`, async () => {
    await withPage(width, "article", async (page) => {
      const grid = page.locator(".k2-fact-grid");
      expect(await grid.locator("dt small").innerText()).toBe("Pflicht");
      expect(await grid.locator("[data-missing] dd").innerText()).toBe("Fehlt");
      expect(await grid.evaluate((grid) => grid.scrollWidth <= grid.clientWidth)).toBe(true);
      expect(await page.locator(".k2-ohead-fact[data-lead] dd").evaluate((el) => getComputedStyle(el).fontSize)).toBe("18px");
      expect(await grid.evaluate((el) => getComputedStyle(el.closest(".k2-scroll")!).overscrollBehaviorY)).toBe("auto");
      await grid.hover();
      await page.mouse.wheel(0, 550);
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-scrolls] > .k2-scroll")!.scrollTop > 100);
      if (width < 1024) return; // The phone keeps the back row and scrolls the title away.
      await page.waitForSelector(".k2-pane[data-head-rolled]");
      const lead = page.locator(".k2-ohead-lead");
      expect(await lead.innerText()).toBe("120 €");
      expect(await lead.evaluate((el) => el.clientWidth >= el.scrollWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    });
  });

test("the image button has a stable crop, one name and a keyboard action", async () => {
  await withPage(390, "article", async (page) => {
    const preview = page.getByRole("img", { name: "Fotos · Noch keine Fotos" });
    expect(await preview.innerText()).toContain("Noch keine Fotos");
    const button = page.getByRole("button", { name: "Foto wählen" });
    await button.locator("img").waitFor();
    expect(await button.innerText()).toBe("+3");
    expect(await button.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual([120, 90]);
    await button.press("Space");
    expect(await button.getAttribute("aria-pressed")).toBe("true");
  });
});

for (const width of [390, 1800])
  test("media and free section content share one text edge at " + width, async () => {
    await withPage(width, "article", async (page) => {
      const parts = await page.locator(".k2-media-layout").evaluate((el) => {
        const photo = el.querySelector(".k2-preview")!;
        const body = el.querySelector(".k2-prose")!;
        const lines = [...document.querySelectorAll(".k2-section-body .k2-inline")];
        return {
          gap: getComputedStyle(el).gap,
          same: photo.getBoundingClientRect().y === body.getBoundingClientRect().y,
          edges: lines.map((row) => row.getBoundingClientRect().x === photo.getBoundingClientRect().x),
          inset: getComputedStyle(body).paddingLeft,
          padding: getComputedStyle(photo).padding,
          flows: lines.map((row) => getComputedStyle(row).gap),
        };
      });
      expect(parts).toEqual({
        gap: "24px",
        same: width === 1800,
        edges: [true, true],
        inset: "0px",
        padding: "16px",
        flows: ["8px 16px", "4px 12px"],
      });
    });
  });
