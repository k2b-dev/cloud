import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

declare global {
  interface Window {
    /** The demo's way to put another row in the place of the sidebar's one. */
    __navReplaceRow?: () => void;
  }
}

// The compact sidebar (Valentin 01.12.): the numbers an approved mockup's sidebar measures, as the defaults of every
// `Nav`. Entries 32 px high and 2 px apart (34 px pitch), 8 px from the column's edges, a 16 px symbol 10 px in and
// 10 px before the words (they start 36 px into the entry), each level 16 px further in, counts in the entry's own
// size, a group's label with 14 px of air above and 6 px below its words, the first one 4 px under the head, and the
// app's mark 24 px. A coarse pointer keeps 4 px between entries; the phone shows the platform's menu, not the Nav.
// Nothing moves between the server's markup and the island. Runs in Chromium and in WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
let headless: { bundle: string; markup: string };
beforeAll(async () => {
  const [headlessBundle, headlessMarkup] = await Promise.all([demoBundle("../v2-nav-headless"), serverMarkup("../v2-nav-headless")]);
  headless = { bundle: headlessBundle, markup: headlessMarkup };
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-nav-compact"), serverMarkup("../v2-nav-compact"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Every box of the sidebar, rounded, to compare the server's markup with the island's render. */
const boxes = (page: Page) =>
  page.$$eval(".k2-ws-side *", (parts) =>
    parts.map((part) => {
      const box = part.getBoundingClientRect();
      return `${part.tagName}.${[...part.classList].join(" ")} ${[box.x, box.y, box.width, box.height].map((n) => Math.round(n * 10) / 10).join(",")}`;
    }),
  );

const withPage = async (
  run: (page: Page, before: string[]) => Promise<void>,
  options: { width?: number; touch?: boolean; head?: false; dir?: "rtl" } = {},
) => {
  const { width = 1440, touch = false, dir = "ltr" } = options;
  const demo = options.head === false ? headless : { bundle, markup };
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://k2-nav-compact.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${demo.markup}</div></body></html>`,
        });
      return route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) });
    });
    await page.goto("http://k2-nav-compact.test/");
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await settled(page);
    const before = await boxes(page);
    await page.addScriptTag({ content: demo.bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page, before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The numbers of the sidebar, measured as the mockup was. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const side = document.querySelector(".k2-ws-side")!.getBoundingClientRect();
    const entry = (name: string) =>
      [...document.querySelectorAll<HTMLElement>(".k2-ni")].find((item) => item.querySelector(".k2-ni-name")?.textContent === name)!;
    const box = (element: Element) => element.getBoundingClientRect();
    const font = (element: Element) => {
      const style = getComputedStyle(element);
      return `${style.fontWeight} ${style.fontSize}/${style.lineHeight}`;
    };
    const row = (name: string) => {
      const item = entry(name);
      const at = box(item);
      const icon = box(item.querySelector(":scope > .k2-icon")!);
      const words = box(item.querySelector(".k2-ni-name")!);
      return {
        top: at.top,
        height: at.height,
        inset: [Math.round(at.left - side.left), Math.round(side.right - at.right)],
        icon: [Math.round(icon.left - at.left), Math.round(icon.width)],
        words: Math.round(words.left - at.left),
        font: font(item.querySelector(".k2-ni-name")!),
      };
    };
    const label = (text: string) => {
      const found = [...document.querySelectorAll(".k2-nav-label")].find((each) => each.textContent === text)!;
      const style = getComputedStyle(found);
      const at = box(found);
      return {
        top: at.top + Number.parseFloat(style.paddingTop),
        bottom: at.bottom - Number.parseFloat(style.paddingBottom),
        left: Math.round(at.left + Number.parseFloat(style.paddingLeft) - side.left),
        font: font(found),
      };
    };
    const title = document.querySelector(".k2-nav-title")!;
    const mark = box(title.querySelector(":scope > .k2-icon")!);
    // the last of the name's buttons ends 12 px from the column's edge
    const search = box([...title.querySelectorAll(".k2-btn")].at(-1)!);
    const count = entry("Nachrichten").querySelector(".k2-ni-count")!;
    const fold = entry("Rechnungsausgang");
    return {
      side: Math.round(side.width),
      head: Math.round(box(title).height),
      mark: [
        Math.round(mark.width),
        Math.round(mark.left - side.left),
        getComputedStyle(title.querySelector(":scope > .k2-icon")!).fontSize,
      ],
      search: [Math.round(search.width), Math.round(side.right - search.right)],
      kunden: row("Kunden"),
      nachrichten: row("Nachrichten"),
      klaerfaelle: row("Klärfälle"),
      alle: row("Alle Belege"),
      fold: { top: box(fold).top, height: Math.round(box(fold).height), hint: font(fold.querySelector(".k2-ni-hint")!) },
      nested: row("Wir bekommen"),
      count: [font(count), Math.round(box(entry("Nachrichten")).right - box(count).right)],
      first: label("Kunden"),
      second: label("Rechnungen"),
      titleBottom: box(title).bottom,
      iconColor: getComputedStyle(entry("Kunden").querySelector(":scope > .k2-icon")!).color,
      muted: getComputedStyle(document.body).getPropertyValue("--k2-muted").trim(),
    };
  });

const hex = (rgb: string) =>
  `#${(rgb.match(/\d+/g) ?? [])
    .slice(0, 3)
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("")}`;

for (const width of [1440, 1024])
  test(`${width} px: the sidebar has the mockup's numbers`, async () => {
    await withPage(
      async (page) => {
        // at 1024 the demo's workspace still holds its sidebar as a column (one pane beside it)
        const m = await measure(page);
        expect(m.side).toBe(248);
        expect(m.head).toBe(56);
        expect(m.mark).toEqual([24, 16, "14px"]);
        expect(m.search).toEqual([36, 12]);
        // entries: 32 high, 2 apart, 8 from the edges, symbol 16 at 10, words at 36, the row font
        for (const row of [m.kunden, m.nachrichten, m.klaerfaelle, m.alle]) {
          expect(row.height).toBe(32);
          expect(row.inset).toEqual([8, 8]);
          expect(row.icon).toEqual([10, 16]);
          expect(row.words).toBe(36);
          expect(row.font).toBe("400 13px/20px");
        }
        expect(m.nachrichten.top - m.kunden.top).toBe(34);
        expect(m.klaerfaelle.top - m.nachrichten.top).toBe(34);
        // the open entry, one level in: 16 px further in, in its weight
        expect(m.nested.icon[0]).toBe(26);
        expect(m.nested.words).toBe(52);
        expect(m.nested.font).toBe("500 13px/20px");
        // a fold with its quiet line: 6 + 20 + 16 + 6, the line in the meta style
        expect(m.fold.height).toBe(48);
        expect(m.fold.hint).toBe("400 12px/16px");
        expect(m.fold.top - m.alle.top).toBe(34);
        // counts in the entry's own size, 10 px from its end
        expect(m.count).toEqual(["400 13px/20px", 10]);
        // group labels: the first 4 px under the head; 14 px above a label's words, 6 below, 18 px in
        expect(m.first.top - m.titleBottom).toBe(4);
        expect(m.second.top - (m.klaerfaelle.top + 32)).toBe(14);
        expect(m.alle.top - m.second.bottom).toBe(6);
        expect(m.kunden.top - m.first.bottom).toBe(6);
        expect(m.first.left).toBe(18);
        expect(m.first.font).toBe("400 12px/16px");
        // the symbols in the muted ink
        expect(hex(m.iconColor)).toBe(m.muted.toLowerCase());
      },
      { width },
    );
  });

test("nothing in the sidebar moves between the server's markup and the island", async () => {
  await withPage(async (page, before) => {
    expect(await boxes(page)).toEqual(before);
  });
});

test("a coarse pointer keeps 4 px between entries, at the same height", async () => {
  await withPage(
    async (page) => {
      const coarse = await page.evaluate(() => matchMedia("(any-pointer: coarse)").matches);
      const pitch = await page.evaluate(() => {
        const [a, b] = [...document.querySelectorAll(".k2-nav-groups > .k2-ni")].map((item) => item.getBoundingClientRect());
        return { pitch: Math.round(b!.top - a!.top), height: Math.round(a!.height) };
      });
      expect(coarse).toBe(true);
      expect(pitch).toEqual({ pitch: 36, height: 32 });
    },
    { touch: true },
  );
});

test("390 px: the phone shows no sidebar entry; the platform's menu holds them", async () => {
  await withPage(
    async (page) => {
      const shown = await page.$$eval(".k2-ni", (items) => items.filter((item) => item.getClientRects().length > 0).length);
      expect(shown).toBe(0);
    },
    { width: 390, touch: true },
  );
});

/** The head's start: the drawer's button, the sidebar's main action and where the head's words begin. */
const headStart = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector(".k2-ws-main")!.getBoundingClientRect();
    const shown = (element: Element | null) => (element && element.getClientRects().length > 0 ? element.getBoundingClientRect() : null);
    const toggle = shown(document.querySelector(".k2-ws-toggle"));
    const primary = shown(document.querySelector(".k2-ws-deeds"));
    const words = document.querySelector(".k2-ws-main > [data-slot='head'] .k2-bar-start")!.getBoundingClientRect();
    const head = document.querySelector(".k2-ws-main > [data-slot='head'] .k2-bar")!.getBoundingClientRect();
    const at = (r: DOMRect | null) =>
      r && {
        left: Math.round(r.left - main.left),
        right: Math.round(r.right - main.left),
        middle: Math.round(r.top + r.height / 2 - head.top),
      };
    return {
      toggle: at(toggle),
      primary: at(primary),
      names: [...document.querySelectorAll(".k2-ws-deeds .k2-btn")].map((button) => button.getAttribute("aria-label")),
      words: Math.round(words.left - main.left),
      headMiddle: Math.round(head.height / 2),
    };
  });

test("the sidebar's main action and search stand at the start of the head only while the sidebar does not", async () => {
  // open: the action stands in the sidebar's name row only
  await withPage(async (page) => {
    expect(await headStart(page)).toMatchObject({ toggle: null, primary: null, words: 20 });
    // collapsed by its seam: "+" then the search at the start of the head, the first icon on the text edge, the words
    // past them
    await page.locator(".k2-ws-side + .k2-seam > .k2-grip").focus();
    await page.keyboard.press("Enter");
    await page.locator(".k2-ws-side").waitFor({ state: "hidden" });
    await settled(page);
    const shut = await headStart(page);
    expect(shut.toggle).toBeNull();
    expect(shut.primary).toEqual({ left: 10, right: 86, middle: shut.headMiddle });
    expect(shut.names).toEqual(["Neue Rechnung", "Im Auftrag suchen"]);
    expect(shut.words).toBe(94);
    // the only way back, the seam at the start, says what it does under the pointer, and shows its line and grip
    const seam = page.locator(".k2-ws-side + .k2-seam > .k2-grip");
    expect(await seam.getAttribute("title")).toBe("Seitenleiste – ziehen oder Eingabe zum Ausklappen");
    // the pointer along the card's start edge, where the seam's strip lies over the column
    const card = await page.locator(".k2-ws").boundingBox();
    if (!card) throw new Error("no workspace");
    await page.mouse.move(card.x + 5, card.y + 300);
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".k2-ws-side + .k2-seam > .k2-grip")!).opacity === "1");
  });
  // a drawer (the app's area narrower than the sidebar beside its column): beside the drawer's button, 4 px after it
  await withPage(
    async (page) => {
      await page.addStyleTag({ content: "#root { right: 400px; }" });
      await page.locator(".k2-ws-toggle").waitFor({ state: "visible" });
      await settled(page);
      const drawer = await headStart(page);
      expect(drawer.toggle).toEqual({ left: 10, right: 46, middle: drawer.headMiddle });
      expect(drawer.primary).toEqual({ left: 50, right: 126, middle: drawer.headMiddle });
      expect(drawer.words).toBe(134);
    },
    { width: 1024 },
  );
  // the phone floats the Workspace's primary instead
  await withPage(
    async (page) => {
      await page.locator(".k2-fab").waitFor({ state: "visible" });
      expect((await headStart(page)).primary).toBeNull();
    },
    { width: 390, touch: true },
  );
});

/** Shuts the sidebar by its seam. */
const shut = async (page: Page) => {
  await page.locator(".k2-ws-side + .k2-seam > .k2-grip").focus();
  await page.keyboard.press("Enter");
  await page.locator(".k2-ws-side").waitFor({ state: "hidden" });
  await settled(page);
};
/** A narrow app area beside a panel: the sidebar is a drawer, though the window is a wide one. */
const drawer = async (page: Page) => {
  await page.addStyleTag({ content: "#root { inset-inline-end: 400px; }" });
  await page.locator(".k2-ws-toggle").waitFor({ state: "visible" });
  await settled(page);
};

test("the head's create and search call through, collapsed and as a drawer", async () => {
  await withPage(async (page) => {
    await shut(page);
    await page.locator(".k2-ws-deeds").getByRole("button", { name: "Neue Rechnung" }).click();
    await page.locator(".k2-ws-deeds").getByRole("button", { name: "Im Auftrag suchen" }).click();
    expect(await page.evaluate(() => window.__navDeeds)).toEqual(["create", "search"]);
  });
  await withPage(
    async (page) => {
      await drawer(page);
      await page.locator(".k2-ws-deeds").getByRole("button", { name: "Im Auftrag suchen" }).click();
      await page.locator(".k2-ws-deeds").getByRole("button", { name: "Neue Rechnung" }).click();
      expect(await page.evaluate(() => window.__navDeeds)).toEqual(["search", "create"]);
    },
    { width: 1024 },
  );
});

/** The row of buttons a workspace without a head draws above its first column. */
const ownRow = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector(".k2-ws-main")!.getBoundingClientRect();
    const at = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element || element.getClientRects().length === 0) return null;
      const box = element.getBoundingClientRect();
      return { top: Math.round(box.top - main.top), left: Math.round(box.left - main.left), height: Math.round(box.height) };
    };
    return { toggle: at(".k2-ws-toggle"), deeds: at(".k2-ws-deeds"), column: at(".k2-ws-main > .k2-pane") };
  });

test("without a head the buttons share one row of a head's height, and no row stands while the sidebar does", async () => {
  await withPage(
    async (page) => {
      expect(await ownRow(page)).toMatchObject({ toggle: null, deeds: null, column: { top: 0 } });
      await shut(page);
      expect(await ownRow(page)).toMatchObject({ toggle: null, deeds: { top: 10, left: 10, height: 36 }, column: { top: 56 } });
    },
    { head: false },
  );
  await withPage(
    async (page) => {
      await drawer(page);
      expect(await ownRow(page)).toMatchObject({
        toggle: { top: 10, left: 10, height: 36 },
        deeds: { top: 10, left: 50, height: 36 },
        column: { top: 56 },
      });
    },
    { head: false, width: 1024 },
  );
  await withPage(
    async (page) => {
      await page.locator(".k2-fab").waitFor({ state: "visible" });
      expect(await ownRow(page)).toMatchObject({ toggle: null, deeds: null, column: { top: 0 } });
    },
    { head: false, width: 390, touch: true },
  );
});

/** The head's start measured from the workspace's start edge, which is its right one in a right-to-left page. */
const fromRight = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector(".k2-ws-main")!.getBoundingClientRect();
    const start = (selector: string) => {
      const element = document.querySelector(selector);
      return !element || element.getClientRects().length === 0 ? null : Math.round(main.right - element.getBoundingClientRect().right);
    };
    return { toggle: start(".k2-ws-toggle"), deeds: start(".k2-ws-deeds"), words: start(".k2-ws-main > [data-slot='head'] .k2-bar-start") };
  });

test("right to left the buttons stand at the head's right, and the words move past them there", async () => {
  await withPage(
    async (page) => {
      await shut(page);
      expect(await fromRight(page)).toEqual({ toggle: null, deeds: 10, words: 94 });
    },
    { dir: "rtl" },
  );
  await withPage(
    async (page) => {
      await drawer(page);
      expect(await fromRight(page)).toEqual({ toggle: 10, deeds: 50, words: 134 });
    },
    { dir: "rtl", width: 1024 },
  );
  // without a head, in a row of their own
  await withPage(
    async (page) => {
      await drawer(page);
      const row = await page.evaluate(() => {
        const main = document.querySelector(".k2-ws-main")!.getBoundingClientRect();
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return [".k2-ws-toggle", ".k2-ws-deeds"].map((each) => Math.round(main.right - box(each).right));
      });
      expect(row).toEqual([10, 50]);
    },
    { dir: "rtl", head: false, width: 1024 },
  );
});

test("a deed of the head that has the focus hands it to the same deed in the sidebar that opens", async () => {
  await withPage(async (page) => {
    const focused = () =>
      page.evaluate(() => [
        document.activeElement?.getAttribute("aria-label"),
        document.activeElement?.closest(".k2-ws-side") ? "sidebar" : document.activeElement?.closest(".k2-ws-deeds") ? "head" : "elsewhere",
      ]);
    for (const name of ["Neue Rechnung", "Im Auftrag suchen"]) {
      await shut(page);
      await page.locator(".k2-ws-deeds").getByRole("button", { name }).focus();
      expect(await focused()).toEqual([name, "head"]);
      await page.keyboard.press("Control+Alt+KeyS");
      await page.locator(".k2-ws-side").waitFor({ state: "visible" });
      expect(await focused()).toEqual([name, "sidebar"]);
    }
  });
});

/** The focused control's name, and where it stands. */
const focusedAt = (page: Page) =>
  page.evaluate(() => [
    document.activeElement?.getAttribute("aria-label"),
    document.activeElement?.closest(".k2-ws-side") ? "sidebar" : document.activeElement?.matches(".k2-grip") ? "seam" : "elsewhere",
  ]);
const openSubmenu = async (page: Page) => {
  await page.getByRole("menuitem", { name: "Weitere" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("menuitem", { name: "Gutschrift" }).waitFor({ state: "visible" });
};

for (const submenu of [false, true]) {
  const which = submenu ? "a submenu" : "a menu";
  test(`${which} of a deed in the head closes as the sidebar opens, and the sidebar's deed takes the focus`, async () => {
    await withPage(
      async (page) => {
        await shut(page);
        await page.locator(".k2-ws-deeds").getByRole("button", { name: "Neue Rechnung" }).click();
        await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
        if (submenu) await openSubmenu(page);
        else await page.getByRole("menuitem", { name: "Rechnung", exact: true }).focus();
        await page.keyboard.press("Control+Alt+KeyS");
        await page.locator(".k2-ws-side").waitFor({ state: "visible" });
        await page.getByRole("menu").first().waitFor({ state: "detached" });
        await settled(page);
        expect(await focusedAt(page)).toEqual(["Neue Rechnung", "sidebar"]);
        // it is a live button: its own menu opens
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
      },
      { head: false },
    );
  });

  test(`${which} of an entry closes as the sidebar shuts, and the seam takes the focus`, async () => {
    await withPage(async (page) => {
      await page.getByRole("button", { name: "Aktionen für Konten" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
      if (submenu) await openSubmenu(page);
      await page.keyboard.press("Control+Alt+KeyS");
      await page.locator(".k2-ws-side").waitFor({ state: "hidden" });
      await page.getByRole("menu").first().waitFor({ state: "detached" });
      await settled(page);
      expect(await focusedAt(page)).toEqual(["Seitenleiste – ziehen oder Eingabe zum Ausklappen", "seam"]);
    });
  });
}

test("while the sidebar stands, its deeds are the only ones: none in the head's markup, one button for a screen reader", async () => {
  expect(markup).not.toContain('class="k2-ws-deeds"');
  expect(markup.match(/aria-label="Neue Rechnung"/g)).toHaveLength(1);
  const once = async (page: Page) => {
    for (const name of ["Neue Rechnung", "Im Auftrag suchen"]) expect(await page.getByRole("button", { name }).count()).toBe(1);
  };
  await withPage(async (page) => {
    expect(await page.locator(".k2-ws-deeds").count()).toBe(0);
    await once(page);
    await shut(page);
    await once(page);
    await page.keyboard.press("Control+Alt+KeyS");
    await page.locator(".k2-ws-deeds").waitFor({ state: "detached" });
    await once(page);
  });
});

test("a drawer's deeds come with the island into the room the server's head already keeps: nothing else moves", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 } });
  page.setDefaultTimeout(2000);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss} #root { right: 400px; }</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.locator(".k2-ws-toggle").waitFor({ state: "visible" });
    await settled(page);
    const places = () =>
      page.$$eval(".k2-ws-main *", (parts) =>
        parts
          .filter((part) => !part.closest(".k2-ws-deeds, [data-k2-ws-live]"))
          .map((part) => {
            const box = part.getBoundingClientRect();
            return `${part.tagName}.${[...part.classList].join(" ")} ${[box.x, box.y, box.width, box.height].map(Math.round).join(",")}`;
          }),
      );
    const before = await places();
    expect(await page.locator(".k2-ws-deeds").count()).toBe(0);
    await page.addScriptTag({ content: bundle });
    await page.locator(".k2-ws-deeds").waitFor({ state: "visible" });
    await settled(page);
    expect(await places()).toEqual(before);
  } finally {
    await page.close();
  }
});

for (const open of [false, true])
  test(`a drawer that becomes a column hands ${open ? "its open deed's menu" : "its deed's focus"} to the same deed in the sidebar`, async () => {
    await withPage(
      async (page) => {
        await drawer(page);
        const deed = page.locator(".k2-ws-deeds").getByRole("button", { name: "Neue Rechnung" });
        await deed.focus();
        if (open) {
          await page.keyboard.press("Enter");
          await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
        }
        // the panel beside the app's area closes: its room is the workspace's again
        await page.addStyleTag({ content: "#root { inset-inline-end: 0 !important; }" });
        await page.locator(".k2-ws-deeds").waitFor({ state: "detached" });
        await page.locator(".k2-ws-side").waitFor({ state: "visible" });
        if (open) await page.getByRole("menu").first().waitFor({ state: "detached" });
        await settled(page);
        expect(await focusedAt(page)).toEqual(["Neue Rechnung", "sidebar"]);
      },
      { width: 1024, head: false },
    );
  });

for (const menu of ["closed", "open", "open while another row takes its place"] as const)
  test(`a row of the sidebar whose own menu is ${menu}: the focus ${menu !== "closed" ? "goes to the seam" : "stays in the page"} as the sidebar shuts`, async () => {
    await withPage(
      async (page) => {
        const row = page.locator(".k2-nav-list .k2-row");
        if (menu !== "closed") {
          await row.click({ button: "right" });
          await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
          await page.getByRole("menuitem", { name: "Rechnung", exact: true }).focus();
          if (menu !== "open") {
            await page.evaluate(() => window.__navReplaceRow?.());
            await page.getByText("Küchenfront Nussbaum").waitFor({ state: "visible" });
          }
        } else {
          // it was open once, and is closed
          await row.click({ button: "right" });
          await page.getByRole("menuitem", { name: "Rechnung", exact: true }).waitFor({ state: "visible" });
          await page.keyboard.press("Escape");
          await page.getByRole("menu").first().waitFor({ state: "detached" });
          await page.getByRole("button", { name: "Beleg öffnen" }).focus();
        }
        await page.keyboard.press("Control+Alt+KeyS");
        await page.locator(".k2-ws-side").waitFor({ state: "hidden" });
        await settled(page);
        const at = await page.evaluate(() => (document.activeElement?.matches(".k2-grip") ? "seam" : document.activeElement?.textContent));
        expect(at).toBe(menu !== "closed" ? "seam" : "Beleg öffnen");
        expect(await page.getByRole("menu").count()).toBe(0);
      },
      { head: false },
    );
  });
