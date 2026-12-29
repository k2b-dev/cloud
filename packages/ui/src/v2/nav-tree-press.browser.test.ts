import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-nav-tree-press.demo";

// A tree of a `Nav` group that scrolls (test/v2-nav-tree-press.demo.tsx): a press never scrolls it, so the row under
// the pointer is the one that opens; keys, a script and a screen reader bring the row of a place into view. Runs in
// Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// many presses one after the other; a busy runner needs more than the default five seconds
setDefaultTimeout(60_000);

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([
    demoBundle("../v2-nav-tree-press"),
    serverMarkup("../v2-nav-tree-press"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const phones = [
  { width: 1440, touch: false },
  { width: 390, touch: true },
];

const withPage = async (width: number, touch: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    // "Projekte" is open: a branch higher than the scrolling area
    await place(page, "Projekte").locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    await place(page, "Plan 24").waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await frames(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const place = (page: Page, name: string) => page.locator(".k2-nt").getByRole("treeitem", { name, exact: true });
const tree = (page: Page) => page.locator(".k2-nt");
const scrollTop = (page: Page) => tree(page).evaluate((element) => element.scrollTop);
/** Two painted frames: what a focus asks the tree to scroll has happened. */
const frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const scrollTo = async (page: Page, top: number) => {
  await tree(page).evaluate((element, top) => {
    element.scrollTop = top;
  }, top);
  await frames(page);
};
const focused = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.matches('[role="treeitem"]') && document.activeElement.querySelector(".k2-ni-name")?.textContent,
  );
/** Focus without the place's `focus()`, as the Tab key, a screen reader and a returning window do it. */
const focusNatively = (page: Page, name: string) => place(page, name).evaluate((item) => HTMLElement.prototype.focus.call(item));
const press = (page: Page, touch: boolean, x: number, y: number) => (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));

/** The names of the places whose name's middle shows now, with that middle. */
const visibleRows = (page: Page) =>
  tree(page).evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>('[role="treeitem"]')].flatMap((item) => {
      const row = item.querySelector(":scope > .k2-nt-row")!;
      const box = row.querySelector(".k2-ni-name")!.getBoundingClientRect();
      const x = box.left + Math.min(box.width, 60) / 2;
      const y = box.top + box.height / 2;
      return row.contains(document.elementFromPoint(x, y))
        ? [{ name: row.querySelector(".k2-ni-name")!.textContent!, href: row.querySelector("a")?.getAttribute("href") ?? null, x, y }]
        : [];
    }),
  );

/** Where the row of a place stands: from the top of the tree, and whether all of it shows below `under`. */
const rowAt = (page: Page, name: string) =>
  place(page, name).evaluate((item) => {
    const view = item.closest(".k2-nt")!.getBoundingClientRect();
    const row = item.querySelector(":scope > .k2-nt-row")!.getBoundingClientRect();
    return { top: row.top - view.top, bottom: view.bottom - row.bottom };
  });

const expectRowShown = async (page: Page, name: string) => {
  await page.waitForFunction((name) => {
    const item = document.activeElement;
    if (item?.querySelector(".k2-ni-name")?.textContent !== name) return false;
    const view = item.closest(".k2-nt")!.getBoundingClientRect();
    const row = item.querySelector(":scope > .k2-nt-row")!.getBoundingClientRect();
    return row.top >= view.top - 0.5 && row.bottom <= view.bottom + 0.5;
  }, name);
  await frames(page);
};

for (const { width, touch } of phones) {
  const how = touch ? "a tap" : "a click";

  test(`${width}px: ${how} on every visible row opens that row and never scrolls the tree`, async () => {
    await withPage(width, touch, async (page) => {
      for (const sticky of [false, true]) {
        if (sticky) await page.evaluate(() => window.__sticky?.());
        const end = await tree(page).evaluate((element) => element.scrollHeight - element.clientHeight);
        // at 0 the tall branch's row is low in the view and its end far below it
        for (const top of [0, 150, 400, Math.round(end * 0.6), end]) {
          await scrollTo(page, top);
          const rows = await visibleRows(page);
          expect(rows.length).toBeGreaterThan(6);
          for (const row of rows) {
            await scrollTo(page, top);
            await page.evaluate(() => {
              (document.activeElement as HTMLElement | null)?.blur();
              location.hash = "";
            });
            const at = `${row.name} at ${top}${sticky ? ", sticky roots" : ""}`;
            if (row.name.endsWith("laden")) continue;
            if (row.href) {
              await press(page, touch, row.x, row.y);
              await frames(page);
              expect(`${at}: ${await page.evaluate(() => location.hash)}`).toBe(`${at}: ${row.href}`);
            } else {
              const open = await place(page, row.name).getAttribute("aria-expanded");
              await press(page, touch, row.x, row.y);
              await frames(page);
              expect(`${at}: ${await place(page, row.name).getAttribute("aria-expanded")}`).not.toBe(`${at}: ${open}`);
            }
            expect(`${at}: ${await scrollTop(page)}`).toBe(
              `${at}: ${Math.min(top, await tree(page).evaluate((e) => e.scrollHeight - e.clientHeight))}`,
            );
            // folded or opened again, as it stood
            if (!row.href)
              await place(page, row.name)
                .locator(":scope > .k2-nt-row > .k2-nt-chev")
                .evaluate((e) => (e as HTMLElement).click());
          }
        }
      }
    });
  });

  test(`${width}px: ${how} on the symbol, the room after the name, the arrow and "…" of a tall branch lands`, async () => {
    await withPage(width, touch, async (page) => {
      const branch = place(page, "Projekte");
      const row = branch.locator(":scope > .k2-nt-row");
      const at = async (selector: string, share = 0.5) => {
        await scrollTo(page, 300);
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          location.hash = "";
        });
        if (!touch) await hoverInPlace(row);
        await settled(page);
        const box = (await (selector ? row.locator(selector) : row).boundingBox())!;
        await press(page, touch, box.x + box.width * share, box.y + box.height / 2);
        await frames(page);
      };
      await at(":scope > .k2-icon");
      expect(await page.evaluate(() => location.hash)).toBe("#projekte");
      await at("", 0.6);
      expect(await page.evaluate(() => location.hash)).toBe("#projekte");
      expect(await scrollTop(page)).toBe(300);
      await at(".k2-nt-menu button");
      await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      expect(await scrollTop(page)).toBe(300);
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
      await at(".k2-nt-chev");
      expect(await branch.getAttribute("aria-expanded")).toBe("false");
    });
  });

  test(`${width}px: a menu closes with Escape, with an entry and with a press outside, and nothing scrolls`, async () => {
    await withPage(width, touch, async (page) => {
      const row = place(page, "Projekte").locator(":scope > .k2-nt-row");
      // half of the row below the edge: showing it would scroll
      const cut = async () => {
        await place(page, "Projekte").evaluate((item) => item.focus());
        await frames(page);
        const { top } = await rowAt(page, "Projekte");
        const height = await tree(page).evaluate((element) => element.clientHeight);
        const from = await scrollTop(page);
        await scrollTo(page, from + top - (height - 20));
        expect((await rowAt(page, "Projekte")).bottom).toBeLessThan(0);
        return scrollTop(page);
      };
      const entry = () => page.getByRole("menuitem", { name: "Umbenennen" });
      const closed = async (top: number) => {
        await entry().waitFor({ state: "hidden" });
        await frames(page);
        await settled(page);
        expect(await scrollTop(page)).toBe(top);
      };
      const byKeys = async (close: () => Promise<unknown>) => {
        const top = await cut();
        await page.keyboard.press("Shift+F10");
        await entry().waitFor();
        await settled(page);
        await close();
        await closed(top);
        return top;
      };
      await byKeys(() => page.keyboard.press("Escape"));
      expect(await focused(page)).toBe("Projekte");
      await byKeys(() => page.keyboard.press("Enter"));
      expect(await focused(page)).toBe("Projekte");
      // above the sheet that a menu is on a phone
      await byKeys(() => press(page, touch, width - 20, 60));
      // the pointer's ways: "…" with a mouse or a finger
      const byDots = async (close: () => Promise<unknown>) => {
        const top = await cut();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        const box = (await row.boundingBox())!;
        if (!touch) await page.mouse.move(box.x + 20, box.y + 6);
        await settled(page);
        const dots = (await row.locator(".k2-nt-menu button").boundingBox())!;
        await press(page, touch, dots.x + dots.width / 2, dots.y + 6);
        await entry().waitFor();
        await settled(page);
        expect(await scrollTop(page)).toBe(top);
        await close();
        await closed(top);
      };
      await byDots(() => page.keyboard.press("Escape"));
      await byDots(() => (touch ? entry().tap() : entry().click()));
      await byDots(() => press(page, touch, width - 20, 60));
      expect(await page.evaluate(() => window.__deeds)).toEqual(["rename:projekte", "rename:projekte"]);
    });
  });

  test(`${width}px: arrows, Home, End and a typed name show the row, as little as needed, never the end of its branch`, async () => {
    await withPage(width, touch, async (page) => {
      await place(page, "Zettel 1").evaluate((item) => item.focus());
      // down through the tall branch's row and into its children
      let top = 0;
      for (const name of Array.from({ length: 13 }, (_, i) => `Zettel ${i + 2}`).concat(
        "Projekte",
        "Archiv",
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Plan ${n}`),
      )) {
        await page.keyboard.press("ArrowDown");
        await expectRowShown(page, name);
        const next = await scrollTop(page);
        // one row and its gap at most
        expect(next - top).toBeGreaterThanOrEqual(0);
        expect(next - top).toBeLessThanOrEqual(40);
        top = next;
      }
      await page.keyboard.press("End");
      await expectRowShown(page, "Ende 6");
      // at the last entry already, scrolled away: the key moves no focus and still shows it
      await scrollTo(page, 0);
      await page.keyboard.press("End");
      await expectRowShown(page, "Ende 6");
      await page.keyboard.press("Home");
      await expectRowShown(page, "Zettel 1");
      expect(await scrollTop(page)).toBeLessThanOrEqual(4);
      await page.keyboard.press("End");
      await expectRowShown(page, "Ende 6");
      // up to the branch far above: its row at the top, the branch itself runs on below
      await page.keyboard.type("pr");
      await expectRowShown(page, "Projekte");
      expect((await rowAt(page, "Projekte")).top).toBeLessThanOrEqual(8);
      // a row that shows already does not move the tree
      top = await scrollTop(page);
      await page.keyboard.press("ArrowDown");
      await expectRowShown(page, "Archiv");
      expect(await scrollTop(page)).toBe(top);
      await page.keyboard.press("ArrowUp");
      await expectRowShown(page, "Projekte");
      expect(await scrollTop(page)).toBe(top);
    });
  });

  test(`${width}px: under a sticky root the row of the focused place is never covered`, async () => {
    await withPage(width, touch, async (page) => {
      await page.evaluate(() => window.__sticky?.());
      await place(page, "Plan 20").evaluate((item) => item.focus());
      await expectRowShown(page, "Plan 20");
      for (let n = 19; n >= 1; n -= 1) {
        await page.keyboard.press("ArrowUp");
        await expectRowShown(page, `Plan ${n}`);
        const covered = await place(page, "Projekte").evaluate((item, name) => {
          const root = item.querySelector(":scope > .k2-nt-row")!.getBoundingClientRect();
          return root.bottom - document.activeElement!.querySelector(":scope > .k2-nt-row")!.getBoundingClientRect().top;
        }, `Plan ${n}`);
        expect(covered).toBeLessThanOrEqual(0.5);
      }
    });
  });

  test(`${width}px: what a script or a screen reader focuses, and the next place after "Weitere laden", shows`, async () => {
    await withPage(width, touch, async (page) => {
      // also right after a press elsewhere on the page
      await press(page, touch, width - 20, 700);
      await place(page, "Ende 3").evaluate((item) => item.focus());
      await expectRowShown(page, "Ende 3");
      await place(page, "Projekte").evaluate((item) => item.focus());
      await expectRowShown(page, "Projekte");
      // the name in a row hands the focus on to its place
      await place(page, "Ende 3")
        .locator("a")
        .evaluate((link) => link.focus());
      await expectRowShown(page, "Ende 3");
      await place(page, "Vorlagen").evaluate((item) => item.focus());
      await page.keyboard.press("ArrowRight");
      const more = tree(page).getByRole("treeitem", { name: /^Weitere .* laden$/ });
      await more.evaluate((item) => item.focus());
      await page.keyboard.press("Enter");
      await expectRowShown(page, "Muster 13");
    });
  });
}

for (const { width, touch } of phones) {
  test(`${width}px: the menu of another row than the focused one closes and nothing scrolls`, async () => {
    await withPage(width, touch, async (page) => {
      await press(page, touch, ...(await middle(page, "Zettel 2")));
      await scrollTo(page, 700);
      await settled(page);
      const row = (await visibleRows(page)).find((each) => each.name === "Plan 9")!;
      const item = place(page, "Plan 9").locator(":scope > .k2-nt-row");
      if (!touch) await hoverInPlace(item);
      await settled(page);
      const dots = (await item.locator(".k2-nt-menu button").boundingBox())!;
      await press(page, touch, dots.x + dots.width / 2, row.y);
      await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      await settled(page);
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
      await frames(page);
      await settled(page);
      expect(await scrollTop(page)).toBe(700);
    });
  });
}

const middle = async (page: Page, name: string): Promise<[number, number]> => {
  await scrollTo(page, 0);
  await settled(page);
  const row = (await visibleRows(page)).find((each) => each.name === name)!;
  return [row.x, row.y];
};

test("a window that comes back names the focused place again, and nothing scrolls", async () => {
  await withPage(1440, false, async (page) => {
    await press(page, false, ...(await middle(page, "Zettel 2")));
    await scrollTo(page, 600);
    // what Chromium and Firefox send as the window goes and comes back
    await page.evaluate(() => {
      window.dispatchEvent(new FocusEvent("blur"));
      document.activeElement!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await frames(page);
    expect(await scrollTop(page)).toBe(600);
    // another place that takes the focus afterwards shows
    await focusNatively(page, "Ende 3");
    await expectRowShown(page, "Ende 3");
  });
});

test("a press whose release never comes does not keep later moves hidden", async () => {
  await withPage(1440, false, async (page) => {
    await place(page, "Zettel 1").evaluate((item) => item.focus());
    // the browser's own context menu takes the release, a key or another window ends the press
    for (const [end, name] of [
      ["contextmenu", "Ende 3"],
      ["keydown", "Ende 4"],
      ["blur", "Ende 5"],
    ] as const) {
      await tree(page).evaluate((element, end) => {
        element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
        if (end === "blur") window.dispatchEvent(new FocusEvent(end));
        else
          element.dispatchEvent(
            end === "contextmenu" ? new MouseEvent(end, { bubbles: true }) : new KeyboardEvent(end, { bubbles: true, key: "x" }),
          );
      }, end);
      await scrollTo(page, 0);
      await focusNatively(page, name);
      await expectRowShown(page, name);
    }
    // an arrow key shows its row even while a press is on
    await scrollTo(page, 0);
    await tree(page).dispatchEvent("pointerdown");
    await page.keyboard.press("ArrowUp");
    await expectRowShown(page, "Ende 4");
  });
});

test("a place that a deed of the menu made and focused shows", async () => {
  await withPage(1440, false, async (page) => {
    const row = place(page, "Zettel 2").locator(":scope > .k2-nt-row");
    await hoverInPlace(row);
    await row.locator(".k2-nt-menu button").click();
    await page.getByRole("menuitem", { name: "Neue Seite" }).click();
    await expectRowShown(page, "Neu");
  });
});

test("after a menu closed by a press outside, a script that focuses the place shows it", async () => {
  await withPage(1440, false, async (page) => {
    await place(page, "Zettel 2").evaluate((item) => item.focus());
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    await settled(page);
    await page.mouse.click(1400, 700);
    await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
    await scrollTo(page, 600);
    await place(page, "Zettel 2").evaluate((item) => item.focus());
    await expectRowShown(page, "Zettel 2");
  });
});

test("a Tab key whose release never comes does not move the tree back later", async () => {
  await withPage(1440, false, async (page) => {
    await place(page, "Zettel 1").evaluate((item) => item.focus());
    await page.keyboard.down("Tab");
    await frames(page);
    await scrollTo(page, 300);
    await settled(page);
    const [row] = (await visibleRows(page)).slice(4);
    await focusNatively(page, row!.name);
    await frames(page);
    expect(await scrollTop(page)).toBe(300);
  });
});

test("a tree of full height shows the row in the area that scrolls around it", async () => {
  await withPage(1440, false, async (page) => {
    await page.evaluate(() => window.__outer?.());
    await frames(page);
    expect(await tree(page).evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);
    await place(page, "Zettel 1").evaluate((item) => item.focus());
    const shown = async () => {
      await settled(page);
      return page.evaluate(() => {
        const area = document.querySelector(".k2-press-side")!.getBoundingClientRect();
        const row = document.activeElement!.querySelector(":scope > .k2-nt-row")!.getBoundingClientRect();
        return row.top >= area.top - 0.5 && row.bottom <= area.bottom + 0.5;
      });
    };
    for (let step = 0; step < 25; step += 1) {
      await page.keyboard.press("ArrowDown");
      await frames(page);
      expect(`step ${step}: ${await shown()}`).toBe(`step ${step}: true`);
    }
    await page.keyboard.press("Home");
    await frames(page);
    expect(await shown()).toBe(true);
  });
});

test("the Tab key into a tree scrolled away from its stop shows the row of that place", async () => {
  await withPage(1440, false, async (page) => {
    // the one stop is the place last focused, "Projekte"; scrolled to the end, its row is far above
    await scrollTo(page, 100_000);
    await page.keyboard.press("Tab");
    if (!(await focused(page))) await page.keyboard.press("Tab");
    await expectRowShown(page, "Projekte");
    // as little as needed: its row at the top, not wherever the browser scrolls a whole branch to
    expect((await rowAt(page, "Projekte")).top).toBeLessThanOrEqual(8);
  });
});
