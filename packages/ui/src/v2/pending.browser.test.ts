import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo, serverMarkup } from "../../test/v2-behavior/harness";
import type { PendingState } from "../../test/v2-pending.demo";

const css =
  (await Bun.file(new URL("v2.css", import.meta.url)).text()) +
  "html,body{margin:0}#root{display:flex;height:100dvh}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-pending"), serverMarkup("../v2-pending")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Opens the demo, runs the steps and expects that the page met no error. */
const demo = async (
  width: number,
  steps: (page: Page) => Promise<void>,
  options: { theme?: "dark"; lang?: "en"; before?: string } = {},
) => {
  const page = await openDemo(browser, bundle, css, {
    markup,
    width,
    head: ['document.documentElement.classList.add("k2-ui")'],
    ...options,
  });
  const errors = pageErrors(page);
  try {
    await steps(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const change = async (page: Page, next: Partial<PendingState>) => {
  await page.evaluate((state) => window.__pending(state), next);
  await settled(page);
};
/** The section as wide as given, whatever the window is. */
const widen = async (page: Page, width: number) => {
  await page.locator(".k2-pending").evaluate((section, to) => {
    (section as HTMLElement).style.width = `${to}px`;
  }, width);
  await settled(page);
};
/** The first words of the tiles a person sees, in their order. */
const seen = (page: Page) =>
  page
    .locator(".k2-pending-tile")
    .evaluateAll((tiles) =>
      tiles.filter((tile) => tile.checkVisibility()).map((tile) => tile.querySelector(".k2-pending-label")?.textContent?.trim()),
    );
/** The label of the tile that has the focus, and whether it shows its ring. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    const words = active?.closest(".k2-pending-target")?.querySelector(".k2-pending-label")?.textContent?.trim();
    return [words?.replace(/^\d+ /, ""), active?.matches(":focus-visible")];
  });
const target = (page: Page, label: string) =>
  page.locator(".k2-pending-tile:not([data-more]) > .k2-pending-target").filter({ hasText: label });

test(
  "the width of the section alone decides the columns, and every tile is one column wide",
  () =>
    demo(2600, async (page) => {
      const expected = (width: number, items: number) => (width >= 2340 ? 4 : width >= 1560 ? (items === 4 ? 2 : 3) : width >= 880 ? 2 : 1);
      const widths = [390, 519, 520, 879, 880, 1559, 1560, 2339, 2340];
      for (const words of ["own", "long"] as const)
        for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
          await change(page, { count, words });
          const found = await page.locator(".k2-pending").evaluate((section, widths) => {
            const grid = section.querySelector(".k2-pending-grid")!;
            return widths.map((width) => {
              (section as HTMLElement).style.width = `${width}px`;
              const style = getComputedStyle(grid);
              const columns = style.gridTemplateColumns.split(" ").map(Number.parseFloat);
              const tiles = [...grid.children].filter((tile) => tile.checkVisibility()).map((tile) => tile.getBoundingClientRect().width);
              return {
                columns: columns.length,
                gap: style.columnGap,
                narrower: tiles.filter((tile) => Math.abs(tile - columns[0]!) > 1).length,
                overflow: section.scrollWidth - section.clientWidth,
              };
            });
          }, widths);
          expect(found, `${count} ${words}`).toEqual(
            widths.map((width) => ({ columns: expected(width, count), gap: width < 520 ? "6px" : "8px", narrower: 0, overflow: 0 })),
          );
        }
    }),
  30_000,
);

test("the server draws the tiles where the browser keeps them", async () => {
  // reads the server's markup right before the bundle mounts over it
  const before = `window.__server = [...document.querySelectorAll(".k2-pending-tile")].map((tile) => JSON.stringify(tile.getBoundingClientRect()))`;
  for (const width of [390, 1440])
    await demo(
      width,
      async (page) => {
        const [server, client] = await page.evaluate(() => [
          Reflect.get(window, "__server"),
          [...document.querySelectorAll(".k2-pending-tile")].map((tile) => JSON.stringify(tile.getBoundingClientRect())),
        ]);
        expect(client.length).toBe(6);
        expect(server).toEqual(client);
      },
      { before },
    );
}, 15_000);

test("a tile has its measures, and only an amount has digits of equal width", () =>
  demo(1440, async (page) => {
    await change(page, { count: 9 });
    const tiles = await page.locator(".k2-pending-tile:not([data-more])").evaluateAll((tiles) =>
      tiles.map((tile) => {
        const at = (selector: string) => tile.querySelector(selector)?.getBoundingClientRect();
        const box = tile.getBoundingClientRect();
        const [target, end, amount, due, detail, text] = [
          ".k2-pending-target",
          ".k2-pending-end",
          ".k2-pending-amount",
          ".k2-pending-due",
          ".k2-pending-detail",
          ".k2-pending-text",
        ].map(at);
        const digits = [...tile.querySelectorAll("span,b")]
          .filter((part) => getComputedStyle(part).fontVariantNumeric !== "normal")
          .map((part) => part.className);
        return {
          height: box.height,
          fill: getComputedStyle(tile).backgroundColor,
          // the rest of the tile beside its target: nothing, or the control at the end with its 8 px
          beside: Math.round(box.right - target!.right - (end ? end.width + 8 : 0)),
          amount: amount ? Math.round(text!.right - amount.right) : undefined,
          due: due ? (detail ? Math.round(text!.right - due.right) : Math.round(due.left - text!.left)) : undefined,
          digits: digits.filter((name) => name !== "k2-pending-amount"),
        };
      }),
    );
    expect(tiles.length).toBe(9);
    for (const tile of tiles)
      expect(tile).toEqual({
        height: 56,
        fill: "rgb(248, 249, 250)",
        beside: 0,
        amount: tile.amount === undefined ? undefined : 0,
        due: tile.due === undefined ? undefined : 0,
        digits: [],
      });
    expect(tiles.filter((tile) => tile.amount !== undefined).length).toBe(3);
    // the image of a mark stands where the symbol would
    const image = await page.locator(".k2-pending-symbol img").boundingBox();
    expect([image?.width, image?.height]).toEqual([20, 20]);
  }));

test("a cut tile says its full text in the tip, a whole one nothing", () =>
  demo(1440, async (page) => {
    const tip = () => target(page, "Angebote freigeben").getAttribute("data-k2-tip");
    expect(await tip()).toBeNull();
    await widen(page, 230);
    expect(await tip()).toBe("3 Angebote freigeben, Büro Nord, 2.040,00 €, Heute");
    await widen(page, 1200);
    expect(await tip()).toBeNull();
    await change(page, { set: "Angebote freigeben" });
    expect(await tip()).toBe("Filter aufheben");
    await change(page, { set: undefined, words: "long" });
    const [cut, whole] = await page
      .locator(".k2-pending-tile")
      .first()
      .evaluate((tile) => {
        const cuts = (selector: string) => {
          const part = tile.querySelector(selector)!;
          return part.scrollWidth > part.clientWidth;
        };
        return [[".k2-pending-label", ".k2-pending-detail"].map(cuts), [".k2-pending-amount", ".k2-pending-due"].map(cuts)];
      });
    expect(cut).toEqual([true, true]);
    expect(whole).toEqual([false, false]);
  }));

for (const label of ["Angebote freigeben", "Erinnerungen senden"])
  for (const width of [1440, 390])
    test(`at ${width} "${label}" keeps the focus when a press sets or clears its filter, with the mouse and the keyboard`, () =>
      demo(width, async (page) => {
        // every press makes new items, other counts and the opposite order; the tile then stands behind the third place
        await change(page, { count: 9, turns: true });
        const pressed = target(page, label);
        await pressed.click();
        await settled(page);
        expect(await focused(page)).toEqual([label, false]);
        expect(await pressed.locator("xpath=..").getAttribute("data-set")).toBe("");
        await pressed.click();
        await settled(page);
        expect(await focused(page)).toEqual([label, false]);
        for (const set of [true, false, true, false]) {
          await page.keyboard.press("Enter");
          await settled(page);
          expect(await focused(page)).toEqual([label, true]);
          expect(await pressed.locator("xpath=../self::*[@data-set]").count()).toBe(set ? 1 : 0);
          await pressed.waitFor({ state: "visible" });
        }
        // a live update that no press started
        await change(page, { reversed: true, turn: 20 });
        await change(page, { reversed: false, turn: 21 });
        expect(await focused(page)).toEqual([label, true]);
      }));

test("a tile that leaves hands its focus to the one after it", () =>
  demo(1440, async (page) => {
    await change(page, { count: 6 });
    await target(page, "Termine abstimmen").focus();
    await change(page, { count: 5 });
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("Belege prüfen"));
  }));

test("a set filter is told on the link and on the button, and both say that they clear it", async () => {
  const words = async (lang: "en" | "de") => {
    const found: string[] = [];
    await demo(
      1440,
      async (page) => {
        await change(page, { set: "Angebote freigeben" });
        const link = target(page, "Angebote freigeben");
        const button = target(page, "Erinnerungen senden");
        expect([await link.getAttribute("aria-current"), await button.getAttribute("aria-pressed")]).toEqual(["true", "false"]);
        found.push(await page.getByRole("region", { name: "Anstehend" }).ariaSnapshot());
        await change(page, { set: "Erinnerungen senden" });
        expect([await link.getAttribute("aria-current"), await button.getAttribute("aria-pressed")]).toEqual([null, "true"]);
        found.push(await page.getByRole("region", { name: "Anstehend" }).ariaSnapshot());
      },
      lang === "en" ? { lang } : {},
    );
    return found;
  };
  const [linkSet, buttonSet] = await words("de");
  expect(linkSet).toMatch(/link "3 Angebote freigeben 2\.040,00 € Büro Nord Heute Filter aufheben"/);
  expect(linkSet).toMatch(/button "12 Erinnerungen senden 8\.315,50 € An sieben Kunden 2 Tage zu spät"/);
  expect(buttonSet).toMatch(/button "12 Erinnerungen senden .* Filter aufheben" \[pressed\]/);
  expect(buttonSet).not.toMatch(/link "3 Angebote.*Filter aufheben/);
  expect((await words("en"))[0]).toContain("Clear filter");
}, 15_000);

test("a click that opens a new tab is the browser's", () =>
  demo(1440, async (page) => {
    // what the browser would do with the click, without doing it
    await page.evaluate(() => {
      for (const kind of ["click", "auxclick"])
        document.addEventListener(kind, (event) => {
          window.__pendingLog.push(`${kind}:${event.defaultPrevented ? "taken" : "free"}`);
          event.preventDefault();
        });
    });
    const link = target(page, "Lieferungen bestätigen");
    await link.click({ modifiers: ["ControlOrMeta"] });
    await link.click({ modifiers: ["Shift"] });
    await link.click({ button: "middle" });
    expect(await page.evaluate(() => window.__pendingLog)).toEqual(["click:free", "click:free", "auxclick:free"]);
    await link.click();
    await page.waitForFunction(() => window.__pendingLog.length === 5);
    expect(await page.evaluate(() => window.__pendingLog.slice(3).sort())).toEqual(["click:taken", "navigate:Lieferungen bestätigen"]);
  }));

test("a narrow section shows three tiles and one for the rest, and nobody reaches a hidden one", () =>
  demo(390, async (page) => {
    const first = ["3 Angebote freigeben", "12 Erinnerungen senden", "2 Lieferungen bestätigen"];
    await change(page, { count: 4 });
    expect((await seen(page)).length).toBe(4);
    await change(page, { count: 8 });
    expect(await seen(page)).toEqual([...first, "5 weitere anzeigen"]);
    const more = page.locator("[data-more] button");
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    expect(await more.locator(".k2-pending-detail").textContent()).toBe(
      "Klebeband nachbestellen, Belege prüfen, Termine abstimmen, Rücksendungen annehmen, Etiketten drucken",
    );
    expect(await page.getByRole("region", { name: "Anstehend" }).ariaSnapshot()).not.toMatch(/(link|button) "(5 Belege|Klebeband)/);
    // Tab goes from the third tile to "Show more" and then out of the section
    await target(page, "Lieferungen bestätigen").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("aria-expanded"))).toBe(true);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-pending"))).toBeNull();
    await more.click();
    await settled(page);
    expect((await seen(page)).length).toBe(9);
    expect(await seen(page)).toContain("Weniger anzeigen");
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    await more.click();
    await settled(page);
    expect((await seen(page)).length).toBe(4);
    // a set filter behind the third place
    await change(page, { set: "Termine abstimmen" });
    expect(await seen(page)).toEqual([...first, "4 Termine abstimmen", "4 weitere anzeigen"]);
    await change(page, { count: 5, set: "Belege prüfen" });
    expect(await seen(page)).toEqual([...first, "5 Belege prüfen", "1 weitere anzeigen"]);
  }));

test("turning the phone leaves the list and the focus in order, open and closed", () =>
  demo(1440, async (page) => {
    const active = () => page.evaluate(() => document.activeElement?.textContent ?? "");
    await change(page, { count: 8 });
    await widen(page, 390);
    await page.locator("[data-more] button").focus();
    // "Show more" goes: the first of the tiles it stood for takes over
    await widen(page, 700);
    expect((await seen(page)).length).toBe(8);
    expect(await active()).toContain("Etiketten drucken");
    // the tile with the focus stays, though it stands behind the third place
    await widen(page, 390);
    expect(await seen(page)).toEqual([
      "3 Angebote freigeben",
      "12 Erinnerungen senden",
      "2 Lieferungen bestätigen",
      "Etiketten drucken",
      "4 weitere anzeigen",
    ]);
    expect(await active()).toContain("Etiketten drucken");
    await target(page, "Angebote freigeben").focus();
    await widen(page, 700);
    await widen(page, 390);
    expect((await seen(page)).length).toBe(4);
    await page.locator("[data-more] button").click();
    await widen(page, 1000);
    expect((await seen(page)).length).toBe(8);
    await widen(page, 390);
    expect((await seen(page)).at(-1)).toBe("Weniger anzeigen");
  }));

test(
  "placeholders hold the room of the first row and say once that they load",
  () =>
    demo(2600, async (page) => {
      for (const [width, columns] of [
        [390, 1],
        [700, 1],
        [900, 2],
        [1600, 3],
        [2400, 4],
      ] as const) {
        await change(page, { count: 0, loading: true });
        await widen(page, width);
        const below = () =>
          page.evaluate(() =>
            [document.querySelector(".k2-pending"), document.querySelector("thead")].map((part) => part!.getBoundingClientRect().bottom),
          );
        const held = await below();
        expect(await page.locator("[data-place]:visible").count(), String(width)).toBe(Math.min(3, columns));
        expect(await page.locator(".k2-pending").getByRole("status").count()).toBe(1);
        expect(await page.locator(".k2-pending").getAttribute("aria-busy")).toBe("true");
        for (const words of ["own", "single"] as const) {
          await change(page, { count: columns, loading: false, words });
          expect(await below(), `${width} ${words}`).toEqual(held);
        }
        expect(await page.locator(".k2-pending").getAttribute("aria-busy")).toBeNull();
        // a refresh keeps the tiles
        await change(page, { loading: true });
        expect(await page.locator("[data-place]").count()).toBe(0);
      }
      await change(page, { count: 0, loading: false });
      expect(await page.locator(".k2-pending").count()).toBe(0);
    }),
  20_000,
);

/** The contrast of two colours as the browser paints them. */
const contrasts = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const light = (color: string) => {
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const root = getComputedStyle(document.querySelector(".k2-pending")!);
    const surfaces = { plain: ["--k2-n50", "--k2-n100"], set: ["--k2-n200", "--k2-n300"] };
    return [...document.querySelectorAll<HTMLElement>(".k2-pending-tile:not([data-more])")].flatMap((tile) =>
      surfaces[tile.dataset.set === undefined ? "plain" : "set"].flatMap((surface) =>
        [".k2-pending-label", ".k2-pending-detail", ".k2-pending-due", ".k2-pending-symbol", ".k2-pending-clear"].flatMap((part) => {
          const found = tile.querySelector<HTMLElement>(part);
          if (!found) return [];
          const [a, b] = [light(getComputedStyle(found).color), light(root.getPropertyValue(surface))];
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          const tone = found.dataset.tone;
          return [{ surface, part: part.slice(12) + (tone ? ` ${tone}` : ""), ratio: Math.round(ratio * 100) / 100 }];
        }),
      ),
    );
  });

for (const theme of ["light", "dark"] as const)
  test(`${theme}: text reaches 4.5:1 and symbols 3:1 on every surface, also with a set filter and under the pointer`, () =>
    demo(
      1440,
      async (page) => {
        if (theme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
        const found = [];
        for (const set of [undefined, "Angebote freigeben", "Erinnerungen senden", "Lieferungen bestätigen"]) {
          await change(page, { count: 3, set });
          found.push(...(await contrasts(page)));
        }
        const parts = [...new Set(found.map((each) => `${each.part} on ${each.surface}: ${each.ratio}`))].sort();
        if (process.env.PENDING_CONTRAST) console.info(`${theme}\n${parts.join("\n")}`);
        expect(new Set(found.map((each) => each.surface)).size).toBe(4);
        expect(found.filter((each) => each.ratio < (/^(symbol|clear)/.test(each.part) ? 3 : 4.5))).toEqual([]);
        // the surfaces the table above assumes are the ones a person meets
        const fill = (label: string) =>
          target(page, label)
            .locator("xpath=..")
            .evaluate((tile) => getComputedStyle(tile).backgroundColor);
        const token = (name: string) =>
          page.evaluate((name) => {
            const probe = document.querySelector(".k2-pending")!.appendChild(document.createElement("i"));
            probe.style.color = `var(${name})`;
            const color = getComputedStyle(probe).color;
            probe.remove();
            return color;
          }, name);
        for (const [label, rest, hover] of [
          ["Angebote freigeben", "--k2-n50", "--k2-n100"],
          ["Lieferungen bestätigen", "--k2-n200", "--k2-n300"],
        ] as const) {
          expect(await fill(label)).toBe(await token(rest));
          await hoverInPlace(target(page, label));
          await settled(page);
          expect(await fill(label)).toBe(await token(hover));
        }
      },
      theme === "dark" ? { theme } : {},
    ));

for (const width of [1440, 390])
  test(
    `at ${width} pending work scrolls away above the pinned columns and groups`,
    () =>
      demo(width, async (page) => {
        const pane = page.locator(".k2-scroll");
        await pane.evaluate((el) => {
          el.scrollTop = 1800;
        });
        await settled(page);
        const geometry = await pane.evaluate((scroll) => {
          const box = (s: string) => scroll.querySelector(s)!.getBoundingClientRect();
          const top = scroll.getBoundingClientRect().top;
          const header = box("thead th");
          return {
            work: box(".k2-pending").bottom - top,
            header: header.top - top,
            gap: box("tr[data-group] > td").top - header.bottom,
            rows: scroll.querySelectorAll("tbody tr[data-virtual-index]").length,
            tableScroll: scroll.querySelector(".k2-table-scroll")?.scrollTop,
          };
        });
        expect(geometry.work).toBeLessThan(0);
        expect(Math.abs(geometry.header)).toBeLessThanOrEqual(1);
        expect(Math.abs(geometry.gap)).toBeLessThanOrEqual(1);
        expect(geometry.rows).toBeGreaterThan(5);
        expect(geometry.rows).toBeLessThan(200);
        expect(geometry.tableScroll).toBe(0);

        // Completing the last task changes the scroll owner. The next scroll in either direction
        // must still draw the rows beneath the pointer, even when the work appears again.
        for (const count of [0, 3]) {
          await change(page, { count });
          const owner = count ? pane : page.locator(".k2-table-scroll");
          await owner.evaluate((scroll) => {
            scroll.scrollTop = 5700;
          });
          await settled(page);
          expect(
            await owner.evaluate((scroll) => {
              const box = scroll.getBoundingClientRect();
              return Boolean(document.elementFromPoint(box.left + 120, box.top + 240)?.closest("tbody tr[data-virtual-index]"));
            }),
          ).toBe(true);
        }
      }),
    25_000,
  );
