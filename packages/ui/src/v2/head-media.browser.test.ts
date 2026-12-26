import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-media.client";
import { measureV2Layout } from "./testing";

// The second part of the design pass (26.11.), in the browser on the recipes that use it: a page head of two rows
// (path and deeds, then the filter bar with count, order and display), a selection that takes the bar's place at the
// same height and folds what has no room into its "…", media tiles that people select, the large preview of
// the open file, a storage quota in the sidebar, marks in table cells, and settings with their value beside them.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

type Case =
  | "list"
  | "closed"
  | "grid"
  | "selecting"
  | "settings"
  | "states"
  | "canvas"
  | "path"
  | "path-chip"
  | "split-canvas"
  | "split-list-canvas"
  | "split-tall-canvas"
  | "invitation"
  | "selection"
  | "selection-four"
  | "chat-canvas"
  | "chat-split-canvas"
  | "long"
  | "areas"
  | "empty-ways";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-media.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (which: Case, run: (page: Page) => Promise<void>, width = 1440, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  // a real address, so a sort or filter chosen in the bar can write it
  await page.route("http://head-media.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="${["list", "closed", "grid", "selecting", "settings"].includes(which) ? "en-GB" : "de"}"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style><script>window.__k2HeadMediaCase = ${JSON.stringify(which)};</script></head><body class="k2-ui"><div id="root"></div></body></html>`,
    }),
  );
  try {
    await page.goto("http://head-media.test/dateien");
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // The hidden alternative (table or phone rows) defers its pictures until it has a layout.
    await page.locator('.k2-mk[data-image=""]:visible').first().waitFor({ state: "hidden" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const rect = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width, height: box.height };
    });

// On the phone how the list shows stays in reach: the order keeps its own button, the grouping and the display wait in
// one menu "Ansicht". One state per test, each on its own page, so a slow page never takes the budget of another.
const ansicht = (page: Page) => page.locator(".k2-fbar-view").getByRole("button", { name: "View" });
const order = (page: Page) => page.locator(":is(.k2-fbar-order, .k2-fbar-tail .k2-order) .k2-btn").locator("visible=true").first();

test("on the phone 'Ansicht' stands at the end of the bar, inside the window and whole: the strip fades before it", async () => {
  await withPage(
    "closed",
    async (page) => {
      const button = ansicht(page);
      await button.waitFor({ state: "visible" });
      const box = (await button.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(
        await page.locator(".k2-fbar").evaluate((bar) => getComputedStyle(bar).webkitMaskImage || getComputedStyle(bar).maskImage),
      ).toBe("none");
    },
    390,
  );
});

test("on the phone the order keeps its own button and 'Ansicht' holds how the list shows", async () => {
  await withPage(
    "closed",
    async (page) => {
      await order(page).waitFor({ state: "visible" });
      await ansicht(page).click();
      await settled(page);
      const menu = page.getByRole("menu");
      expect(await menu.getByText("Layout", { exact: true }).count()).toBe(1);
      expect(await menu.getByText("Sortierung", { exact: true }).count()).toBe(0);
      expect(await menu.getByRole("menuitemradio", { name: "Grid" }).count()).toBe(1);
    },
    390,
  );
});

test("on the phone a sort chosen at the order writes the list's address, as the sort of the desktop does", async () => {
  await withPage(
    "closed",
    async (page) => {
      await order(page).click();
      await settled(page);
      await page
        .getByRole("menuitemradio", { name: /Changed/ })
        .or(page.getByRole("option", { name: /Changed/ }))
        .locator("visible=true")
        .first()
        .click();
      await settled(page);
      expect(await page.evaluate(() => new URL(location.href).searchParams.get("sort"))).toMatch(/^changed\./);
    },
    390,
  );
});

test("at the length limit of the address the phone's order locks a sort that would not fit, as the desktop's does", async () => {
  await withPage(
    "long",
    async (page) => {
      await order(page).click();
      await settled(page);
      const choice = (name: string) =>
        page.getByRole("menuitemradio", { name }).or(page.getByRole("option", { name })).locator("visible=true").first();
      expect(await choice("Geändert ↓").getAttribute("aria-disabled")).toBe("true");
      expect(await choice("Name ↑").evaluate((entry) => entry.getAttribute("aria-checked") ?? entry.getAttribute("aria-selected"))).toBe(
        "true",
      );
    },
    390,
  );
});

test("menu entries in their data colour: a dot or the symbol, readable on the menu in light and dark, a neutral dot for what is no colour", async () => {
  await withPage("areas", async (page) => {
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((next) => document.body.setAttribute("data-theme", next), theme);
      await page.getByRole("button", { name: /Bereich/ }).click();
      await settled(page);
      const found = await page.evaluate(() => {
        const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const light = (channels: number[]) => {
          const [r, g, b] = channels.map((channel) => {
            const v = channel / 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          }) as [number, number, number];
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: number[], b: number[]) => {
          const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
          return (hi + 0.05) / (lo + 0.05);
        };
        const menu = document.querySelector<HTMLElement>(".k2-menu")!;
        const surface = rgb(getComputedStyle(menu).backgroundColor);
        return [...menu.querySelectorAll<HTMLElement>(".k2-mi")].map((entry) => {
          const lead = entry.querySelector<HTMLElement>(".k2-mi-lead")!;
          const mark = lead.querySelector<HTMLElement>(".k2-mi-dot, .k2-icon");
          return {
            label: entry.querySelector(".k2-mi-label")!.textContent,
            mark: mark ? (mark.classList.contains("k2-mi-dot") ? "dot" : "icon") : "none",
            // a dot is drawn by its ground, a symbol by its colour
            contrast: mark
              ? Math.round(
                  ratio(
                    rgb(mark.classList.contains("k2-mi-dot") ? getComputedStyle(mark).backgroundColor : getComputedStyle(mark).color),
                    surface,
                  ) * 10,
                ) / 10
              : 0,
            style: lead.getAttribute("style") ?? "",
            colored: lead.hasAttribute("data-color"),
          };
        });
      });
      expect(found.map(({ label, mark }) => [label, mark])).toEqual([
        ["Werkstatt", "dot"],
        ["Kunden", "dot"],
        ["Einkauf", "icon"],
        ["Archiv", "dot"],
        ["Ohne Farbe", "dot"],
      ]);
      // a hex colour keeps 3:1 on the menu, also the pale one
      for (const entry of found.slice(0, 3))
        expect({ theme, entry: entry.label, ok: entry.contrast >= 3 }).toEqual({ theme, entry: entry.label, ok: true });
      // a value that is no colour reaches no style and stays neutral: a neutral dot, no colour of its own
      expect(found[4]!.style).not.toContain("position");
      expect(found[4]!.style).not.toContain("#008f4c");
      expect(found[4]!.colored).toBe(false);
      await page.keyboard.press("Escape");
      await settled(page);
    }
  });
});

test("on the desktop the display is a menu of its own beside the order, and the phone's menu stays away", async () => {
  await withPage("list", async (page) => {
    await page.locator(".k2-fbar-view").waitFor({ state: "hidden" });
    await page.locator(".k2-fbar-display").getByRole("button", { name: /List/ }).waitFor({ state: "visible" });
    // choosing the grid shows the grid
    await page.locator(".k2-fbar-display").getByRole("button", { name: /List/ }).click();
    await settled(page);
    await page.getByRole("menu").getByRole("menuitemradio", { name: "Grid" }).click();
    await settled(page);
    expect(await page.locator(".k2-tiles").count()).toBe(1);
  });
});

test("the head has two full-width rows above list and detail: path and deeds, then the filter bar", async () => {
  await withPage("list", async (page) => {
    const head = await rect(page, "[data-slot='head'] > .k2-bar");
    const bar = await rect(page, ".k2-fbar");
    const list = await rect(page, ".k2-table");
    const detail = await rect(page, ".k2-pane[data-detail]");
    // the filter bar is the status row of its list: 52 px, right under the head, over list and detail alike
    expect(bar.height).toBe(52);
    expect(Math.round(bar.top)).toBe(Math.round(head.bottom));
    expect(bar.right).toBeGreaterThanOrEqual(detail.right - 1);
    expect(Math.round(list.top)).toBeGreaterThanOrEqual(Math.round(bar.bottom));
    // no third row: the list's own head row and the detail's head start where the bar ends
    expect(await page.locator(".k2-bar[data-status-row]").count()).toBe(0);
    // count, order and display at its end
    const tail = await page.locator(".k2-fbar-tail").evaluate((element) => ({
      results: element.querySelector(".k2-fbar-results")?.textContent,
      buttons: [...element.querySelectorAll(".k2-btn")].map((button) => button.textContent?.trim()),
    }));
    expect(tail.results).toBe("13 items · 186 MB");
    expect(tail.buttons.at(-1)).toBe("List");
  });
});

// a filter bar that ends in count, order and display in a column of 550 px or less while the window is wide (beside a
// sidebar and a side column): the end goes to a line of its own instead of pressing the statements or lying over them
for (const width of [550, 450, 400])
  test(`on a desktop a filter bar of ${width} px keeps its count, order and display apart from the statements`, async () => {
    await withPage("list", async (page) => {
      await page.evaluate((root) => {
        document.getElementById("root")!.style.width = `${root}px`;
      }, width);
      await settled(page);
      const parts = await page.locator(".k2-fbar").evaluate((element) => {
        const box = (node: Element) => {
          const r = node.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const tail = element.querySelector(".k2-fbar-tail")!;
        return {
          bar: box(element),
          flow: box(element.querySelector(".k2-fbar-flow")!),
          items: [...element.querySelectorAll(".k2-fbar-flow > *, .k2-fbar-flow .k2-btn")].map(box),
          tail: [...tail.querySelectorAll(".k2-fbar-results, .k2-btn")].map(box),
        };
      });
      const apart = (a: (typeof parts)["bar"], b: (typeof parts)["bar"]) =>
        a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
      for (const item of parts.items) {
        // each statement and button stands inside the statements' room, and nothing of the end lies over it
        expect(item.right).toBeLessThanOrEqual(parts.flow.right + 0.5);
        for (const end of parts.tail) expect(apart(item, end)).toBe(true);
      }
      for (const end of parts.tail) {
        expect(end.left).toBeGreaterThanOrEqual(parts.bar.left - 0.5);
        expect(end.right).toBeLessThanOrEqual(parts.bar.right + 0.5);
      }
      // the statements keep the room of one statement (240 px) instead of what the end leaves them
      expect(parts.flow.right - parts.flow.left).toBeGreaterThanOrEqual(240);
    });
  });

// who shares a file: a team (a mark) and a person in one section start their names on one edge (W1b #4206 r5)
for (const width of [1440, 390])
  test(`at ${width} px a team and a person in the sharing of a file start their names on one edge`, async () => {
    await withPage(
      "list",
      async (page) => {
        const edges = await page
          .locator(".k2-sec", { hasText: "Sharing" })
          .locator(":scope > .k2-row .k2-row-title")
          .evaluateAll((titles) => titles.map((title) => Math.round(title.getBoundingClientRect().left)));
        expect(edges.length).toBe(2);
        expect(new Set(edges).size).toBe(1);
      },
      width,
    );
  });

// one line between groups: the last row of a group and the head of the next never draw two lines at one edge, in the
// table and in its phone rows (Valentin 26.11., NO DOUBLE LINES)
for (const width of [1440, 1024, 390])
  test(`a grouped list draws one line between its groups at ${width} px`, async () => {
    await withPage(
      "list",
      async (page) => {
        if (width < 1024) {
          await page.evaluate(() => document.querySelector(".k2-pane[data-detail]")?.remove());
          await settled(page);
        }
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect(layout.double).toEqual([]);
      },
      width,
    );
  });

// while the window is dragged narrower, no drawn frame shows a cut word: the bar folds its deeds before the frame is
// drawn, not one deed per frame (review r13)
test("a selection folds its deeds before the next frame is drawn, so no frame shows a cut word", async () => {
  await withPage("selection-four", async (page) => {
    const frames = await page.evaluate(async () => {
      const root = document.getElementById("root")!;
      const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      // what a person sees after a frame: words of the bar wider than their place
      const cut = () =>
        [...document.querySelectorAll<HTMLElement>(".k2-bar[data-selecting] :is(.k2-status-lead, .k2-btn-label)")]
          .filter((words) => words.getClientRects().length > 0 && getComputedStyle(words).clipPath === "none")
          .filter((words) => words.scrollWidth > words.clientWidth + 1)
          .map((words) => words.textContent);
      root.style.width = "1100px";
      await drawn();
      await drawn();
      const seen: string[][] = [];
      for (const width of [900, 760, 640]) {
        root.style.width = `${width}px`;
        for (let frame = 0; frame < 4; frame++) {
          await drawn();
          seen.push(cut().filter((words): words is string => words !== null));
        }
      }
      return seen;
    });
    expect(frames.flat()).toEqual([]);
  });
});

// four deeds with long words and the size of the selection in a column that cannot hold them all: the last deeds go
// whole into the bar's "…" before any word is cut, and each deed stays reachable once (W1b #4206 r5: "In d…" at 1440)
for (const column of [900, 760, 640])
  test(`a selection in a column of ${column} px folds its deeds into "…" before a word is cut`, async () => {
    await withPage("selection-four", async (page) => {
      await page.evaluate((width) => {
        document.getElementById("root")!.style.width = `${width}px`;
      }, column);
      await settled(page);
      await page.waitForTimeout(50);
      const bar = await page.locator(".k2-bar[data-selecting]").evaluate((element) => {
        const edge = element.getBoundingClientRect();
        const parts = [...element.querySelectorAll<HTMLElement>(".k2-bar-start > *, .k2-bar-end > *, .k2-status-acts > *")].filter(
          (part) => part.getClientRects().length > 0,
        );
        return {
          // nothing runs out of the bar, and no word in it is cut
          inside: parts.every((part) => part.getBoundingClientRect().right <= edge.right + 0.5),
          cut: parts
            .flatMap((part) => [part, ...part.querySelectorAll<HTMLElement>(".k2-btn-label")])
            .filter((part) => part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).clipPath === "none")
            .map((part) => part.textContent),
          shown: [...element.querySelectorAll<HTMLElement>(".k2-bar-end > .k2-btn, .k2-status-acts > .k2-btn")]
            .filter((button) => button.getClientRects().length > 0)
            .map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
        };
      });
      expect(bar.inside).toBe(true);
      expect(bar.cut).toEqual([]);
      const all = ["Teilen", "Herunterladen", "In den Ordner verschieben", "In den Papierkorb"];
      expect(all.slice(0, bar.shown.length)).toEqual(bar.shown);
      if (bar.shown.length < all.length) {
        await page.locator(".k2-bar[data-selecting] .k2-bar-fold .k2-btn").click();
        await settled(page);
        expect(await page.getByRole("menu").getByRole("menuitem").allTextContents()).toEqual(all.slice(bar.shown.length));
      }
    });
  });

for (const width of [1440, 1024, 390])
  test(`a selection with six deeds shows those that fit in their order and the rest in its '…', its count in 14 px 600, and nothing leaves its bar at ${width} px (Files v3)`, async () => {
    await withPage(
      "selection",
      async (page) => {
        const found = await page.evaluate(() => {
          const bar = document.querySelector(".k2-bar[data-selecting]")!;
          const box = bar.getBoundingClientRect();
          const lead = getComputedStyle(bar.querySelector(".k2-status-lead")!);
          const deeds = [...bar.querySelectorAll<HTMLElement>(".k2-bar-end > .k2-btn, .k2-status-acts > .k2-btn")]
            .filter((button) => button.getClientRects().length > 0)
            .map((button) => ({
              name: button.getAttribute("aria-label") ?? button.textContent?.trim(),
              rect: button.getBoundingClientRect(),
            }));
          return {
            count: [lead.fontSize, lead.fontWeight],
            deeds: deeds.map((deed) => deed.name),
            // in the bar's line, every deed inside the bar
            inside: deeds.every((deed) => deed.rect.right <= box.right + 0.5 && deed.rect.left >= 0),
          };
        });
        expect(found.count).toEqual(["14px", "600"]);
        const all = ["Teilen", "Verschieben", "Als ZIP laden", "Löschen", "In Ordner kopieren", "PDFs zusammenführen"];
        // the deeds that fit stand in their order, the way out (×) last; the rest wait in the bar's "…" in their order
        const shown = found.deeds.filter((name) => name !== "Auswahl aufheben" && all.includes(name ?? ""));
        expect(shown).toEqual(all.slice(0, shown.length));
        expect(found.inside).toBe(true);
        if (shown.length < all.length) {
          await page.locator(".k2-bar[data-selecting] .k2-bar-fold .k2-btn").click();
          await settled(page);
          expect(await page.getByRole("menu").getByRole("menuitem").allTextContents()).toEqual(all.slice(shown.length));
          await page.keyboard.press("Escape");
          await settled(page);
        }
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect(layout.problems).toEqual([]);
      },
      width,
    );
  });

test("a selection takes the bar's place at the same height, so the list does not move", async () => {
  let before = 0;
  await withPage("grid", async (page) => {
    before = (await rect(page, ".k2-tiles")).top;
  });
  await withPage("selecting", async (page) => {
    const bar = await rect(page, ".k2-bar[data-selecting]");
    expect(bar.height).toBe(52);
    expect((await rect(page, ".k2-tiles")).top).toBe(before);
    expect(await page.locator(".k2-bar[data-selecting] .k2-status-lead").textContent()).toBe("3 selected");
  });
});

for (const width of [390, 1440])
  test(`a media tile's name that does not fit ends in '…' and keeps its whole name for those who hover (DR #4229, ${width})`, async () => {
    await withPage(
      "grid",
      async (page) => {
        // The English filenames fit a desktop tile in some system fonts. Measure the same face as the recipe.
        const face = resolve(import.meta.dir, "../../node_modules/@fontsource/onest/files/onest-latin-500-normal.woff2");
        await page.addStyleTag({
          content: `@font-face{font-family:Onest;font-weight:500;src:url(data:font/woff2;base64,${readFileSync(face).toString("base64")})}`,
        });
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        const titles = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".k2-tiles[data-variant='media'] .k2-tile-title")].map((title) => {
            // the element that holds the words is the one that cuts them, so the "…" stands on the words themselves
            const words = title.querySelector<HTMLElement>(":scope > .k2-row-open") ?? title;
            return {
              name: title.textContent ?? "",
              cut: words.scrollWidth > words.clientWidth + 1,
              ellipsis: getComputedStyle(words).textOverflow,
              hover: title.getAttribute("title"),
            };
          }),
        );
        // the recipe's long names do not fit a tile of the phone or of the desktop
        expect(titles.some((title) => title.cut)).toBe(true);
        for (const title of titles.filter((each) => each.cut))
          expect({ name: title.name, ellipsis: title.ellipsis }).toEqual({ name: title.name, ellipsis: "ellipsis" });
        for (const title of titles) expect(title.hover).toBe(title.name);
      },
      width,
    );
  });

test("media tiles: picture 4:3, a box that shows on hover and on every tile while one is selected", async () => {
  await withPage("grid", async (page) => {
    const tile = page.locator(".k2-tiles[data-variant='media'] > .k2-tile").first();
    const shape = await tile.evaluate((element) => {
      const picture = element.querySelector(".k2-tile-media > .k2-mk")!.getBoundingClientRect();
      return {
        wide: element.getBoundingClientRect().width >= 160,
        ratio: Math.round((picture.width / picture.height) * 100) / 100,
        box: getComputedStyle(element.querySelector(".k2-tile-check")!).opacity,
      };
    });
    expect(shape).toEqual({ wide: true, ratio: 1.33, box: "0" });
    await tile.hover();
    await settled(page);
    expect(await tile.locator(".k2-tile-check").evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
    // the box is named by the tile's title and selects it
    await page.getByRole("checkbox", { name: "Oak front view.jpg" }).check();
    await settled(page);
    const selected = await tile.evaluate((element) => ({
      on: element.hasAttribute("data-selected"),
      background: getComputedStyle(element).backgroundColor,
      line: getComputedStyle(element).boxShadow,
    }));
    expect(selected.on).toBe(true);
    expect(selected.background).toBe("rgb(239, 246, 255)");
    expect(selected.line).toContain("inset");
    // while one is selected every box shows, and the selection bar has taken the filter bar's place
    const boxes = await page
      .locator(".k2-tile-check")
      .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).opacity));
    expect(new Set(boxes)).toEqual(new Set(["1"]));
    expect(await page.locator(".k2-bar[data-selecting] .k2-status-lead").textContent()).toBe("1 selected");
  });
});

test("on touch every box shows, and the tile still opens its file", async () => {
  await withPage(
    "grid",
    async (page) => {
      expect(
        await page
          .locator(".k2-tile-check")
          .first()
          .evaluate((element) => getComputedStyle(element).opacity),
      ).toBe("1");
      expect(await page.locator(".k2-tile-title a").first().getAttribute("href")).toBe("#front");
    },
    390,
    true,
  );
});

test("the open file shows a large preview 4:3 from edge to edge, and the list leads each file with its thumbnail", async () => {
  await withPage("list", async (page) => {
    const preview = await page.locator("[data-k2-part='Preview']").evaluate((element) => {
      const box = element.getBoundingClientRect();
      const pane = element.closest(".k2-pane")!.getBoundingClientRect();
      return {
        state: element.getAttribute("data-image"),
        name: element.getAttribute("aria-label"),
        ratio: Math.round((box.width / box.height) * 100) / 100,
        edges: [Math.round(box.left - pane.left), Math.round(pane.right - box.right)],
      };
    });
    expect(preview).toEqual({ state: "shown", name: "Preview of Oak front view.jpg", ratio: 1.33, edges: [20, 20] });
    const cell = await page
      .locator(".k2-table tbody tr:not([data-group]) td .k2-cell-lead")
      .first()
      .evaluate((element) => ({
        mark: element.querySelector(".k2-mk")?.getBoundingClientRect().width,
        name: element.querySelector(".k2-cell-line")?.textContent,
      }));
    // a table whose rows lead with a mark: rows of 44 px, marks of 32, as the mockup's list of files
    expect(cell.mark).toBe(32);
    expect(cell.name).toBe("Survey");
    expect(
      await page
        .locator(".k2-table[data-marks] tbody tr:not([data-group]) td")
        .first()
        .evaluate((td) => Math.round(td.getBoundingClientRect().height)),
    ).toBe(44);
    // the owner leads its cell as a person
    expect(await page.locator(".k2-table td .k2-cell-lead > .k2-av").count()).toBeGreaterThan(5);
  });
});

// A selectable table keeps a file's picture beside the box, both in a narrow pane and on the phone.
for (const width of [1024, 390])
  test(`the box selects a file and its thumbnail opens it at ${width} px`, async () => {
    await withPage(
      "list",
      async (page) => {
        // on the phone the open file stands over the list: back to the list, as its way back does
        if (width === 390) {
          await page.evaluate(() => document.querySelector(".k2-pane[data-detail]")?.remove());
          await settled(page);
        }
        const file = page.locator(".k2-table-phone .k2-row", { hasText: "Oak front view.jpg" });
        await file.locator('.k2-row-lead > .k2-mk[data-image="shown"]').waitFor();
        const lead = await file.evaluate((row) => {
          const box = row.querySelector(".k2-mark-input")!.getBoundingClientRect();
          const picture = row.querySelector(".k2-row-lead > .k2-mk")!;
          const mark = picture.getBoundingClientRect();
          const text = row.querySelector(".k2-row-title")!.getBoundingClientRect();
          const edge = row.getBoundingClientRect();
          return {
            box: box.width >= 44 && box.height >= 44,
            visible: mark.width > 0 && getComputedStyle(picture).opacity === "1",
            order: box.left >= edge.left && box.right <= mark.left && mark.right <= text.left && text.right <= edge.right + 0.5,
          };
        });
        expect(lead).toEqual({ box: true, visible: true, order: true });
        const check = file.getByRole("checkbox");
        await check.tap();
        await settled(page);
        expect(await check.isChecked()).toBe(true);
        expect(new URL(page.url()).hash).toBe("");
        const picture = (await file.locator(".k2-row-lead > .k2-mk").boundingBox())!;
        await page.touchscreen.tap(picture.x + picture.width / 2, picture.y + picture.height / 2);
        await page.waitForURL((url) => url.hash === "#front");
        expect(await check.isChecked()).toBe(true);
      },
      width,
      true,
    );
  });

test("the sidebar shows what the storage uses, as a meter with its words", async () => {
  await withPage("list", async (page) => {
    const meter = page.getByRole("meter", { name: "Workshop" });
    expect(await meter.getAttribute("aria-valuetext")).toBe("38.2 of 100 GB");
    expect(await meter.getAttribute("data-status")).toBeNull();
    expect(
      await meter.locator(".k2-nav-quota-track > i").evaluate((element) => Math.round(element.getBoundingClientRect().width)),
    ).toBeGreaterThan(0);
  });
});

test("a setting goes to one column by the width of its pane, so its name never runs into its value (review #4223)", async () => {
  // at 800 px of window the settings pane is narrow beside the sidebar and the side column, while the window is no phone;
  // at 1240 and 1300 the pane is about 630 and 690 px: room for name and value, but not for a deed beside them too
  // one page, its window set to each width in turn: the layout follows the pane's width alone
  await withPage(
    "settings",
    async (page) => {
      for (const width of [800, 1024, 1240, 1300, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const crossed = await page.evaluate(() =>
          [...document.querySelectorAll("[data-k2-part='Setting']")]
            .map((setting) => {
              const label = setting.querySelector<HTMLElement>(".k2-field-label")!;
              const control = setting
                .querySelector(":scope > :not(.k2-field-label, .k2-field-message, .k2-field-was, .k2-field-action)")!
                .getBoundingClientRect();
              const box = label.getBoundingClientRect();
              const beside = control.left > box.left;
              // beside its value a name keeps the room of a short name in one line ("Angemeldet bleiben")
              const cramped = beside && (box.width < 160 || box.height > 20);
              return {
                name: label.textContent,
                bad: cramped || label.scrollWidth > label.clientWidth + 1 || (beside && box.right > control.left),
              };
            })
            .filter((setting) => setting.bad)
            .map((setting) => setting.name),
        );
        expect({ width, crossed }).toEqual({ width, crossed: [] });
      }
    },
    800,
  );
});

test("a setting stands with its value beside its name, and an unsaved change says what it was", async () => {
  await withPage("settings", async (page) => {
    const setting = page.locator("[data-k2-part='Setting']").first();
    const found = await setting.evaluate((element) => {
      const label = element.querySelector(".k2-field-label")!.getBoundingClientRect();
      const control = element.querySelector(".k2-input")!.getBoundingClientRect();
      const was = element.querySelector(".k2-field-was");
      return {
        beside: control.left > label.right,
        width: Math.round(control.width),
        was: was?.textContent,
        under: was ? was.getBoundingClientRect().top >= control.bottom : false,
      };
    });
    expect(found).toEqual({ beside: true, width: 300, was: "changed · was 12 h", under: true });
    // the controls of all settings stand in one line down the page
    const lefts = await page
      .locator("[data-k2-part='Setting'] > :is(.k2-input, .k2-check)")
      .evaluateAll((elements) => [...new Set(elements.map((element) => Math.round(element.getBoundingClientRect().left)))]);
    expect(lefts.length).toBe(1);
    // the deed of a setting stands at the end of its name's line, between the name and the value, and moves no value
    const deed = await page.evaluate(() => {
      const setting = document.querySelector("[data-k2-part='Setting'][data-action]")!;
      const button = setting.querySelector(".k2-field-action button")!;
      const box = button.getBoundingClientRect();
      const name = setting.querySelector(".k2-field-label")!.getBoundingClientRect();
      const control = setting.querySelector(".k2-input")!.getBoundingClientRect();
      return {
        name: button.textContent?.trim(),
        between: box.left >= name.right - 1 && box.right <= control.left,
        top: Math.abs(box.top - name.top) < 4,
      };
    });
    expect(deed).toEqual({ name: "Reset to default", between: true, top: true });
    // the keys follow the eye: the name's deed comes first, then the value it stands before (WCAG 2.4.3)
    await page.locator("[data-k2-part='Setting'][data-action] .k2-field-action button").focus();
    await page.keyboard.press("Tab");
    const inValue = () =>
      page.evaluate(() => {
        const setting = document.querySelector("[data-k2-part='Setting'][data-action]")!;
        return !!document.activeElement && setting.contains(document.activeElement) && !document.activeElement.closest(".k2-field-action");
      });
    expect(await inValue()).toBe(true);
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Reset to default");
  });
  await withPage(
    "settings",
    async (page) => {
      const found = await page
        .locator("[data-k2-part='Setting']")
        .first()
        .evaluate((element) => ({
          under:
            element.querySelector(".k2-input")!.getBoundingClientRect().top >=
            element.querySelector(".k2-field-label")!.getBoundingClientRect().bottom,
        }));
      expect(found).toEqual({ under: true });
    },
    390,
  );
});

test("the settings page keeps its change count and both actions in view across the split", async () => {
  await withPage("settings", async (page) => {
    const bar = page.getByRole("region", { name: "Unsaved changes" });
    await bar.getByText("1 change", { exact: true }).waitFor();
    for (const width of [1440, 1024, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const visible = await bar.evaluate((bar) => {
        const bounds = bar.getBoundingClientRect();
        const count = bar.querySelector("b")!;
        return {
          inside: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
          whole: count.offsetWidth <= count.parentElement!.clientWidth,
          actions: [...bar.querySelectorAll("button")]
            .filter((button) => {
              const box = button.getBoundingClientRect();
              return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            })
            .map((button) => button.textContent?.trim()),
        };
      });
      expect({ width, ...visible }).toEqual({ width, inside: true, whole: true, actions: ["Discard", "Save"] });
    }
    const hours = page.locator('[data-k2-part="Setting"] input').first();
    await bar.getByRole("button", { name: "Discard" }).click();
    await bar.waitFor({ state: "detached" });
    expect(await hours.inputValue()).toBe("12");
    await hours.fill("7");
    await bar.getByRole("button", { name: "Save" }).click();
    await bar.waitFor({ state: "detached" });
    await hours.fill("6");
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    expect(await hours.inputValue()).toBe("7");
  });
});

test("the settings page keeps the same draft when the account switches move between phone and desktop", async () => {
  await withPage(
    "settings",
    async (page) => {
      const bar = page.getByRole("region", { name: "Unsaved changes" });
      await bar.getByRole("button", { name: "Discard" }).tap();
      await bar.waitFor({ state: "detached" });
      const guests = page.getByRole("switch", { name: "Guests" });
      await guests.locator("..").tap();
      await bar.getByText("1 change", { exact: true }).waitFor();
      expect(await guests.isChecked()).toBe(false);
      await page.setViewportSize({ width: 1440, height: 900 });
      await settled(page);
      await page.locator(".k2-table").getByRole("switch", { name: "Guests" }).waitFor();
      expect(await guests.isChecked()).toBe(false);
      await guests.press("Space");
      await bar.waitFor({ state: "detached" });
      expect(await guests.isChecked()).toBe(true);
    },
    390,
    true,
  );
});

test("on the phone the sidebar's button that floats alone takes no press from what stands beside and under it", async () => {
  await withPage(
    "settings",
    async (page) => {
      const found = await page.evaluate(() => {
        const toggle = document.querySelector<HTMLElement>(".k2-ws-toggle")!;
        const taken: string[] = [];
        const parts = [...document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, label")];
        for (const part of parts) {
          // a switch's box stands for its hidden input
          const shown = part.matches("input") ? part.parentElement! : part;
          if (part === toggle || !shown.checkVisibility({ visibilityProperty: true })) continue;
          shown.scrollIntoView({ block: "start" });
          const box = shown.getBoundingClientRect();
          const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
          const own = toggle.getBoundingClientRect();
          // what lies under the button itself is covered, as before
          if (x >= own.left && x <= own.right && y >= own.top && y <= own.bottom) continue;
          if (toggle.contains(document.elementFromPoint(x, y))) taken.push(shown.outerHTML.slice(0, 120));
        }
        window.scrollTo(0, 0);
        for (const scroller of document.querySelectorAll(".k2-scroll")) scroller.scrollTop = 0;
        const own = toggle.getBoundingClientRect();
        const [x, y] = [own.left + own.width / 2, own.top + own.height / 2];
        const beyond = [
          [own.left - 2, y],
          [own.right + 2, y],
          [x, own.top - 2],
          [x, own.bottom + 2],
        ].filter(([left, top]) => toggle.contains(document.elementFromPoint(left!, top!))).length;
        return { alone: toggle.parentElement!.hasAttribute("data-toggle-only"), checked: parts.length, taken, beyond };
      });
      expect(found.alone).toBe(true);
      expect(found.checked).toBeGreaterThan(3);
      expect(found.taken).toEqual([]);
      expect(found.beyond).toBe(0);
    },
    390,
    true,
  );
});

test("on the phone the buttons of a page head and the sidebar's button beside them take a finger on 44 px", async () => {
  await withPage(
    "list",
    async (page) => {
      const small = await page.locator('[data-slot="head"] > .k2-ws-toggle, [data-slot="head"] > .k2-bar > .k2-bar-end .k2-btn').evaluateAll(
        (all) =>
          all
            .filter((each) => each.checkVisibility({ visibilityProperty: true }))
            .map((each) => {
              const box = each.getBoundingClientRect();
              const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
              const hits = (dx: number, dy: number) => each.contains(document.elementFromPoint(x + dx, y + dy));
              return { name: each.getAttribute("aria-label") ?? each.textContent, down: hits(0, -21) && hits(0, 21) };
            }),
      );
      expect(small.length).toBeGreaterThan(0);
      expect(small.filter(({ down }) => !down)).toEqual([]);
    },
    390,
    true,
  );
});

test("the states of an entry stand whole under its lines and wrap; rows without states keep their height", async () => {
  for (const width of [1440, 390])
    await withPage(
      "states",
      async (page) => {
        const found = await page.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")];
          const states = rows[1]!.querySelector(".k2-row-states")!;
          const title = rows[1]!.querySelector(".k2-row-title")!.getBoundingClientRect();
          const chips = [...states.querySelectorAll(".k2-chip")];
          const row = rows[1]!.getBoundingClientRect();
          return {
            heights: [Math.round(rows[0]!.getBoundingClientRect().height), Math.round(rows[3]!.getBoundingClientRect().height)],
            edge: Math.round(states.getBoundingClientRect().left - title.left),
            under: states.getBoundingClientRect().top >= title.bottom,
            whole: chips.every((chip) => chip.scrollWidth <= chip.clientWidth + 1 && chip.getBoundingClientRect().right <= row.right),
            lines: new Set(chips.map((chip) => Math.round(chip.getBoundingClientRect().top))).size,
            long: (() => {
              const chip = rows[2]!.querySelector(".k2-row-states .k2-chip")!;
              return (
                chip.getBoundingClientRect().right <= rows[2]!.getBoundingClientRect().right && chip.scrollWidth <= chip.clientWidth + 1
              );
            })(),
          };
        });
        // without states the rows keep their heights: 44 for one line that leads with a mark, 52 for two (in a section
        // no line between rows); on the phone a row that leads with a mark takes 56 (the mockup's 56 with a mark of 40)
        expect(found.heights).toEqual(width === 1440 ? [44, 52] : [56, 56]);
        expect(found.edge).toBe(0);
        expect(found.under).toBe(true);
        expect(found.whole).toBe(true);
        expect(found.long).toBe(true);
        // on the phone the six states take more lines than on the desktop, none is cut
        if (width === 390) expect(found.lines).toBeGreaterThan(1);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect(layout.problems).toEqual([]);
      },
      width,
    );
});

for (const which of ["canvas", "split-canvas"] as const)
  test(`a drawing that is the whole pane has its final height from the first render, and keeps it (${which})`, async () => {
    for (const width of [1440, 390])
      await withPage(
        which,
        async (page) => {
          const found = await page.evaluate(() => {
            const canvas = document.querySelector(".k2-canvas[data-fill]")!.getBoundingClientRect();
            const scroll = document.querySelector(".k2-canvas[data-fill]")!.parentElement!.getBoundingClientRect();
            return {
              first: window.__k2FirstCanvas,
              now: canvas.height,
              bottom: Math.round(scroll.bottom - canvas.bottom),
              window: Math.round(innerHeight - canvas.bottom),
            };
          });
          expect(found.first).toBe(found.now);
          expect(found.now).toBeGreaterThan(240);
          // it reaches the bottom of its pane, and the pane the bottom of the window (inside the page's 8 px and the
          // workspace's 1 px edge): also in a split on the phone, where the panes stand one under the other
          expect(found.bottom).toBe(0);
          expect(found.window).toBeLessThanOrEqual(9);
        },
        width,
      );
  });

// Assistant (W7): a drawing far taller than the phone (a chat history) grew its pane past the screen, because the pane
// holds at least what its content needs, and so hid the composer under it. A drawing that is the whole pane asks only
// for its own 240 px; what is taller scrolls inside it. Alone in its column, and in a split, where on the phone the
// pane holds at least its min-content (review of #4284).
for (const which of ["chat-canvas", "chat-split-canvas"] as const)
  for (const width of [390, 1440])
    test(`a tall drawing that is the whole pane keeps the pane to the screen and scrolls inside at ${width} px (${which})`, async () => {
      await withPage(
        which,
        async (page) => {
          const found = await page.evaluate(() => {
            const pane = document.querySelector(".k2-canvas[data-fill]")!.closest(".k2-pane")!.getBoundingClientRect();
            const composer = document.querySelector(".chat-composer")!.getBoundingClientRect();
            const history = document.querySelector(".chat-history")!;
            return {
              pane: Math.round(innerHeight - pane.bottom) >= 0,
              composer: composer.top >= 0 && composer.bottom <= innerHeight,
              scrolls: history.scrollHeight > history.clientHeight + 100,
              page: document.scrollingElement!.scrollHeight <= innerHeight,
            };
          });
          expect(found).toEqual({ pane: true, composer: true, scrolls: true, page: true });
        },
        width,
      );
    });

test("on the phone a long list beside a drawing in a split does not squeeze the drawing below its 240 px (review r3)", async () => {
  await withPage(
    "split-list-canvas",
    async (page) => {
      const found = await page.evaluate(() => {
        const element = document.querySelector(".k2-canvas[data-fill]")!;
        const canvas = element.getBoundingClientRect();
        // what its pane shows of it, wherever the page is scrolled: cut by every box up to its pane that clips
        const pane = element.closest(".k2-pane")!;
        let bottom = canvas.bottom;
        for (let box: Element | null = element.parentElement; box && pane.contains(box); box = box.parentElement)
          if (getComputedStyle(box).overflowY !== "visible") bottom = Math.min(bottom, box.getBoundingClientRect().bottom);
        const rows = document.querySelectorAll(".k2-pane[aria-label='Seiten'] .k2-row").length;
        return { height: Math.round(bottom - canvas.top), rows };
      });
      expect(found.rows).toBe(40);
      expect(found.height).toBeGreaterThanOrEqual(240);
    },
    390,
  );
});

test("on the phone a drawing taller than its split keeps its pane at the split's height and scrolls inside it (W3)", async () => {
  await withPage(
    "split-tall-canvas",
    async (page) => {
      const found = await page.evaluate(() => {
        const pane = document.querySelector(".k2-canvas[data-fill]")!.closest(".k2-pane")!;
        const split = pane.closest(".k2-split")!.getBoundingClientRect();
        // the drawing's own scroller (a calendar's days)
        const scroll = pane.querySelector<HTMLElement>(".calendar")!;
        const box = pane.getBoundingClientRect();
        return {
          inside: Math.round(box.bottom) <= Math.round(split.bottom) && box.height <= split.height + 0.5,
          scrolls: scroll.scrollHeight > scroll.clientHeight + 1,
        };
      });
      expect(found).toEqual({ inside: true, scrolls: true });
    },
    390,
  );
});

// the open folder is the last to give way: the places above fold into "…" first, and the page shows with at least
// its 48 px, cut with "…" only when it alone does not fit, never clipped by what is around it (W1b #4206 r5)
for (const which of ["path", "path-chip"] as const)
  for (const width of [1440, 1024, 390])
    test(`a deep path keeps its open folder in sight at ${width} px (${which})`, async () => {
      await withPage(
        which,
        async (page) => {
          // on the phone the path gives way to the phone bar of the shell, which names the page: wholly, never a cut
          // remnant such as "Werk"
          if (width < 1024) {
            expect(
              await page.locator(".k2-path[aria-label='Ort']").evaluateAll((paths) => paths.map((path) => path.getClientRects().length)),
            ).toEqual([0]);
            return;
          }
          const current = await page.evaluate(() => {
            const page = document.querySelector<HTMLElement>(".k2-path[aria-label='Ort'] > b")!;
            const box = page.getBoundingClientRect();
            // every box up to the head that clips: the page lies inside it
            const clipped: string[] = [];
            for (let node = page.parentElement; node && !node.matches("[data-slot='head']"); node = node.parentElement) {
              const style = getComputedStyle(node);
              if (style.overflowX === "visible") continue;
              const room = node.getBoundingClientRect();
              if (box.left < room.left - 0.5 || box.right > room.right + 0.5) clipped.push(node.className);
            }
            const cut = page.scrollWidth > page.clientWidth + 1;
            return {
              shown: page.getClientRects().length > 0 && box.width > 0,
              inside: box.left >= -0.5 && box.right <= innerWidth + 0.5,
              clipped,
              // cut only with "…" and down to no less than 48 px
              cut: cut ? getComputedStyle(page).textOverflow === "ellipsis" && Math.round(box.width) >= 48 : true,
            };
          });
          expect(current).toEqual({ shown: true, inside: true, clipped: [], cut: true });
        },
        width,
      );
    });

test("a deep path with a chip after it gives way before the deeds; the chip is read whole (W1b #4206)", async () => {
  await withPage(
    "path-chip",
    async (page) => {
      const found = await page.evaluate(() => {
        const chip = document.querySelector<HTMLElement>("[data-slot='head'] .k2-inline > .k2-chip")!;
        const start = document.querySelector("[data-slot='head'] > .k2-bar > .k2-bar-start")!.getBoundingClientRect();
        const end = document.querySelector("[data-slot='head'] > .k2-bar > .k2-bar-end")!.getBoundingClientRect();
        const current = document.querySelector<HTMLElement>("[data-slot='head'] .k2-path > b")!;
        return {
          chip: chip.scrollWidth <= chip.clientWidth + 1,
          apart: start.right <= end.left,
          page: current.scrollWidth <= current.clientWidth + 1,
          // The focus rings of the path's links and its "…" are cut by the path's own `overflow: hidden` (main's fold of a
          // path, also without a chip); reported to the coordinator as a finding of main, not checked here.
        };
      });
      // a folder of everyday names ("Entwürfe") keeps its whole name beside its chip
      expect(found).toEqual({ chip: true, apart: true, page: true });
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    },
    1024,
  );
  // on the phone the path gives way to the shell's bar, also beside a chip; the chip stays (Files v3: never "Ent")
  await withPage(
    "path-chip",
    async (page) => {
      await page.locator("[data-slot='head'] .k2-inline > .k2-path").waitFor({ state: "hidden" });
      await page.locator("[data-slot='head'] .k2-inline > .k2-chip").waitFor({ state: "visible" });
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    },
    390,
  );
});

test("on the phone a deep path gives way to the shell's bar, and the head keeps only its search", async () => {
  await withPage(
    "path",
    async (page) => {
      await page.locator(".k2-path[aria-label='Ort']").waitFor({ state: "hidden" });
      await page.getByRole("searchbox", { name: "In diesem Ordner" }).waitFor({ state: "visible" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    },
    390,
  );
});

for (const which of ["list", "grid", "selecting", "settings"] as const)
  for (const width of [1440, 1024, 390])
    test(`${which} keeps the layout rules at ${width} px`, async () => {
      await withPage(
        which,
        async (page) => {
          const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
          expect(layout.problems).toEqual([]);
        },
        width,
      );
    });

test("an empty state with two ways out: the first a button, the second quiet text after it; the focus from „Erneut versuchen“ goes to the first", async () => {
  for (const width of [1440, 1024, 390])
    await withPage(
      "empty-ways",
      async (page) => {
        await page.getByRole("button", { name: "Erneut versuchen" }).focus();
        await page.keyboard.press("Enter");
        await page.locator('[data-k2-part="Empty"]').waitFor();
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Filter zurücksetzen");
        const found = await page.evaluate(() => {
          const state = document.querySelector('[data-k2-part="Empty"]')!;
          const first = state.querySelector<HTMLElement>(".k2-state-ways > .k2-btn:nth-child(1)")!;
          const second = state.querySelector<HTMLElement>(".k2-state-ways > .k2-btn:nth-child(2)")!;
          const text = state.querySelector(".k2-state-text")!.getBoundingClientRect();
          const bounds = state.getBoundingClientRect();
          const centre = (bounds.left + bounds.right) / 2;
          const a = first.getBoundingClientRect();
          const b = second.getBoundingClientRect();
          return {
            variants: [first.dataset.variant, second.dataset.variant],
            link: second.tagName === "A" ? second.getAttribute("href") : null,
            heights: [a.height, b.height],
            // The sentence and the pair of actions have different widths but share the pane centre.
            textOffset: Math.abs((text.left + text.right) / 2 - centre),
            actionsOffset: Math.abs((a.left + b.right) / 2 - centre),
            beside: Math.abs(a.top - b.top) < 1 && b.left > a.right,
            inside: a.left >= bounds.left - 0.5 && b.right <= bounds.right + 0.5,
          };
        });
        expect(found.variants).toEqual([undefined, "text"]);
        expect(found.link).toBe("#notizbuch");
        expect(found.heights[0]).toBe(found.heights[1]);
        expect(found.textOffset).toBeLessThan(1);
        expect(found.actionsOffset).toBeLessThan(1);
        expect(found.beside).toBe(true);
        expect(found.inside).toBe(true);
        // Tab goes on to the quiet way
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Ganzes Notizbuch zeigen");
      },
      width,
    );
});

test("on the phone a row that leads with a mark is 56 px with a mark of 40", async () => {
  await withPage(
    "states",
    async (page) => {
      const rows = await page.locator(".k2-row[data-mark]").evaluateAll((elements) =>
        elements.map((row) => {
          const mark = row.querySelector(":scope > .k2-row-lead > .k2-mk")!.getBoundingClientRect();
          return { height: Math.round(row.getBoundingClientRect().height), mark: `${mark.width}x${mark.height}` };
        }),
      );
      expect(rows.length).toBe(4);
      expect([...new Set(rows.map((row) => row.mark))]).toEqual(["40x40"]);
      // a row of one line is exactly 56; one with more lines or states grows from there
      expect(rows[0]!.height).toBe(56);
      expect(rows.every((row) => row.height >= 56)).toBe(true);
    },
    390,
  );
});

test("on the phone a row without a mark keeps its 60 px", async () => {
  await withPage(
    "selection",
    async (page) => {
      const plain = await page
        .locator(".k2-row:not([data-mark])")
        .first()
        .evaluate((row) => Math.round(row.getBoundingClientRect().height));
      expect(plain).toBe(60);
    },
    390,
  );
});

// beside the phone a picture of a thing is 32 again (the phone's rows give it 40); the file list's rows show their box
// in its place (#4604), so the table's cells carry the thumbnails here
test("beside the phone a file's thumbnail is 32 again", async () => {
  await withPage(
    "list",
    async (page) => {
      const mark = await page
        .locator(".k2-table td > .k2-cell-lead > .k2-mk[data-preview]")
        .first()
        .evaluate((element) => element.getBoundingClientRect().width);
      expect(mark).toBe(32);
    },
    1440,
  );
});

// the deeds bar of the open file in the flow of its column: its end on a line of its own where it has no room, never
// under its deeds, every deed whole, inside its pane and in sight of the room the page has in the window
const flowBar = (page: Page) =>
  page.evaluate(() => {
    const room = document.getElementById("root")!.getBoundingClientRect().right;
    const bar = document.querySelector(".k2-pane[data-detail] .k2-scroll > .k2-bar")!;
    const end = bar.querySelector(".k2-bar-end")!.getBoundingClientRect();
    const deeds = [...bar.querySelectorAll(".k2-bar-start .k2-btn")].map((button) => button.getBoundingClientRect());
    const pane = bar.closest(".k2-pane")!.getBoundingClientRect();
    return {
      apart: deeds.every((deed) => end.left >= deed.right || end.top >= deed.bottom || end.bottom <= deed.top),
      inside: [end, ...deeds].every((box) => box.right <= Math.min(pane.right, room) + 0.5),
      whole: [...bar.querySelectorAll<HTMLElement>(".k2-bar-start .k2-btn")].every(
        (button) => button.scrollWidth <= button.clientWidth + 1,
      ),
    };
  });

for (const width of [1440, 1024, 390])
  test(`a bar in the flow of a column puts its end on a line of its own where it has no room, never under its deeds (Files, ${width})`, async () => {
    await withPage(
      "list",
      async (page) => {
        expect({ width, ...(await flowBar(page)) }).toEqual({ width, apart: true, inside: true, whole: true });
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect(layout.problems).toEqual([]);
      },
      width,
    );
  });

// In 800 px of a desktop window (a column beside the page, the panel, takes the rest of 1024 px) the detail column
// itself reaches past the page's room (#4521): the bar keeps its deeds apart and whole, but its end is out of sight. Turn
// this into a plain test when #4521 is fixed.
test.failing("a bar in the flow of a column stays in sight of 800 px of a desktop window (Files, #4521)", async () => {
  await withPage(
    "list",
    async (page) => {
      await page.evaluate(() => {
        document.getElementById("root")!.style.right = "224px";
      });
      await settled(page);
      expect({ width: 800, ...(await flowBar(page)) }).toEqual({ width: 800, apart: true, inside: true, whole: true });
    },
    1024,
  );
});

test("in a dialog on the phone a notice of many lines keeps its height above the next field, and a chip longer than its line ends with '…' inside the dialog", async () => {
  await withPage(
    "invitation",
    async (page) => {
      const found = await page.evaluate(() => {
        const notice = document.querySelector(".k2-dialog .k2-notice")!.getBoundingClientRect();
        const text = document.querySelector(".k2-dialog .k2-notice-text")!.getBoundingClientRect();
        const label = document.querySelector(".k2-dialog .k2-field-label")!.getBoundingClientRect();
        const body = document.querySelector(".k2-dialog-body")!.getBoundingClientRect();
        const chip = document.querySelector<HTMLElement>(".k2-dialog .k2-chip")!;
        const words = chip.querySelector<HTMLElement>(".k2-chip-text")!;
        return {
          // the notice holds all its words, and the field's label stands below it
          whole: text.bottom <= notice.bottom + 0.5 && label.top >= notice.bottom,
          chipInside: chip.getBoundingClientRect().right <= body.right + 0.5,
          ellipsis: words.scrollWidth > words.clientWidth && getComputedStyle(words).textOverflow === "ellipsis",
          name: chip.textContent?.trim().startsWith("bartholomew"),
        };
      });
      expect(found).toEqual({ whole: true, chipInside: true, ellipsis: true, name: true });
      // the "…" of the chip is on purpose (its words stay its name); nothing else is cut or out of place
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect(layout.problems).toEqual([]);
    },
    390,
  );
});
