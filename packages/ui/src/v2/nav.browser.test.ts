import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-nav.demo";

// A folding entry of the v2 sidebar ("› Mehr" with the archive, the bin and spam, mockup mail.html): a button that
// says whether it is open and which entries it controls, opened by the pointer and by Enter or Space, its entries one
// level further in. It starts open while it holds the open entry, also in the server's markup, and remembers nothing.

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-nav"), serverMarkup("../v2-nav"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://k2-nav.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
        });
      return route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto("http://k2-nav.test/");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const fold = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const names = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-nav [data-k2-part='Nav.Item']")]
      .filter((item) => item.getClientRects().length > 0)
      .map((item) => `${item.querySelector(".k2-ni-name")?.textContent ?? ""}${item.querySelector(".k2-ni-count")?.textContent ?? ""}`),
  );

// The entries of a closed fold come hidden, so a Nav the server renders without an island folds open in place.
test("server markup: a closed fold sends its entries hidden; the fold that holds the open entry is open", () => {
  expect(markup).toMatch(/aria-expanded="false"[^>]*>(?:(?!<\/button>).)*Mehr/);
  expect(markup).toMatch(/class="k2-nav-fold"[^>]*hidden[^>]*>(?:(?!<\/div>).)*Papierkorb/);
  expect(markup).toMatch(/aria-expanded="true"[^>]*>(?:(?!<\/button>).)*Rechnungen/);
  expect(markup).toContain("Bezahlt");
});

test("the single-pane sidebar switches at 649 px of workspace room, independent of the window", async () => {
  await withPage(async (page) => {
    const workspace = page.locator(".k2-ws");
    expect(await workspace.locator(":scope > style").count()).toBe(0);
    for (const width of [649, 648, 649]) {
      // The card has a 1px border on each side. Leave the desktop viewport alone.
      await workspace.evaluate((element, width) => {
        element.style.flex = `0 0 ${width + 2}px`;
      }, width);
      await settled(page);
      expect(await workspace.locator(".k2-ws-side").isVisible()).toBe(width >= 649);
      expect(await workspace.locator(".k2-ws-toggle").isVisible()).toBe(width < 649);
    }
  });
});

const hintsFit = (page: Page) =>
  page.evaluate(() => {
    const nav = document.querySelector(".k2-nav")!;
    return [...nav.querySelectorAll<HTMLElement>(".k2-ni-hint")].map((hint) => {
      const item = hint.closest(".k2-ni")!;
      const label = item.querySelector(".k2-ni-name")!;
      const box = hint.getBoundingClientRect();
      const navBox = nav.getBoundingClientRect();
      const style = getComputedStyle(hint);
      return {
        description: document.getElementById(item.getAttribute("aria-describedby") ?? "")?.textContent,
        text: hint.textContent,
        wraps: box.height > Number.parseFloat(style.lineHeight),
        fits: hint.scrollWidth <= hint.clientWidth + 1 && hint.scrollHeight <= hint.clientHeight + 1 && box.right <= navBox.right,
        aligned: box.left === label.getBoundingClientRect().left,
        overflow: style.textOverflow,
        visible: hint.getClientRects().length > 0,
      };
    });
  });

test("hints describe an entry and a closed fold, wrap without clipping, and leave plain entries at their usual height", async () => {
  await withPage(async (page) => {
    expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("false");
    expect(await page.getByRole("button", { name: /^Posteingang\s*3$/ }).count()).toBe(1);
    const hints = await hintsFit(page);
    expect(hints).toHaveLength(2);
    for (const hint of hints) {
      expect(hint.description).toBe(hint.text);
      expect(hint.wraps && hint.fits && hint.aligned && hint.visible).toBe(true);
      expect(hint.overflow).not.toBe("ellipsis");
    }
    const plain = page.getByRole("button", { name: "Gesendet", exact: true });
    expect(await plain.evaluate((item) => item.getBoundingClientRect().height)).toBe(32);
    expect(await plain.getAttribute("aria-describedby")).toBeNull();
    await fold(page, "Mehr").click();
    await page.getByRole("button", { name: "Papierkorb" }).waitFor();
    await fold(page, "Mehr").click();
    await page.getByRole("button", { name: "Papierkorb" }).waitFor({ state: "hidden" });
    expect((await hintsFit(page)).every((hint) => hint.visible)).toBe(true);
  });
});

test("hinted entries keep symbols, counts, status and fold chevrons centred on the label line", async () => {
  await withPage(async (page) => {
    const offsets = await page.locator(".k2-ni[data-hint]").evaluateAll((items) =>
      items.flatMap((item) => {
        const label = item.querySelector(".k2-ni-name")!.getBoundingClientRect();
        return [...item.querySelectorAll(":scope > .k2-icon, :scope > .k2-ni-count, :scope > .k2-dot")].map((accessory) => {
          const box = accessory.getBoundingClientRect();
          return Math.abs(box.y + box.height / 2 - label.y - label.height / 2);
        });
      }),
    );
    expect(offsets).toHaveLength(4);
    for (const offset of offsets) expect(offset).toBeLessThanOrEqual(1);
  });
});

test("hints use the full row width beneath a count, a status dot, both, or neither", async () => {
  await withPage(async (page) => {
    for (const accessory of ["count", "status", "both", "none"] as const) {
      await page.evaluate((value) => window.__navHintAccessory?.(value), accessory);
      await settled(page);
      const widths = await page.locator(".k2-ni[data-hint]").evaluateAll((items) =>
        items.map((item) => {
          const row = item as HTMLElement;
          const style = getComputedStyle(row);
          const box = row.getBoundingClientRect();
          const label = row.querySelector(".k2-ni-name")!.getBoundingClientRect();
          const hint = row.querySelector(".k2-ni-hint")!.getBoundingClientRect();
          const start = box.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
          const contentWidth = row.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
          return { actual: hint.width, expected: contentWidth - (label.left - start) };
        }),
      );
      expect(widths).toHaveLength(2);
      for (const width of widths) expect(Math.abs(width.actual - width.expected)).toBeLessThanOrEqual(1);
      expect(Math.abs(widths[0]!.actual - widths[1]!.actual)).toBeLessThanOrEqual(1);
    }
  });
});

// the window and the room a column beside the app (the panel) takes from it
for (const [width, beside] of [
  [1024, 524],
  [390, 0],
] as const)
  test(`${width} px${beside ? `, ${beside} px of it beside the app` : ""}: hints wrap inside the narrow drawer, also while a fold is closed`, async () => {
    await withPage(async (page) => {
      // A narrow app area in a desktop window needs the drawer even though the window is wider than the phone breakpoint.
      if (beside) await page.addStyleTag({ content: `#root { right: ${beside}px; }` });
      // The phone's shell owns the menu trigger. Keep the fixture's trigger visible to exercise its drawer at 390.
      if (width === 390) await page.addStyleTag({ content: ".k2-ui .k2-btn.k2-ws-toggle { display: inline-flex; }" });
      await page.getByRole("button", { name: "Seitenleiste zeigen" }).click();
      await page.locator('[data-k2-part="Drawer"] .k2-ni-hint').first().waitFor();
      await settled(page);
      expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("false");
      const hints = await hintsFit(page);
      expect(hints).toHaveLength(2);
      for (const hint of hints) expect(hint.visible && hint.wraps && hint.fits && hint.aligned).toBe(true);
    }, width);
  });

test("a fold opens and closes by the pointer and by Enter and Space; its entries stand one level further in", async () => {
  await withPage(async (page) => {
    const more = fold(page, "Mehr");
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    await more.click();
    await page.getByRole("button", { name: "Papierkorb" }).waitFor();
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    // the fold names the group it opens, and the group is named by the fold
    const group = page.getByRole("group", { name: "Mehr" });
    expect(await group.getAttribute("id")).toBe(await more.getAttribute("aria-controls"));
    expect(await names(page)).toEqual([
      "Kontakt7",
      "Posteingang3",
      "Gesendet",
      "Mehr",
      "Archiv",
      "Papierkorb",
      "Spam",
      "Lieferanten",
      "Rechnungen",
      "Offen",
      "Bezahlt",
      "12 weitere",
    ]);
    await settled(page);
    const left = (name: string) =>
      page.evaluate((text) => {
        const item = [...document.querySelectorAll(".k2-ni")].find((each) => each.querySelector(".k2-ni-name")?.textContent === text)!;
        return Math.round(item.querySelector(".k2-icon")!.getBoundingClientRect().left);
      }, name);
    // a fold stands where its level stands; its entries one symbol (16 px) further in
    expect(await left("Mehr")).toBe(await left("Gesendet"));
    expect((await left("Archiv")) - (await left("Mehr"))).toBe(16);
    expect((await left("Gesendet")) - (await left("Kontakt"))).toBe(16);
    // the keyboard: Enter closes, Space opens, the focus stays on the fold
    await more.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Papierkorb" }).waitFor({ state: "hidden" });
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Papierkorb" }).waitFor();
    expect(await page.evaluate(() => document.activeElement?.querySelector(".k2-ni-name")?.textContent)).toBe("Mehr");
  });
});

test("an entry inside a closed fold that becomes the open one shows itself", async () => {
  await withPage(async (page) => {
    expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("false");
    await page.evaluate(() => window.__openSpam?.());
    await page.getByRole("button", { name: "Spam" }).waitFor();
    expect(await page.getByRole("button", { name: "Spam" }).getAttribute("aria-current")).toBe("page");
    expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("true");
  });
});

const deeds = (page: Page) => page.evaluate(() => window.__navDeeds ?? []);
const closedMenu = (page: Page) => page.waitForFunction(() => !document.querySelector(".k2-menu"));

test("a group's '…' holds the group's deeds; a choice runs and closes the menu", async () => {
  await withPage(async (page) => {
    const more = page.getByRole("button", { name: "Postfächer verwalten" });
    expect(await more.getAttribute("aria-haspopup")).toBe("menu");
    await more.click();
    await page.locator(".k2-menu").waitFor();
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Neues Postfach", "Gelöschte Postfächer"]);
    await page.getByRole("menuitem", { name: "Gelöschte Postfächer" }).click();
    await closedMenu(page);
    expect(await deeds(page)).toEqual(["deleted-mailboxes"]);
  });
});

test("an entry's '…' shows under the pointer and with the focus, over its count; Tab reaches it, nothing moves", async () => {
  await withPage(async (page) => {
    const entry = page.getByRole("button", { name: /^Kontakt/ });
    const more = page.getByRole("button", { name: "Aktionen für Kontakt" });
    // never a control inside a control
    expect(await page.locator(".k2-ni .k2-btn, .k2-ni button").count()).toBe(0);
    const look = () =>
      page.evaluate(() => {
        const row = document.querySelector(".k2-ni-row")!;
        const button = row.querySelector<HTMLElement>(":scope > .k2-btn")!;
        const count = row.querySelector(".k2-ni-count");
        const box = row.getBoundingClientRect();
        return {
          more: getComputedStyle(button).opacity,
          count: count ? getComputedStyle(count).display : "none",
          row: [Math.round(box.top), Math.round(box.height), Math.round(box.width)],
        };
      });
    await page.mouse.move(1000, 800);
    await settled(page);
    const resting = await look();
    expect(resting.more).toBe("0");
    expect(resting.count).not.toBe("none");
    await entry.hover();
    await settled(page);
    expect(await look()).toEqual({ ...resting, more: "1", count: "none" });
    // the keyboard: Tab from the entry reaches its "…", which shows; Enter opens its menu
    await page.mouse.move(1000, 800);
    await entry.focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Aktionen für Kontakt");
    await settled(page);
    expect((await look()).more).toBe("1");
    await page.keyboard.press("Enter");
    await page.locator(".k2-menu").waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await closedMenu(page);
    expect(await deeds(page)).toEqual(["hide:kontakt"]);
    // the entry itself still opens
    await entry.click();
    expect(await deeds(page)).toEqual(["hide:kontakt", "open:kontakt"]);
    expect(await more.isVisible()).toBe(true);
  });
});

// The app builds its whole nav model again on every change (a new count of live mail). Entries keep their elements:
// an open fold stays open, the focus stays where it was, an open menu of an entry stays open.
test("a new model with a new count keeps an open fold open, the focus in place and an entry's menu open", async () => {
  await withPage(async (page) => {
    const more = fold(page, "Mehr");
    await more.click();
    await page.getByRole("button", { name: "Papierkorb" }).waitFor();
    await more.focus();
    await more.evaluate((element) => element.setAttribute("data-before", ""));
    await page.evaluate(() => window.__newMail?.());
    await page.waitForFunction(() => document.querySelector(".k2-ni-row .k2-ni-count")?.textContent === "8");
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-before"))).toBe(true);
    // an entry's menu stays open while the count behind it changes
    await page.getByRole("button", { name: "Aktionen für Kontakt" }).click();
    await page.locator(".k2-menu").waitFor();
    await page.evaluate(() => window.__newMail?.());
    await page.waitForFunction(() => document.querySelector(".k2-ni-row .k2-ni-count")?.textContent === "9");
    expect(await page.locator(".k2-menu").count()).toBe(1);
    expect(await page.getByRole("button", { name: "Aktionen für Kontakt" }).getAttribute("aria-expanded")).toBe("true");
  });
});

test("after a click on the entry the '…' gives way again when the pointer leaves; the keyboard's focus shows it", async () => {
  await withPage(async (page) => {
    const look = () =>
      page.evaluate(() => {
        const row = document.querySelector(".k2-ni-row")!;
        return {
          more: getComputedStyle(row.querySelector(":scope > .k2-btn")!).opacity,
          count: getComputedStyle(row.querySelector(".k2-ni-count")!).display !== "none",
        };
      });
    await page.getByRole("button", { name: /^Kontakt/ }).click();
    await page.mouse.move(1000, 800);
    await settled(page);
    expect(await look()).toEqual({ more: "0", count: true });
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Aktionen für Kontakt");
    expect(await look()).toEqual({ more: "1", count: false });
  });
});

test("a closed fold that holds the open entry carries the open entry's tint", async () => {
  await withPage(async (page) => {
    const bills = fold(page, "Rechnungen");
    expect(await bills.getAttribute("aria-expanded")).toBe("true");
    expect(await bills.getAttribute("aria-controls")).toBeTruthy();
    const tint = () => bills.evaluate((element) => getComputedStyle(element).backgroundColor);
    const open = await tint();
    await bills.click();
    await page.getByRole("button", { name: "Bezahlt" }).waitFor({ state: "hidden" });
    await settled(page);
    // it still names the group it shows, which stays there hidden
    expect(await bills.getAttribute("aria-controls")).toBeTruthy();
    const current = await page.evaluate(() => {
      const probe = document.createElement("a");
      probe.className = "k2-ni";
      probe.setAttribute("aria-current", "page");
      document.querySelector(".k2-nav")!.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    });
    expect(await tint()).toBe(current);
    expect(await tint()).not.toBe(open);
  });
});

// Assistant (W7): an entry whose work is running (a chat that answers, a sync) had no state but the dots ok, warn and
// bad. A running entry turns a small spinner in the dot's place, of the dot's width, and says "Läuft".
test("an entry that runs turns a spinner in the place of its dot and says so", async () => {
  expect(markup).toMatch(/role="img"[^>]*aria-label="Läuft"|aria-label="Läuft"[^>]*role="img"/);
  await withPage(async (page) => {
    const entry = page.getByRole("button", { name: "Lieferanten Läuft" });
    await entry.waitFor();
    const mark = await entry.evaluate((element) => {
      const running = element.querySelector(".k2-ni-running")!;
      const dot = document.querySelector(".k2-ni .k2-dot[data-status]")!;
      const turning = running.querySelector(".k2-icon")!;
      return {
        width: Math.round(running.getBoundingClientRect().width),
        dot: Math.round(dot.getBoundingClientRect().width),
        turns: getComputedStyle(turning).animationName,
      };
    });
    expect(mark.width).toBe(mark.dot);
    expect(mark.turns).toBe("k2-spin");
    // something new is a signal and stays green, unlike an OK state on its own
    const colours = await page
      .locator('.k2-ni .k2-dot[data-status="new"]')
      .first()
      .evaluate((dot) => {
        const probe = document.createElement("span");
        probe.style.background = "var(--k2-ok-dot)";
        dot.parentElement!.append(probe);
        const green = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return [getComputedStyle(dot).backgroundColor, green];
      });
    expect(colours[0]).toBe(colours[1]);
  });
});

test("an entry whose words alone do not say what it shows is named by its spoken label, which starts with its words (axe)", async () => {
  expect(markup).toMatch(/aria-label="12 weitere Postfächer"/);
  await withPage(async (page) => {
    const more = page.getByRole("button", { name: "12 weitere Postfächer", exact: true });
    expect(await more.textContent()).toBe("12 weitere");
    await more.click();
    expect(await deeds(page)).toEqual(["more-mailboxes"]);
    await page.addScriptTag({ content: axeSource });
    const found = await page.evaluate(async () => {
      const result = await window.axe!.run(".k2-nav", {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] },
        // the visible words are part of the spoken name (WCAG 2.5.3)
        rules: { "label-content-name-mismatch": { enabled: true } },
      });
      return result.violations.map((one) => one.id);
    });
    expect(found).toEqual([]);
  });
});
