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

type Live = "server" | "render" | "attach" | "sheet" | "dialog";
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
      // the watch has started: the pane says so once it observes its head (a sheet takes no head that scrolls away)
      if (live !== "sheet")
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

  // The name wins over the facts: the facts go whole first, and only a name longer than the line itself is cut, once
  // no fact stands beside it (Mail's reader head, cloud-dev/mail-composer-v4 v2).
  // (the line of a wide screen; on the phone the head scrolls away whole)
  if (width >= 768)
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
        const long = await measure("Angebot Eichenplatten – Liefertermin für die Werkstatt Nord, Haus am Hang und Café Linde");
        expect(long.cut).toBe(false);
        expect(long.halves).toBe(0);
        // a name longer than the line: cut, and no fact stands beside it
        const endless = await measure("Angebot Eichenplatten – Liefertermin ".repeat(12));
        expect(endless).toEqual({ cut: true, facts: 0, halves: 0 });
        // name lengths between: whatever stands beside the name stands whole
        for (const words of ["Angebot Eichenplatten – Liefertermin", "Angebot Eichenplatten – Liefertermin für die Werkstatt Nord"])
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
              title.textContent = "Angebot";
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
      expect(line.name).toBe("Einlieferung EL-2611-00038");
      expect(line.signs).toBe(0);
      expect(line.inert).toBe(false);
      expect(line.repeats).toEqual(["true", "true"]);
      expect(line.deeds).toBe(2);
      // a name that fills the line still keeps the deeds at a distance: at least as far as the deeds from each other
      if (width >= 768) {
        const room = await page.evaluate((pane) => {
          const line = document.querySelector<HTMLElement>(`${pane} .k2-ohead-line`)!;
          const name = line.querySelector<HTMLElement>(".k2-ohead-line-name")!;
          const before = name.textContent;
          name.textContent = "Einlieferung EL-2611-00038 – Erika Brandl, Kundin 10482, Abholung in der Werkstatt Nord ".repeat(3);
          const deeds = [...line.querySelectorAll<HTMLElement>(".k2-ohead-line-end > .k2-btn")].map((deed) => deed.getBoundingClientRect());
          const found = {
            name: Math.round(deeds[0]!.left - name.getBoundingClientRect().right),
            deeds: Math.round(deeds[1]!.left - deeds[0]!.right),
          };
          name.textContent = before;
          return found;
        }, pane);
        expect(room.name).toBeGreaterThanOrEqual(Math.max(room.deeds, 16));
      }
      // the line's first deed takes the focus and stands in sight
      await page.locator(`${pane} .k2-ohead-line-end .k2-btn`).first().focus();
      expect(await page.evaluate(() => document.activeElement?.closest(".k2-ohead-line") !== null)).toBe(true);
      if (width < 768) {
        expect(line.back).toBe(1);
        expect(line.facts).toBe(0);
      } else {
        expect(line.back).toBe(0);
        // the quiet line and the facts that fit, from the first; a fact with a link stays in the head alone
        expect(line.facts).toBeGreaterThanOrEqual(3);
        expect(await page.locator(`${pane} .k2-ohead-line`).getByText("VT-2610-00012").count()).toBe(0);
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
        await rolledNow(page, top > 0);
        const names = await reachable(page);
        expect([once(names, "Laufzettel"), once(names, "Weitere Aktionen"), once(names, "Einlieferungen")]).toEqual([
          1,
          1,
          width < 768 ? 1 : 0,
        ]);
      }
    });
  });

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
      expect(await where()).toEqual({ name: "Laufzettel", place: "head" });
      await scrollTo(page, 400);
      await rolledNow(page, true);
      expect(await where()).toEqual({ name: "Laufzettel", place: "line" });
      await scrollTo(page, 0);
      await rolledNow(page, false);
      expect(await where()).toEqual({ name: "Laufzettel", place: "head" });
      if (width < 768) {
        // the line's way back hands the focus to the pane's way back it covered
        await scrollTo(page, 400);
        await rolledNow(page, true);
        await page.locator(`${pane} .k2-ohead-line-back .k2-btn`).focus();
        await scrollTo(page, 0);
        await rolledNow(page, false);
        expect(await where()).toEqual({ name: "Einlieferungen", place: "back" });
      }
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

for (const width of [1440, 390])
  test(`${width}: a deed's open menu stays open while the head turns; closed, its deed's twin takes the focus`, async () => {
    await withPage(width, "render", async (page) => {
      for (const [side, top, rolled, twin] of [
        [".k2-ohead .k2-ohead-end", 400, true, "line"],
        [".k2-ohead-line-end", 0, false, "head"],
      ] as const) {
        await page.locator(`${pane} ${side} .k2-btn[aria-label='Weitere Aktionen']`).focus();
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
        expect(await focusNow(page)).toEqual({ name: "Weitere Aktionen", place: twin, open: 0 });
      }
    });
  });

for (const width of [1440, 390])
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

for (const width of [1440, 390])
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
      expect(once(await reachable(page), "Laufzettel")).toBe(2);
      expect(await page.locator(pane).getAttribute("data-head-held")).toBe("");
      // the overlay goes, the focus falls to the page: no focus comes back
      await page.evaluate(() => document.getElementById("foreign-overlay")!.remove());
      await page.waitForFunction((pane) => !document.querySelector(pane)!.hasAttribute("data-head-held"), pane);
      await settled(page);
      expect(once(await reachable(page), "Laufzettel")).toBe(1);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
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
