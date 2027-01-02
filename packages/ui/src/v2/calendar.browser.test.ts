import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(resolve(tmpdir(), "k2-calendar-"));
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(root, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-calendar.server.tsx", "ssr"));
  server = await import(file);
  [client, browser] = await Promise.all([bundleV2Entry("v2-calendar.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, timezoneId: "America/New_York" });
  page.setDefaultTimeout(2500);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head>${server.script}<style>${css}
       body { margin: 0 } .ti { display: inline-block; width: 1em; height: 1em }
       </style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate(() => Reflect.set(window, "__k2Sent", document.getElementById("root")!.cloneNode(true)));
    await page.addScriptTag({ content: client });
    await waitInPage(
      page,
      "calendar hydration",
      () => document.body.hasAttribute("data-hydrated"),
      () => errors,
    );
    await settled(page);
    expect(await page.evaluate(sentVsLive)).toEqual([]);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("roving day keys follow the inherited week and cross the year, Enter picks a day and Tab reaches its events", async () => {
  await withPage(async (page) => {
    expect(await describeV2Page(page, "#root")).toContain('Calendar "Dezember 2026" month');
    const grid = page.getByRole("grid");
    expect(await grid.getByRole("columnheader").first().getAttribute("aria-label")).toBe("Montag");
    const day = grid.locator('[aria-current="date"]');
    expect(await day.getAttribute("tabindex")).toBe("0");
    await day.focus();
    for (const [key, date] of [
      ["Home", "2026-12-14"],
      ["End", "2026-12-20"],
      ["ArrowDown", "2026-12-27"],
      ["ArrowUp", "2026-12-20"],
      ["PageDown", "2027-01-20"],
      ["PageUp", "2026-12-20"],
      ["ArrowLeft", "2026-12-19"],
    ] as const) {
      await page.keyboard.press(key);
      expect(await grid.locator('[data-day][tabindex="0"]').getAttribute("data-day")).toBe(date);
      expect(await grid.locator(":focus").getAttribute("data-day")).toBe(date);
    }
    await grid.locator('[data-day="2026-12-16"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    expect(await page.locator("output").textContent()).toBe("2026-12-17");
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await grid.locator(":focus").getAttribute("data-event")).toBe("all");
    expect(await grid.locator(":focus .k2-calendar-title").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
    await page.keyboard.press("Enter");
    expect(await grid.locator('[aria-current="true"]').getAttribute("data-event")).toBe("all");
    expect(await grid.locator(":focus").textContent()).toContain("Geöffnet");
  });
});

test("three events fit, a link and free day space act independently, Escape returns from all seven events", async () => {
  await withPage(async (page) => {
    const grid = page.getByRole("grid");
    const cell = grid.getByRole("gridcell").filter({ hasText: "Werkstatt" });
    expect(await cell.locator("[data-event]").count()).toBe(3);
    expect(await cell.textContent()).toContain("Ganztägig");
    const link = cell.getByRole("link");
    expect(await link.textContent()).toContain("08:15");
    await link.hover();
    await settled(page);
    expect(await link.locator(".k2-calendar-title").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
    await link.click();
    expect(await page.evaluate(() => location.hash)).toBe("#order");
    expect(await grid.locator('[aria-current="true"]').count()).toBe(0);
    const more = cell.getByRole("button", { name: /\+4 weitere/ });
    await more.focus();
    await page.keyboard.press("Enter");
    const popup = page.getByRole("dialog");
    await popup.waitFor();
    expect(await popup.locator("[data-event]").count()).toBe(7);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    expect(await more.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await page.locator("output").textContent()).toBe("");
    await cell.click({ position: { x: 45, y: 12 } });
    expect(await page.locator("output").textContent()).toBe("2026-12-17");
    await more.click();
    await popup.getByRole("button", { name: /Termin 13/ }).click();
    expect(await page.locator('.k2-calendar-agenda [aria-current="true"]').getAttribute("data-event")).toBe("13");
    await popup.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Nächster Monat" }).click();
    expect(await grid.getAttribute("aria-label")).toBe("Januar 2027");
    await grid.locator('[data-day="2027-01-15"]').click();
    expect(await page.locator("output").textContent()).toBe("2027-01-15");
    await page.getByRole("button", { name: "Heute" }).click();
    expect(await grid.getAttribute("aria-label")).toBe("Dezember 2026");
  });
});

const checkSeparators = async (page: Page, selector: string) => {
  const edges = await page.locator(selector).evaluateAll((rows) =>
    rows.map((row) => {
      const style = getComputedStyle(row);
      return { top: parseFloat(style.borderTopWidth), bottom: parseFloat(style.borderBottomWidth) };
    }),
  );
  expect(edges.length).toBeGreaterThan(1);
  expect(edges.at(-1)?.bottom).toBe(0);
  for (const [i, edge] of edges.entries()) {
    if (i > 0) expect(edge.top + edges[i - 1]!.bottom).toBe(1);
  }
};

test("equal weeks at 800 px, agenda in a narrower container on the same wide page in both themes", async () => {
  await withPage(async (page) => {
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.body.dataset.theme = value;
      }, theme);
      const root = page.locator("#root");
      await root.evaluate((el) => {
        el.style.width = "800px";
      });
      await checkSeparators(page, ".k2-calendar-grid > [role=row]");
      const heights = await page.locator(".k2-calendar-week").evaluateAll((weeks) => weeks.map((week) => week.clientHeight));
      expect(Math.min(...heights)).toBeGreaterThan(140);
      expect(new Set(heights).size).toBe(1);
      expect(await root.evaluate((el) => el.scrollWidth)).toBe(800);
      const title = page.getByRole("grid").getByRole("link").locator(".k2-calendar-title");
      expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis")).toBe(true);
      await root.evaluate((el) => {
        el.style.width = "799px";
      });
      expect(await page.getByRole("grid").count()).toBe(0);
      await checkSeparators(page, ".k2-calendar-agenda > section");
      expect(await page.locator(".k2-calendar-agenda [data-event]:visible").count()).toBe(10);
      expect(await page.locator(".k2-calendar-empty:visible").textContent()).toBe("Nichts geplant");
    }
  });
});

test("on the phone today remains available without events and an empty month has its own message", async () => {
  await withPage(async (page) => {
    expect(await describeV2Page(page, "#root")).toContain('Calendar "Dezember 2026" agenda');
    const agenda = page.locator(".k2-calendar-agenda");
    await agenda.locator('[aria-current="date"]').click();
    expect(await page.locator("output").textContent()).toBe("2026-12-15");
    expect(await page.locator("body").evaluate((el) => el.scrollWidth)).toBe(390);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    await page.getByRole("button", { name: "Vorheriger Monat" }).click();
    expect(await agenda.innerText()).toBe("Nichts geplant");
    await page.getByRole("button", { name: "Neuer Termin" }).click();
    expect(await page.locator("output").textContent()).toBe("list");
  }, 390);
});

test("an entry of a day without a time has none anywhere, stands after all-day entries and keeps its symbol on line one", async () => {
  await withPage(async (page) => {
    const day = page.getByRole("gridcell").filter({ hasText: "Lieferung" });
    expect(await day.locator("[data-event]").evaluateAll((entries) => entries.map((el) => el.getAttribute("data-event")))).toEqual([
      "fair",
      "delivery",
      "early",
    ]);
    // the text is what a screen reader hears, the title is the hint; the phone list draws the same entry
    for (const entry of await page.locator('[data-event="delivery"]').all()) {
      expect(await entry.textContent()).toBe("LieferungLindenhof");
      expect(await entry.getAttribute("title")).toBe("Lieferung");
    }
    expect(await page.locator('[data-event="delivery"]').count()).toBe(2);
    expect(await day.locator('[data-event="fair"]').textContent()).toBe("GanztägigMesse");
    const [icon, title] = await day.locator('[data-event="delivery"]').evaluate((el) => {
      const box = (part: string) => el.querySelector(part)!.getBoundingClientRect();
      return [box(".k2-icon"), box(".k2-calendar-title")].map(({ top, height }) => ({ top, height }));
    });
    expect(title!.height).toBeGreaterThan(30);
    expect(icon!.top + icon!.height / 2).toBeCloseTo(title!.top + 8, 0);
  });
});

/** Where the month line and the weekdays stand below the top of what scrolls, and what is drawn on the weekdays. */
const stuck = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => {
    const scroller = document.getElementById("root")!;
    const top = scroller.style.overflow ? scroller.getBoundingClientRect().top : 0;
    const tools = document.querySelector(".k2-calendar-tools")!.getBoundingClientRect();
    const head = document.querySelector(".k2-calendar-head")!;
    const names = head.getBoundingClientRect();
    return {
      tools: Math.round(tools.top - top),
      names: Math.round(names.top - tools.bottom),
      onTop: [0.07, 0.5, 0.93].every((share) =>
        head.contains(document.elementFromPoint(names.left + names.width * share, names.top + names.height / 2)),
      ),
    };
  });
};

test("the weekdays stay below the month line while the page or a box around the calendar scrolls", async () => {
  await withPage(async (page) => {
    // low enough for the page itself to scroll
    await page.setViewportSize({ width: 1440, height: 400 });
    const held = { tools: 0, names: 0, onTop: true };
    expect(await stuck(page)).toEqual(held);
    for (const top of [40, 190, 300]) {
      await page.evaluate((y) => window.scrollTo(0, y), top);
      expect(await page.evaluate(() => window.scrollY)).toBe(top);
      expect(await stuck(page)).toEqual(held);
    }
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.getElementById("root")!.style.cssText = "height: 420px; overflow: auto";
    });
    for (const top of [0, 190, 400]) {
      await page.locator("#root").evaluate((el, y) => {
        el.scrollTop = y;
      }, top);
      expect(await stuck(page)).toEqual(held);
    }
    // the arrows bring a day's number out from under the sticky head
    await page.locator('[data-day="2026-12-22"]').focus();
    for (let step = 0; step < 3; step++) await page.keyboard.press("ArrowUp");
    await settled(page);
    const number = await page.locator('[data-day="2026-12-01"] > span').boundingBox();
    const names = await page.locator(".k2-calendar-head").boundingBox();
    expect(number!.y).toBeGreaterThanOrEqual(names!.y + names!.height);
  });
});

/** The month line: how many rows it takes, and whether the action shows its words and its symbol. */
const toolRow = async (page: Page) => {
  await settled(page);
  return page.locator(".k2-calendar-tools").evaluate((tools) => {
    const parts = [...tools.querySelectorAll(":scope > .k2-btn, .k2-calendar-month, .k2-calendar-actions > .k2-btn")];
    const middles = parts.map((part) => part.getBoundingClientRect()).map(({ top, height }) => Math.round(top + height / 2));
    const button = parts.at(-1)!.getBoundingClientRect();
    const label = parts.at(-1)!.querySelector(".k2-btn-label")!.getBoundingClientRect();
    const icon = parts.at(-1)!.querySelector(".k2-icon")!.getBoundingClientRect();
    const shown = icon.top < button.bottom - 1;
    return {
      parts: parts.length,
      rows: new Set(middles).size,
      words: label.left >= button.left && label.right <= button.right && label.bottom <= button.bottom,
      symbol: !shown ? "gone" : icon.right <= label.left && icon.left >= button.left ? "before the words" : "cut",
      overflow: document.body.scrollWidth - window.innerWidth,
    };
  });
};

test("month, arrows, today and an action of twelve letters share one row on narrow phones, and the symbol goes first", async () => {
  await withPage(
    async (page) => {
      for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Vorheriger Monat" }).click();
      expect(await page.locator(".k2-calendar-month").textContent()).toBe("September 2026");
      const oneRow = { parts: 5, rows: 1, words: true, overflow: 0 };
      for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        const { symbol, ...row } = await toolRow(page);
        expect(row).toEqual(oneRow);
        expect(symbol).not.toBe("cut");
      }
      // how wide the words are depends on the font, so find the width at which the symbol no longer fits
      let width = 480;
      await page.setViewportSize({ width, height: 900 });
      expect((await toolRow(page)).symbol).toBe("before the words");
      while ((await toolRow(page)).symbol !== "gone" && width > 260) {
        width -= 8;
        await page.setViewportSize({ width, height: 900 });
      }
      expect(await toolRow(page)).toEqual({ ...oneRow, symbol: "gone" });
    },
    480,
    true,
  );
  // many window sizes in a row: WebKit on a busy machine needs more than the default five seconds
}, 30_000);

test("a line of an entry stands in the middle of its finger-high box in the list", async () => {
  await withPage(
    async (page) => {
      await settled(page);
      const gaps = await page.locator(".k2-calendar-agenda [data-event]").evaluateAll((entries) =>
        entries
          .filter((entry) => entry.getAttribute("data-event") !== "delivery")
          .map((entry) => {
            const box = entry.getBoundingClientRect();
            const title = entry.querySelector(".k2-calendar-title")!.getBoundingClientRect();
            // the title reaches 2 px below its line for the underline
            return Math.abs(title.top - box.top - (box.bottom - title.bottom + 2));
          }),
      );
      expect(gaps.length).toBeGreaterThan(5);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(1.5);
    },
    390,
    true,
  );
});

test("controls that are no buttons keep their width and take the next line when they do not fit", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("k2-tool", { detail: "choices" })));
    const controls = page.locator(".k2-calendar-actions > *:not([popover])");
    await controls.nth(1).waitFor();
    const measure = async (width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      return page.locator(".k2-calendar-tools").evaluate((tools) => {
        const month = tools.querySelector(".k2-calendar-month")!.getBoundingClientRect();
        const end = tools.getBoundingClientRect().right - parseFloat(getComputedStyle(tools).paddingRight);
        // a Select keeps its native field beside it, one pixel wide and out of the flow
        const boxes = [...tools.querySelectorAll(".k2-calendar-actions > *:not([popover])")]
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.width > 1);
        return {
          widths: boxes.map((box) => Math.round(box.width)),
          below: boxes.map((box) => box.top > month.bottom),
          atEnd: Math.round(end - boxes.at(-1)!.right),
          cut: [...tools.querySelectorAll(".k2-seg-label")].filter((label) => label.scrollWidth > label.clientWidth).length,
        };
      });
    };
    const wide = await measure(1440);
    expect(wide.widths[0]).toBeLessThan(300);
    expect(wide).toMatchObject({ below: [false, false], atEnd: 0, cut: 0 });
    // below 1024 px the text is larger, so the widths to keep are those of a roomy line there
    const roomy = await measure(700);
    for (const width of [390, 360]) {
      const narrow = await measure(width);
      expect(narrow).toMatchObject({ widths: roomy.widths, atEnd: 0, cut: 0 });
      // the control that no longer fits beside "Today" stands on the next line, as wide as before
      expect(narrow.below.at(-1)).toBe(true);
    }
  });
});

test("in a touch Workspace an action keeps its word whole and a finger's width", async () => {
  await withPage(
    async (page) => {
      // what `Workspace touch` puts around a page, and a second action beside the first
      await page.evaluate(() => {
        const root = document.getElementById("root")!;
        root.className = "k2-ws";
        root.dataset.k2Touch = "";
        const action = root.querySelector(".k2-calendar-actions > .k2-btn")!;
        action.insertAdjacentHTML("beforebegin", action.outerHTML);
        const short = action.previousElementSibling!;
        short.querySelector(".k2-icon")!.remove();
        short.querySelector(".k2-btn-label")!.textContent = "Ab";
      });
      for (const width of [430, 412, 390, 360]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const buttons = await page.locator(".k2-calendar-actions > .k2-btn").evaluateAll((all) =>
          all.map((button) => {
            const box = button.getBoundingClientRect();
            const word = button.querySelector(".k2-btn-label")!.getBoundingClientRect();
            return { wide: box.width >= 48, whole: word.left >= box.left && word.right <= box.right };
          }),
        );
        expect({ width, buttons }).toEqual({ width, buttons: Array(2).fill({ wide: true, whole: true }) });
      }
    },
    390,
    true,
  );
});

/** Each button the fixture can put into the toolbar, as the page shows it: its look, its symbols and words in order. */
const toolbarButtons = {
  action: "truck | Neuer Termin",
  forward: "truck | Neuer Termin | chevron-right",
  text: "text: truck | Neuer Termin | chevron-right",
  reserve: "truck | Neuer Termin (or Gespeichert)",
  menu: "eye | Ansicht | chevron-down",
  switches: "eye | Liste | selector",
  popover: "filter | Filter | chevron-down",
  own: "calendar | Zeitraum wählen",
};

// every edge: a word that wrapped below its button's one line is inside it left and right
for (const touch of [false, true])
  test(`no button of the toolbar ever cuts its word, ${touch ? "in a touch Workspace" : "with a pointer"}`, async () => {
    await withPage(
      async (page) => {
        if (touch)
          await page.evaluate(() => {
            const root = document.getElementById("root")!;
            root.className = "k2-ws";
            root.dataset.k2Touch = "";
          });
        const cut: string[] = [];
        // what is no plain button keeps the width it has in a roomy row
        const widths = new Map<string, number>();
        for (const [tool, drawn] of Object.entries(toolbarButtons)) {
          await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("k2-tool", { detail })), tool);
          await settled(page);
          // the button asked for, not the one before it
          const shown = await page.locator(".k2-calendar-actions > .k2-btn").evaluate((button) => {
            const parts = [...button.childNodes].flatMap((part) => {
              const { name, words } = part instanceof HTMLElement ? part.dataset : {};
              return name ?? (part.textContent?.trim() ? `${part.textContent.trim()}${words ? ` (or ${words})` : ""}` : []);
            });
            const look = button.getAttribute("data-variant");
            return `${look ? `${look}: ` : ""}${parts.join(" | ")}`;
          });
          expect(shown).toBe(drawn);
          for (const width of [700, 300, 312, 320, 328, 336, 344, 360, 368, 375, 390, 402, 412, 430]) {
            await page.setViewportSize({ width, height: 900 });
            await settled(page);
            const wrong = await page.locator(".k2-calendar-actions > .k2-btn").evaluate((button) => {
              const box = button.getBoundingClientRect();
              // the words, as the browser drew them: a label, or the text of a caller's own content
              const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
              const words: DOMRect[] = [];
              for (let node = text.nextNode(); node; node = text.nextNode()) {
                if (!node.textContent?.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                words.push(range.getBoundingClientRect());
              }
              const inside = (part: DOMRect) =>
                part.left >= box.left - 0.5 &&
                part.right <= box.right + 0.5 &&
                part.top >= box.top - 0.5 &&
                part.bottom <= box.bottom + 0.5;
              const chevron = button.querySelector('[data-name^="chevron"], [data-name="selector"]')?.getBoundingClientRect();
              return [
                words.length === 0 && "no words",
                !words.every(inside) && "word cut",
                chevron && !inside(chevron) && "chevron cut",
                chevron && words.some((word) => word.right > chevron.left + 0.5) && "chevron over the word",
                box.right > button.closest(".k2-calendar-tools")!.getBoundingClientRect().right && "outside the row",
              ].filter(Boolean);
            });
            const wide = await page.locator(".k2-calendar-actions > .k2-btn").evaluate((button) => button.getBoundingClientRect().width);
            if (width === 700) widths.set(tool, wide);
            else if (tool !== "action" && Math.abs(wide - widths.get(tool)!) > 0.5) wrong.push(`width ${widths.get(tool)} → ${wide}`);
            if (wrong.length) cut.push(`${tool} ${width}: ${wrong.join(", ")}`);
          }
        }
        expect(cut).toEqual([]);
      },
      390,
      touch,
    );
  }, 60_000);
