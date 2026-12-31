import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { splitV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tips.client";

// A symbol says its name in the page's one tip, never in the browser's own hint (`title`): on hover after a moment, on a
// neighbour at once, on the keyboard's focus at once. A press, Escape, a touch and an open menu keep it away
// (test/v2-tips.client.tsx).
const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let requested: string[] = [];
beforeAll(async () => {
  const { scripts } = await splitV2Entry("v2-tips.client.tsx");
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname.slice(1);
      if (!path)
        return new Response(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>body{margin:0}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div><script type="module" src="/v2-tips.client.js"></script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      requested.push(path);
      const file = scripts.get(path);
      return file === undefined
        ? new Response(null, { status: 404 })
        : new Response(file, { headers: { "Content-Type": "text/javascript" } });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const withPage = async (run: (page: Page) => Promise<void>, options: BrowserContextOptions = {}) => {
  requested = [];
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: "de-DE", ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.goto(server.url.href);
    await page.getByRole("button", { name: "Einstellungen" }).waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const tip = (page: Page) => page.locator(".k2-tip:not([hidden])");
const gone = (page: Page) => page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
const away = async (page: Page) => {
  await page.mouse.move(1100, 20);
  await gone(page);
};
/** One of five symbols beside each other whose tip has the same words. */
const cell = (page: Page, index: number) => page.locator("#cells button").nth(index);
/** As the Tab key brings the focus there, wherever the control stands. */
const focusByKey = async (page: Page, control: Locator) => {
  await page.keyboard.press("Tab");
  await control.focus();
};
/** Longer than the tip's delay (500 ms): it has had its chance to open. */
const rest = (page: Page) => page.waitForTimeout(750);

test("no symbol carries the browser's hint, and a page of row buttons holds no tip before the first hover", async () => {
  await withPage(async (page) => {
    expect(await page.evaluate(() => document.querySelector("[data-icon-only][title], .k2-seg-item[title], .k2-dpick [title]"))).toBeNull();
    expect(await page.locator("[data-k2-tip]").count()).toBeGreaterThan(240);
    // only the two that bring their own: `Popover tip` and the reason of a button that is off
    await page.waitForFunction(() => document.querySelectorAll(".k2-tip").length === 2);
    const before = requested.length;
    const nodes = await page.evaluate(() => document.querySelectorAll("*").length);
    const place = await page.evaluate(() =>
      JSON.stringify([...document.querySelectorAll("button")].map((each) => each.getBoundingClientRect())),
    );
    await hoverInPlace(button(page, "Einstellungen"));
    await tip(page).waitFor();
    // one shared tip and its layer came with the hover, and nothing moved
    expect(requested.length).toBeGreaterThan(before);
    expect((await page.evaluate(() => document.querySelectorAll("*").length)) - nodes).toBeLessThanOrEqual(3);
    expect(
      await page.evaluate(() => JSON.stringify([...document.querySelectorAll("button")].map((each) => each.getBoundingClientRect()))),
    ).toBe(place);
    expect(await button(page, "Einstellungen").getAttribute("id")).toBeNull();
  });
}, 30_000);

test("the tip opens after a moment, on a neighbour at once, above the symbol, and closes as the pointer leaves", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      const seen: NonNullable<Window["__k2TipsSeen"]> = [];
      window.__k2TipsSeen = seen;
      document.addEventListener("pointerover", ({ target }) => {
        const over = target instanceof Element ? target.closest("[data-k2-tip]") : null;
        if (over) seen.push({ kind: "over", words: over.getAttribute("aria-label"), at: performance.now() });
      });
      new MutationObserver(() => {
        const words = document.querySelector(".k2-tip:not([hidden])")?.textContent;
        if (words && seen.findLast(({ kind }) => kind === "tip")?.words !== words) seen.push({ kind: "tip", words, at: performance.now() });
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    await button(page, "Einstellungen").hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Einstellungen");
    await button(page, "Suchen").hover();
    await page.waitForFunction(() => document.querySelector(".k2-tip:not([hidden])")?.textContent === "Suchen");
    // measured in the page, so a slow runner's round trips do not count
    const waits = await page.evaluate(() => {
      const seen = window.__k2TipsSeen ?? [];
      return ["Einstellungen", "Suchen"].map((name) => {
        const [over, told] = (["over", "tip"] as const).map(
          (kind) => seen.find((each) => each.kind === kind && each.words === name)?.at ?? 0,
        );
        return (told ?? 0) - (over ?? 0);
      });
    });
    expect(waits[0]).toBeGreaterThanOrEqual(400);
    expect(waits[1]).toBeLessThan(400);
    const [at, over] = [await button(page, "Suchen").boundingBox(), await tip(page).boundingBox()];
    if (!at || !over) throw new Error("no box");
    expect(over.y + over.height).toBeLessThanOrEqual(at.y);
    expect(Math.abs(over.x + over.width / 2 - (at.x + at.width / 2))).toBeLessThanOrEqual(1);
    await away(page);
    // a short tip for a long name: the name stays the button's
    await button(page, "Öffnen: Beleg 7").hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Öffnen");
    expect(await button(page, "Öffnen: Beleg 7").getAttribute("aria-description")).toBeNull();
  });
}, 30_000);

test("the same hint on every cell does not run along with the pointer: each cell waits the whole moment", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      const waited: number[] = [];
      window.__k2TipsWaited = waited;
      let over = 0;
      let shown = false;
      document.addEventListener("pointerover", () => (over = performance.now()), true);
      new MutationObserver(() => {
        const now = !!document.querySelector(".k2-tip:not([hidden])");
        if (now && !shown) waited.push(performance.now() - over);
        shown = now;
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    const cells = page.locator("#cells button");
    await cells.nth(0).hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Doppelklick öffnet das Feld");
    for (const cell of [1, 2, 3, 2, 1]) {
      await cells.nth(cell).hover();
      await page.waitForTimeout(120);
    }
    await cells.nth(4).hover();
    await tip(page).waitFor();
    // a cell the pointer comes back to waits the whole moment again, not the rest of the first one
    for (const cell of [3, 2]) {
      await cells.nth(cell).hover();
      await page.waitForTimeout(150);
    }
    await cells.nth(3).hover();
    await tip(page).waitFor();
    const waited = await page.evaluate(() => window.__k2TipsWaited ?? []);
    expect(waited.length).toBeGreaterThanOrEqual(3);
    // measured in the page: a slow runner may rest on a cell long enough, but no tip comes sooner than its moment
    for (const wait of waited) expect(wait).toBeGreaterThanOrEqual(400);
  });
}, 30_000);

/** Every way a tip opens, with the control it stands at then: the last cell, so none slides under the pointer when it goes. */
const ways: Record<string, (page: Page) => Promise<Locator>> = {
  "the first hover": async (page) => {
    await cell(page, 4).hover();
    await tip(page).waitFor();
    return cell(page, 4);
  },
  "a neighbour with the same words": async (page) => {
    await cell(page, 3).hover();
    await tip(page).waitFor();
    await cell(page, 4).hover();
    // it does not run along: it closes and comes again after its moment
    await gone(page);
    await tip(page).waitFor();
    return cell(page, 4);
  },
  "a neighbour with other words": async (page) => {
    await button(page, "Einstellungen").hover();
    await tip(page).waitFor();
    await button(page, "Suchen").hover();
    await tip(page).getByText("Suchen", { exact: true }).waitFor();
    return button(page, "Suchen");
  },
  "a control drawn again under the pointer": async (page) => {
    await cell(page, 4).hover();
    await tip(page).waitFor();
    await cell(page, 4).evaluate((element) => element.replaceWith(element.cloneNode(true)));
    // the browser may find the new one before the pointer moves: its tip is there at once then
    await cell(page, 4).hover({ position: { x: 8, y: 8 } });
    await rest(page);
    await tip(page).waitFor();
    return cell(page, 4);
  },
  "a neighbour of the control that has the focus": async (page) => {
    await focusByKey(page, button(page, "Einstellungen"));
    await tip(page).getByText("Einstellungen", { exact: true }).waitFor();
    await button(page, "Suchen").hover();
    await tip(page).getByText("Suchen", { exact: true }).waitFor();
    return button(page, "Suchen");
  },
  "a neighbour with the same words as the control that has the focus": async (page) => {
    await focusByKey(page, cell(page, 3));
    await tip(page).waitFor();
    await cell(page, 4).hover();
    await gone(page);
    await tip(page).waitFor();
    return cell(page, 4);
  },
};
/** Every way it closes; what follows on the last ones needs a new page. */
const ends: Record<string, (page: Page, at: Locator) => Promise<unknown>> = {
  "to a place without a tip": (page) => page.mouse.move(1100, 20),
  "to a control with another tip": async (page) => {
    await button(page, "Öffnen: Beleg 7").hover();
    await tip(page).getByText("Öffnen", { exact: true }).waitFor();
  },
  "out of the window": (page) => page.mouse.move(-20, -20),
  "by a click": async (page) => {
    await page.mouse.down();
    await page.mouse.up();
  },
  "by Escape": (page) => page.keyboard.press("Escape"),
  "by scrolling": (page) => page.mouse.wheel(0, 300),
  "with its control": (_, at) => at.evaluate((element) => element.remove()),
  "with all that stands around it": (_, at) => at.evaluate((element) => element.parentElement?.remove()),
};
for (const [way, enter] of Object.entries(ways))
  test(`a tip that came by ${way} belongs to one control and goes with the pointer`, async () => {
    await withPage(async (page) => {
      for (const [end, leave] of Object.entries(ends)) {
        const at = await enter(page);
        const [box, over] = [await at.boundingBox(), await tip(page).boundingBox()];
        if (!box || !over) throw new Error("no box");
        expect(Math.abs(over.x + over.width / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(1);
        const words = (await tip(page).textContent()) ?? "";
        await leave(page, at);
        // what comes under the pointer now may say its own words
        await page
          .waitForFunction((words) => document.querySelector(".k2-tip:not([hidden])")?.textContent !== words, words)
          .catch((cause) => {
            throw new Error(`${end}: the tip stays`, { cause });
          });
        if (["by scrolling", "with its control"].includes(end)) {
          await page.reload();
          await settled(page);
        }
        await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
        await away(page);
      }
    });
  }, 60_000);

test("a script that moves the focus on takes the tip along, as the arrows of a toolbar do", async () => {
  await withPage(async (page) => {
    await focusByKey(page, button(page, "Einstellungen"));
    await tip(page).getByText("Einstellungen", { exact: true }).waitFor();
    await button(page, "Suchen").focus();
    await tip(page).getByText("Suchen", { exact: true }).waitFor();
    await rest(page);
    expect(await tip(page).textContent()).toBe("Suchen");
  });
}, 30_000);

test("a tip that the focus opened goes with the focus, and stays while only the pointer leaves", async () => {
  await withPage(async (page) => {
    await focusByKey(page, cell(page, 1));
    await tip(page).waitFor();
    await cell(page, 1).hover();
    await page.mouse.move(1100, 20);
    await rest(page);
    expect(await tip(page).count()).toBe(1);
    // the next cell has the same words: they come again after their moment and go with the focus as well
    await page.keyboard.press("Tab");
    await gone(page);
    await tip(page).waitFor();
    await cell(page, 2).evaluate((element: HTMLElement) => element.blur());
    await gone(page);
  });
}, 30_000);

test("a menu's and a panel's symbol, a picker's arrow, a segment and a button that is off say their names too", async () => {
  await withPage(async (page) => {
    for (const [control, words] of [
      [button(page, "Weitere Aktionen"), "Weitere Aktionen"],
      [button(page, "Einzelheiten"), "Einzelheiten"],
      [button(page, "Nächste Seite"), "Nächste Seite"],
      [button(page, "Nächster Monat"), "Nächster Monat"],
      [page.locator(".k2-seg-item").nth(1), "Tafel"],
    ] as const) {
      await control.hover();
      await tip(page).waitFor();
      expect(await tip(page).textContent()).toBe(words);
      await away(page);
    }
  });
}, 30_000);

test("one tip at a time: a reason and a tip of its own stand for the shared one", async () => {
  await withPage(async (page) => {
    await button(page, "Einstellungen").hover();
    await tip(page).waitFor();
    for (const [name, words] of [
      ["Aktualisieren", "Lädt die Liste neu"],
      ["Freigeben", "Erst nach der Prüfung"],
    ] as const) {
      await button(page, name).hover();
      await page.waitForFunction((text) => document.querySelector(".k2-tip:not([hidden])")?.textContent === text, words);
      await rest(page);
      expect(await tip(page).allTextContents()).toEqual([words]);
      await away(page);
    }
  });
}, 30_000);

test("the keyboard's focus shows the tip at once, also the first time; Escape closes it, and with it the dialog below", async () => {
  await withPage(async (page) => {
    await page.keyboard.press("Tab");
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Einstellungen");
    await page.keyboard.press("Tab");
    await page.waitForFunction(() => document.querySelector(".k2-tip:not([hidden])")?.textContent === "Suchen");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
    expect(await button(page, "Suchen").evaluate((element) => element === document.activeElement)).toBe(true);
    await button(page, "Fenster").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Beleg" }).waitFor();
    await button(page, "Schließen").hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Schließen");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Beleg" }).waitFor({ state: "hidden" });
    expect(await tip(page).count()).toBe(0);
  });
}, 30_000);

test("a press closes the tip and keeps it away, also while its menu is open", async () => {
  await withPage(async (page) => {
    await button(page, "Einstellungen").hover();
    await tip(page).waitFor();
    await page.mouse.down();
    await page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
    await rest(page);
    await page.mouse.up();
    await rest(page);
    expect(await tip(page).count()).toBe(0);
    await button(page, "Weitere Aktionen").hover();
    await tip(page).waitFor();
    await button(page, "Weitere Aktionen").click();
    await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    await rest(page);
    expect(await tip(page).count()).toBe(0);
  });
}, 30_000);

test("a screen that sets the focus in an effect keeps no hold of it: the next Tab stays on the next button", async () => {
  await withPage(async (page) => {
    // the tip is there already, so the focus reaches it while the effect runs
    await button(page, "Suchen").hover();
    await tip(page).waitFor();
    await away(page);
    await page.evaluate(() => window.__k2TipsFocus?.());
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(await focused()).toBe("Einstellungen");
    await page.keyboard.press("Tab");
    await tip(page).filter({ hasText: "Suchen" }).waitFor();
    expect(await focused()).toBe("Suchen");
  });
}, 30_000);

test("a touch opens no tip", async () => {
  await withPage(
    async (page) => {
      await button(page, "Einstellungen").tap();
      await button(page, "Suchen").tap();
      await rest(page);
      expect(await tip(page).count()).toBe(0);
    },
    { hasTouch: true },
  );
}, 30_000);

test("a button with words says what they leave out, to assistive technology as well, and never repeats them", async () => {
  await withPage(async (page) => {
    await button(page, "Senden").hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Schickt die Rechnung an den Kunden");
    expect(await button(page, "Senden").getAttribute("aria-description")).toBe("Schickt die Rechnung an den Kunden");
    expect(await button(page, "Sichern").getAttribute("aria-description")).toBe("Strg und S");
    expect(await page.locator("#words [title]").count()).toBe(0);
    await away(page);
    await button(page, "Drucken").hover();
    await rest(page);
    expect(await tip(page).count()).toBe(0);
    expect(await button(page, "Drucken").getAttribute("aria-description")).toBeNull();
  });
}, 30_000);

test("an open tip follows its button's new name and goes with the button", async () => {
  await withPage(async (page) => {
    await button(page, "Abspielen").hover();
    await tip(page).waitFor();
    await page.evaluate(() => window.__k2TipsName?.("Anhalten"));
    await page.waitForFunction(() => document.querySelector(".k2-tip:not([hidden])")?.textContent === "Anhalten");
    await page.evaluate(() => window.__k2TipsRemove?.());
    await page.waitForFunction(() => !document.querySelector(".k2-tip:not([hidden])"));
  });
}, 30_000);

// A tip that watched its button with a ResizeObserver missed a button that such a reaction took away: after a delivery the
// browser goes on only with elements that lie deeper than the shallowest one it just reported. A removed button lies nowhere,
// and a hidden one may lie higher. The tip then stood for one frame without its button, and the page reported "ResizeObserver
// loop completed with undelivered notifications" (#6766).
for (const [what, watched] of [
  ["leaves the page", "main"],
  ["is hidden", "#rows .k2-btn > *"],
] as const)
  test(`the tip is gone in the same frame when its button ${what} because something else got a new size`, async () => {
    await withPage(async (page) => {
      await button(page, "Abspielen").hover();
      await tip(page).waitFor();
      await settled(page);
      const seen = await page.evaluate(
        ([what, watched]) =>
          new Promise<{ button: boolean; tip: boolean; loops: string[] }>((resolve) => {
            const loops: string[] = [];
            window.addEventListener("error", (event) => loops.push(event.message));
            const isThere = (selector: string) => !!document.querySelector(selector)?.getClientRects().length;
            const element = document.querySelector<HTMLElement>(watched)!;
            let resized = false;
            const sizes = new ResizeObserver(() => {
              if (!resized) return;
              sizes.disconnect();
              if (what === "is hidden") document.querySelector<HTMLElement>("#bar")!.style.display = "none";
              else window.__k2TipsRemove?.();
              // The next frame begins with what this one has painted.
              requestAnimationFrame(() =>
                resolve({ button: isThere('[aria-label="Abspielen"]'), tip: isThere(".k2-tip:not([hidden])"), loops }),
              );
            });
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                resized = true;
                element.style.cssText += "display: block; width: 7px";
              }),
            );
            sizes.observe(element);
          }),
        [what, watched] as const,
      );
      expect(seen).toEqual({ button: false, tip: false, loops: [] });
      await settled(page);
    });
  }, 30_000);

test("a symbol a screen draws itself says its browser hint in the same tip; words on the screen keep the hint", async () => {
  await withPage(async (page) => {
    const hint = (id: string) => page.locator(`#hint-${id}`);
    // the first hover of the page loads the tip and takes the hint over
    await hint("toggle").hover();
    await tip(page).waitFor();
    expect(await tip(page).textContent()).toBe("Details zeigen");
    expect(await hint("toggle").getAttribute("title")).toBeNull();
    // the screen changes its hint: the tip follows, and the browser's hint does not come back
    await hint("toggle").click();
    await button(page, "Details ausblenden").waitFor();
    expect(await hint("toggle").getAttribute("title")).toBeNull();
    await away(page);
    await hint("toggle").hover();
    await tip(page).filter({ hasText: "Details ausblenden" }).waitFor();
    // a name of its own stays the name
    await hint("link").hover();
    await tip(page).filter({ hasText: "Als Buch lesen" }).waitFor();
    expect(await hint("link").getAttribute("aria-label")).toBe("Notiz als Buch");
    await hint("hidden").hover();
    await tip(page).filter({ hasText: "Kacheln" }).waitFor();
    // words of 1 px are for assistive technology alone, and a control without a name takes the hint as its name
    expect(await hint("hidden").getAttribute("aria-label")).toBe("Kacheln");
    await away(page);
    // cut words keep the browser's hint, and a control that brings its own tip gets no second one
    for (const id of ["words", "own"]) {
      await hint(id).hover();
      await rest(page);
      expect(await tip(page).count()).toBe(0);
      await away(page);
    }
    expect(await hint("words").getAttribute("title")).toBe("Tourenplanung KW 48");
    expect(await hint("own").getAttribute("data-k2-tip")).toBeNull();
    await page.keyboard.press("Tab");
    await hint("link").focus();
    await tip(page).filter({ hasText: "Als Buch lesen" }).waitFor();
  });
}, 30_000);
