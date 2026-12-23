import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

declare global {
  interface Window {
    /** The demo's ways to give its sidebar a search field and its fold another name. */
    __railSearch?: (shown: boolean) => void;
    __railRename?: (name: string) => void;
    /** … and to let it narrow, or not. */
    __railOn?: (on: boolean) => void;
    __railPrimary?: (shown: boolean) => void;
  }
}

// The rail (Valentin 02.12.: the sidebar never disappears): a sidebar whose app opts in (`Workspace collapsible`) narrows
// to 56 px with a 44 px cell per place. A symbol is named for everyone, shows its name beside it under the pointer and
// with the keyboard's focus, marks a count instead of cutting it, and a fold opens as a menu to the side. Runs in Chromium
// and in WebKit.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-nav-rail"), serverMarkup("../v2-nav-rail"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const SEAM = ".k2-ws-side + .k2-seam > .k2-grip";
const width = (page: Page, px: number) =>
  page.waitForFunction((px) => Math.round(document.querySelector(".k2-ws-side")!.getBoundingClientRect().width) === px, px);

const withPage = async (
  run: (page: Page) => Promise<void>,
  options: { width?: number; dir?: "rtl"; worst?: boolean; style?: string; open?: boolean } = {},
) => {
  const page = await browser.newPage({ viewport: { width: options.width ?? 1440, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://k2-nav-rail.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de" dir="${options.dir ?? "ltr"}"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss} ${options.style ?? ""}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
        });
      return route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto(`http://k2-nav-rail.test/${options.worst ? "?worst" : ""}`);
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await settled(page);
    if (!options.open) {
      await page.locator(SEAM).focus();
      await page.keyboard.press("Enter");
      await width(page, 56);
      // its hints are there with it
      await page.locator(".k2-tip").first().waitFor({ state: "attached" });
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The hint beside a symbol. */
const hint = (page: Page) => page.locator(".k2-tip:not([hidden])");

test("the rail: 44 px cells in a column of 56 px, the app's mark, then the main action, the search, the places and the foot", async () => {
  await withPage(async (page) => {
    const cells = await page.evaluate(() => {
      const side = document.querySelector(".k2-ws-side")!.getBoundingClientRect();
      const name = (cell: Element) => cell.getAttribute("aria-label") ?? cell.querySelector(".k2-ni-name")?.textContent ?? "";
      return [...document.querySelectorAll(".k2-ws-side :is(.k2-nav-title > .k2-icon, .k2-btn, .k2-ni)")]
        .map((cell) => ({ name: name(cell), box: cell.getBoundingClientRect(), mark: cell.matches(".k2-nav-title > .k2-icon") }))
        .filter((cell) => cell.box.width > 0)
        .sort((a, b) => a.box.top - b.box.top)
        .map(({ name, box, mark }) => ({
          name: mark ? "(mark)" : name,
          size: [Math.round(box.width), Math.round(box.height)].join("x"),
          centred: Math.abs(box.left + box.width / 2 - (side.left + side.width / 2)) <= 1,
        }));
    });
    expect(cells.map((cell) => cell.name)).toEqual([
      "(mark)",
      "Neue Rechnung",
      "Im Auftrag suchen",
      "Kunden",
      "Nachrichten",
      "Klärfälle",
      "Alle Belege",
      "Rechnungsausgang",
      "Rechnungseingang, 3",
      "Fälligkeiten",
      "Konten",
      "Offene Posten",
      "Einstellungen",
    ]);
    expect(cells.map((cell) => cell.size)).toEqual(["24x24", ...cells.slice(1).map(() => "44x44")]);
    expect(cells.every((cell) => cell.centred)).toBe(true);
    // the fold that holds the open place carries the app's tint
    const tint = await page
      .locator(".k2-nav-rail[data-holds-current] > .k2-btn")
      .evaluate((cell) => getComputedStyle(cell).backgroundColor);
    expect(tint).not.toBe("rgba(0, 0, 0, 0)");
    // the quiet line under a fold's name has no room here
    await page.locator(".k2-ni-hint").first().waitFor({ state: "hidden" });
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("a hint changes nothing of its symbol but the browser's own title: a link stays a link", async () => {
  await withPage(async (page) => {
    expect(await page.getByRole("link", { name: /^Kunden/ }).getAttribute("type")).toBeNull();
    // one hint, never the browser's own beside it
    expect(await page.locator(".k2-ws-side .k2-ni[title]").count()).toBe(0);
  });
});

test("a count is a mark of 6 px, not a number; it stays in the symbol's name, and a state stands in its place", async () => {
  await withPage(async (page) => {
    const messages = page.getByRole("link", { name: /^Nachrichten\s*7$/ });
    expect(await messages.count()).toBe(1);
    expect(
      await messages.evaluate((entry) => {
        const mark = getComputedStyle(entry, "::after");
        return [Number.parseFloat(mark.width), Number.parseFloat(mark.height)];
      }),
    ).toEqual([6, 6]);
    const state = page.getByRole("link", { name: /Klärfälle/ });
    expect(await state.locator(".k2-dot").count()).toBe(1);
    expect(await state.evaluate((entry) => getComputedStyle(entry, "::after").content)).toBe("none");
  });
});

test("a symbol shows its name and count beside it, under the pointer and with the keyboard's focus; the open sidebar does not", async () => {
  await withPage(async (page) => {
    const messages = page.getByRole("link", { name: /^Nachrichten/ });
    await messages.hover();
    await hint(page)
      .filter({ hasText: /^Nachrichten · 7$/ })
      .waitFor({ state: "visible" });
    const [tip, cell] = await Promise.all([hint(page).boundingBox(), messages.boundingBox()]);
    expect(tip!.x).toBeGreaterThanOrEqual(cell!.x + cell!.width);
    await page.mouse.move(900, 600);
    await hint(page).waitFor({ state: "hidden" });
    // the keyboard: from the main action to the first place
    await page.getByRole("button", { name: "Neue Rechnung" }).first().focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await hint(page).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await hint(page).waitFor({ state: "hidden" });
    // opened again, the sidebar says its names itself, and its symbols name themselves in the page's shared tip
    await page.locator(SEAM).focus();
    await page.keyboard.press("Enter");
    await width(page, 248);
    await page.locator('.k2-nav-primary > .k2-btn[data-k2-tip][aria-label="Im Auftrag suchen"]').waitFor({ state: "attached" });
    await messages.hover();
    await settled(page);
    await hint(page).waitFor({ state: "hidden" });
  });
});

for (const dir of [undefined, "rtl"] as const)
  test(`a fold opens as a menu beside its symbol with its entries, by pointer and by keyboard, and Escape gives the focus back${dir ? " (right to left)" : ""}`, async () => {
    await withPage(
      async (page) => {
        const fold = page.getByRole("button", { name: "Rechnungsausgang" });
        await fold.click();
        const menu = page.getByRole("menu");
        await menu.waitFor({ state: "visible" });
        const [box, side] = await Promise.all([menu.boundingBox(), page.locator(".k2-ws-side").boundingBox()]);
        if (dir) expect(box!.x + box!.width).toBeLessThanOrEqual(side!.x + 8);
        else expect(box!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 8);
        expect(await menu.locator(".k2-mi").allInnerTexts()).toHaveLength(4);
        expect(await menu.getByText("Wir bekommen", { exact: true }).count()).toBe(1);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        expect(await fold.evaluate((button) => button === document.activeElement)).toBe(true);
        await page.keyboard.press("Enter");
        await menu.waitFor({ state: "visible" });
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => location.hash === "#zahlen" || location.hash === "#bekommen");
      },
      dir ? { dir } : {},
    );
  });

test("an open menu of the rail closes as the sidebar opens, and the focus goes to the seam", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Rechnungsausgang" }).click();
    await page.getByRole("menu").waitFor({ state: "visible" });
    await page.keyboard.press("Control+Alt+KeyS");
    await width(page, 248);
    await page.getByRole("menu").waitFor({ state: "detached" });
    await settled(page);
    expect(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), SEAM)).toBe(true);
  });
});

test("where the columns leave the sidebar no more room, the rail stands in place of the drawer", async () => {
  await withPage(
    async (page) => {
      await width(page, 56);
      await page.locator(".k2-ws-toggle").waitFor({ state: "hidden" });
      await page.locator(SEAM).waitFor({ state: "hidden" });
      await page.getByRole("link", { name: /^Kunden/ }).waitFor({ state: "visible" });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    },
    { width: 1024, style: "#root { right: 424px; }", open: true },
  );
});

test("names that never fit and four-digit counts change nothing in the rail", async () => {
  await withPage(
    async (page) => {
      const cut = await page.$$eval(".k2-ws-side .k2-nav, .k2-ws-side .k2-nav-groups", (parts) =>
        parts.filter((part) => part.scrollWidth > part.clientWidth).map((part) => part.className),
      );
      expect(cut).toEqual([]);
      await page.getByRole("link", { name: /^Nachrichten mit/ }).hover();
      await hint(page).filter({ hasText: "7.234" }).waitFor({ state: "visible" });
      // the menu's heading keeps its one line
      await page.getByRole("button", { name: /^Rechnungsausgang/ }).click();
      const heading = page.locator(".k2-menu .k2-mh");
      await heading.waitFor({ state: "visible" });
      const [menu, head] = await Promise.all([page.getByRole("menu").boundingBox(), heading.boundingBox()]);
      expect(Math.round(head!.height)).toBe(28);
      expect(head!.y).toBeGreaterThanOrEqual(menu!.y);
    },
    { worst: true },
  );
});

test("the phone shows neither the sidebar nor its rail", async () => {
  await withPage(
    async (page) => {
      expect(await page.$$eval(".k2-ws-side .k2-ni", (items) => items.filter((item) => item.getClientRects().length > 0).length)).toBe(0);
    },
    { width: 390, open: true },
  );
});

test("a Nav that gets something without a symbol is the open sidebar again, and the rail once it is gone", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__railSearch?.(true));
    await width(page, 248);
    expect(await page.locator(".k2-ws").getAttribute("data-collapsed")).toBeNull();
    await page.getByRole("searchbox", { name: "Suchen" }).waitFor({ state: "visible" });
    await page.evaluate(() => window.__railSearch?.(false));
    await width(page, 56);
  });
});

test("a symbol that gets another name shows only its hint, and the open sidebar shows the latest name", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__railRename?.("Ausgang"));
    const fold = page.locator(".k2-nav-rail > .k2-btn").first();
    await page.waitForFunction(() => document.querySelector(".k2-nav-rail > .k2-btn")?.getAttribute("aria-label") === "Ausgang");
    await settled(page);
    expect(await fold.getAttribute("title")).toBeNull();
    await page.keyboard.press("Control+Alt+KeyS");
    await width(page, 248);
    await page.locator('.k2-nav-rail > .k2-btn[aria-label="Ausgang"]').waitFor({ state: "attached" });
    // renamed and opened in one task: the latest name counts as well
    await page.keyboard.press("Control+Alt+KeyS");
    await width(page, 56);
    await settled(page);
    await page.evaluate(() => {
      window.__railRename?.("Rechnungen");
      document.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    });
    await width(page, 248);
    await settled(page);
    expect(await fold.getAttribute("aria-label")).toBe("Rechnungen");
    expect(await fold.getAttribute("title")).toBeNull();
  });
});

test("more room for a narrow workspace closes the rail's menu; less room hands the focus of a fold on", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("button", { name: "Rechnungsausgang" }).click();
      await page.getByRole("menu").waitFor({ state: "visible" });
      await page.addStyleTag({ content: "#root { right: 0 !important; }" });
      await width(page, 248);
      await page.getByRole("menu").waitFor({ state: "detached" });
      await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), SEAM);
      // a fold of the open sidebar has the focus as the room goes: the rail hides it, and its seam is away
      await page.locator(".k2-ni[data-fold]").first().focus();
      await page.addStyleTag({ content: "#root { right: 424px !important; }" });
      await width(page, 56);
      await page.waitForFunction(() => {
        const now = document.activeElement;
        return now?.closest(".k2-ws-side") !== null && (now?.getClientRects().length ?? 0) > 0;
      });
    },
    { width: 1024, style: "#root { right: 424px; }", open: true },
  );
});

test("less room takes the seam away with its focus: a place of the rail takes it", async () => {
  await withPage(
    async (page) => {
      await page.locator(SEAM).focus();
      await page.addStyleTag({ content: "#root { right: 424px !important; }" });
      await width(page, 56);
      await page.waitForFunction(() => {
        const now = document.activeElement;
        return now?.closest(".k2-ws-side") !== null && (now?.getClientRects().length ?? 0) > 0;
      });
    },
    { width: 1024, open: true },
  );
});

test("a focus that came before the sidebar could narrow is handed on as well", async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__railOn?.(false));
      await page.locator(".k2-ws:not([data-collapsible])").waitFor({ state: "attached" });
      await page.locator(".k2-ni[data-fold]").first().focus();
      await page.evaluate(() => window.__railOn?.(true));
      await page.locator(".k2-ws[data-collapsible]").waitFor({ state: "attached" });
      await settled(page);
      await page.keyboard.press("Control+Alt+KeyS");
      await width(page, 56);
      await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), SEAM);
    },
    { open: true },
  );
});

test("the room that goes as the frame attaches takes no focus with it", async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__railOn?.(false));
      await page.locator(".k2-ws:not([data-collapsible])").waitFor({ state: "attached" });
      await page.locator(SEAM).focus();
      // attached anew and narrowed in one task, before the frame has seen its width
      await page.evaluate(() => {
        window.__railOn?.(true);
        document.getElementById("root")!.style.right = "424px";
      });
      await width(page, 56);
      await page.waitForFunction(() => {
        const now = document.activeElement;
        return now?.closest(".k2-ws-side") !== null && (now?.getClientRects().length ?? 0) > 0;
      });
    },
    { width: 1024, open: true },
  );
});

test("the open page in a fold's menu is a link with its own mark: choosing it goes there and closes the menu", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Rechnungsausgang" }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ state: "visible" });
    const open = menu.locator(".k2-mi", { hasText: "Wir bekommen" });
    expect(await open.evaluate((entry) => [entry.localName, entry.getAttribute("href"), entry.getAttribute("aria-current")])).toEqual([
      "a",
      "#bekommen",
      "page",
    ]);
    expect(await menu.locator("[aria-current]").count()).toBe(1);
    await open.click();
    await page.waitForFunction(() => location.hash === "#bekommen");
    await menu.waitFor({ state: "detached" });
  });
});

test("without a main action the other actions keep their order, for the eye and for Tab", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__railPrimary?.(false));
    const deeds = page.locator(".k2-nav-primary > .k2-btn");
    await deeds.nth(1).waitFor({ state: "visible" });
    const seen = await deeds.evaluateAll((buttons) =>
      buttons.map((button) => [button.getAttribute("aria-label"), button.getBoundingClientRect().top] as const),
    );
    expect(seen.map(([name]) => name)).toEqual(["Im Auftrag suchen", "Hilfe"]);
    expect(seen[0]![1]).toBeLessThan(seen[1]![1]);
  });
});

for (const host of [true, false])
  test(`the phone takes the rail with the focus it held: ${host ? "the host's way to the places" : "the workspace's menu button"} has it then`, async () => {
    await withPage(async (page) => {
      await page.evaluate((host) => {
        if (!host) return;
        // the host has a phone bar of its own, as Cloud's layout says
        document.body.dataset.k2HostNavigation = "";
        const button = document.createElement("button");
        button.className = "host-menu";
        button.textContent = "Auftrag";
        button.style.cssText = "position: fixed; left: 8px; top: 8px";
        const mark = document.createElement("span");
        mark.hidden = true;
        mark.dataset.k2WorkspaceLayout = "";
        mark.dataset.navigation = ".host-menu";
        document.body.append(button, mark);
      }, host);
      const fold = page.getByRole("button", { name: "Rechnungsausgang" });
      await fold.click();
      await page.getByRole("menu").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await settled(page);
      expect(await fold.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction((way) => document.activeElement?.matches(way) === true, host ? ".host-menu" : ".k2-ws-toggle");
    });
  });

test("an ordinary menu keeps its heading as it was, however long: only the rail's menu is one line", async () => {
  await withPage(
    async (page) => {
      await page.locator(".k2-ni-row").hover();
      await page.locator(".k2-ni-row > .k2-btn").click();
      const heading = page.locator(".k2-menu .k2-mh");
      await heading.waitFor({ state: "visible" });
      expect(
        await heading.evaluate((element) => {
          const style = getComputedStyle(element);
          return [style.display, style.whiteSpace, style.textOverflow];
        }),
      ).toEqual(["flex", "normal", "clip"]);
    },
    { open: true },
  );
});
