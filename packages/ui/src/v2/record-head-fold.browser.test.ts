import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-fold.client";
import type { FoldFixtureProps } from "../../test/v2-record-head-fold.fixture";
import { foldScript } from "./fold-prepaint";

// A record's head with more deeds than fit beside its name (test/v2-record-head-fold.client.tsx): the name keeps up to
// 280 px (180 px in a narrow pane, 150 px on the phone), and the deeds that have no room beside that fold into the
// head's "…", the last first, as a bar's deeds do (bar-fold.ts). What of the name is longer is cut, and whole in its
// tooltip.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// `HEAD_FOLD_SHOTS=<dir>` also saves pictures of the head
const shots = process.env.HEAD_FOLD_SHOTS;
/** For the pictures only: the icon font (the checks never need it). */
const icons = () => (shots ? inlineIconSheet() : "");
let browser: Browser;
let client: string;
let server: (props: FoldFixtureProps) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-record-head-fold-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-record-head-fold.server.tsx", "ssr"));
  let made: { render: typeof server };
  [client, browser, made] = await Promise.all([
    bundleV2Entry("v2-record-head-fold.client.tsx", "dom"),
    launchBrowser(),
    import(file) as Promise<{ render: typeof server }>,
  ]);
  server = made.render;
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const long = "Gateway antwortet nicht: Zeitüberschreitung bei der Verbindung zum Speicher im Lager Nord";
const middle = "Gateway antwortet nicht: Zeitüberschreitung beim Speicher";

/**
 * The head at a width: drawn in the browser, or (`drawn`) as the server sends it, hydrated after `drawn` has seen the
 * server's page. `fitted` waits for the measured row; `back` and `menu` as in the fixture.
 */
const withPage = async (
  width: number,
  name: string,
  run: (page: Page) => Promise<void>,
  options: {
    back?: boolean;
    fitted?: boolean;
    meta?: string;
    menu?: boolean;
    /** The server's page carries the page's script (`foldScript`), which folds the head before the first paint. */
    prepaint?: boolean;
    drawn?: (page: Page) => Promise<void>;
    beforeMount?: (page: Page) => Promise<void>;
  } = {},
) => {
  const { back = false, fitted = true, menu = true, prepaint = false, drawn } = options;
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = drawn ? server({ name, back, noMenu: !menu, meta: options.meta }) : { html: "", script: "" };
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${sent.script}${prepaint ? `<script>${foldScript}</script>` : ""}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}${icons()}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    if (drawn) await drawn(page);
    await options.beforeMount?.(page);
    await page.evaluate(
      ({ name, back, menu, meta }) => {
        window.__foldMeta = meta;
        window.__foldName = name;
        window.__foldBack = back;
        window.__foldNoMenu = !menu;
      },
      { name, back, menu, meta: options.meta },
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the head's row is measured once it stands in the page
    if (fitted) await page.waitForFunction(() => document.querySelector(".k2-ohead-top[data-k2-fitted]") !== null);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The head's row: its name cut or whole, and the deeds that stand or folded. */
const row = (page: Page) =>
  page.evaluate(() => {
    const row = document.querySelector<HTMLElement>(".k2-ohead-top")!;
    const name = row.querySelector<HTMLElement>(".k2-record-title")!;
    const named = (deed: Element) => (deed.getAttribute("aria-label") ?? deed.textContent ?? "").trim();
    const deeds = [...row.querySelectorAll<HTMLElement>(":scope > .k2-ohead-end > .k2-btn")];
    return {
      cut: name.scrollWidth > name.clientWidth + 0.5 || name.scrollHeight > name.clientHeight + 0.5,
      width: Math.round(name.getBoundingClientRect().width),
      shown: deeds.filter((deed) => deed.getClientRects().length > 0).map(named),
      folded: deeds.filter((deed) => deed.hasAttribute("data-k2-folded")).map(named),
    };
  });

test("a client-only head reads its width first in the measuring layout, and once more after each measuring", async () => {
  await withPage(
    780,
    long,
    async (page) => {
      const reads = await page.evaluate(() =>
        performance.getEntriesByName("head-width").map((entry) => entry instanceof PerformanceMark && entry.detail),
      );
      expect(reads.length).toBeGreaterThan(0);
      expect(reads[0]).toBe(true);
      // the facts and the quiet line are measured on the head as it folded, never twice in a row
      expect(reads.some((measuring, index) => !measuring && reads[index - 1] === false)).toBe(false);
    },
    {
      beforeMount: async (page) => {
        await page.evaluate(() => {
          // measureBar uses the fractional width. Watch the rounded read too to catch an extra layout before measuring.
          const record = (node: Element) => {
            if (node.matches(".k2-ohead-top")) performance.mark("head-width", { detail: node.hasAttribute("data-k2-measuring") });
          };
          const bounds = Element.prototype.getBoundingClientRect;
          Element.prototype.getBoundingClientRect = function () {
            record(this);
            return bounds.call(this);
          };
          const width = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth")!;
          Object.defineProperty(Element.prototype, "clientWidth", {
            ...width,
            get(this: Element) {
              record(this);
              return width.get!.call(this);
            },
          });
        });
      },
    },
  );
});

test("1440: a short name leaves every deed standing", async () => {
  await withPage(1440, "Gateway antwortet nicht", async (page) => {
    const { cut, shown, folded } = await row(page);
    expect({ cut, shown, folded }).toEqual({
      cut: false,
      shown: ["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten", "Weitere Aktionen"],
      folded: [],
    });
  });
});

/** Leaves the head this much room on a wide screen: a column beside it, such as the panel, takes the rest. */
const room = async (page: Page, width: number) => {
  await page.evaluate((width) => {
    document.getElementById("root")!.style.right = `${innerWidth - width}px`;
  }, width);
  await settled(page);
};

for (const [width, least] of [
  [700, 280],
  [440, 180],
  [390, 150],
] as const)
  test(`${width} px of room: beside a long name the deeds fold into the head's "…", the last first, and the name keeps ${least} px`, async () => {
    await withPage(width < 1024 && width > 390 ? 1440 : width, `${long} ${long}`, async (page) => {
      if (width > 390) await room(page, width);
      const head = await row(page);
      if (shots) await page.screenshot({ path: resolve(shots, `kopf-${width}.png`) });
      expect(head.folded.length).toBeGreaterThan(0);
      expect(head.shown.at(-1)).toBe("Weitere Aktionen");
      expect([...head.shown.slice(0, -1), ...head.folded]).toEqual(["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten"]);
      // as many deeds stand as the name leaves room for
      expect({ width: head.width, enough: head.width >= least }).toEqual({ width: head.width, enough: true });
      expect(await page.locator(".k2-ohead-top .k2-record-title").getAttribute("title")).toBe(`${long} ${long}`);
      // the "…" holds the folded deeds first, then its own entries
      await page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn[aria-label='Weitere Aktionen']").click();
      const entries = await page.getByRole("menuitem").allTextContents();
      expect(entries.map((entry) => entry.trim())).toEqual([...head.folded, "Löschen"]);
    });
  });

test("at every width the name is cut only once it has the room it keeps, and the head stays one row", async () => {
  await withPage(1440, long, async (page) => {
    const wrong: string[] = [];
    for (let width = 1440; width >= 480; width -= 12) {
      await room(page, width);
      const { cut, folded, shown, width: name } = await row(page);
      const height = await page.locator(".k2-ohead").evaluate((head) => head.getBoundingClientRect().height);
      if (height !== 56 || (cut && folded.length > 0 && shown.length > 1 && name < (width < 560 ? 179 : 279)))
        wrong.push(`${width}: ${name}, ${shown.join(", ")}`);
    }
    expect(wrong).toEqual([]);
  });
}, 30_000);

test(`a deed with the focus that folds hands it to the head's "…", and that one back to the deed`, async () => {
  await withPage(
    1440,
    long,
    async (page) => {
      const deed = page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn", { hasText: "Bearbeiten" });
      await deed.focus();
      await room(page, 640);
      expect((await row(page)).folded).toContain("Bearbeiten");
      expect(await page.evaluate(() => document.activeElement?.closest(".k2-ohead-top .k2-bar-fold") !== null)).toBe(true);
      await room(page, 1440);
      expect((await row(page)).folded).toEqual([]);
      expect(await deed.evaluate((deed) => deed === document.activeElement)).toBe(true);
    },
    { menu: false },
  );
}, 30_000);

// A host's bar holds the head's hosted "…" on the phone (Cloud's phone bar; here the page marks `data-k2-host-menu`
// and stands in with a button of its own, which opens the hosted menu from `hostedMenus`).
const hostedPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:48px 0 0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui" data-k2-host-menu><button data-k2-host-menu-button aria-label="Bar">…</button><input id="suche" aria-label="Suche"><div id="root"></div></body></html>`,
    );
    await page.evaluate((name) => {
      window.__foldName = name;
      window.__foldHosted = true;
    }, middle);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.waitForFunction(() => document.querySelector(".k2-ohead-top[data-k2-fitted]") !== null);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Narrows the window in steps from `from` until `done` holds of the head's row, and says the width it stopped at. */
const narrow = async (page: Page, from: number, until: number, done: (top: Awaited<ReturnType<typeof row>>) => boolean) => {
  let width = from;
  await page.setViewportSize({ width, height: 800 });
  await settled(page);
  while (width > until && !done(await row(page))) {
    width -= 10;
    await page.setViewportSize({ width, height: 800 });
    await settled(page);
  }
  return width;
};

/** The open menu's entries as they stand (the last menu open: a submenu or a panel takes its parent's place on the phone). */
const opened = (page: Page) =>
  page.evaluate(() => {
    const menus = [...document.querySelectorAll<HTMLElement>('[role="menu"]')].filter((menu) => menu.getClientRects().length > 0);
    const menu = menus.at(-1);
    return {
      open: menus.length > 0,
      entries: [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])].map((entry) => ({
        name: (entry.textContent ?? "").trim(),
        disabled: entry.getAttribute("aria-disabled") === "true",
      })),
      text: (menu?.textContent ?? "").trim(),
      focusIn: !!menu?.contains(document.activeElement),
    };
  });

const focusName = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);

/** Escape until no menu is open (a submenu or a panel leads back first). */
const closeAll = async (page: Page) => {
  for (let step = 0; step < 4 && (await opened(page)).open; step++) {
    await page.keyboard.press("Escape");
    await settled(page);
  }
  expect((await opened(page)).open).toBe(false);
};

// The host's button opens the hosted menu itself: the head's folded deeds first, then its own entries, each as in the
// head (a submenu with an entry that cannot be chosen, a panel), and the focus comes back to the host's button.
test(`a hosted "…" that has left the head opens from the host's button with every entry, and the focus comes back there`, async () => {
  await hostedPage(async (page) => {
    expect(await page.evaluate(() => window.__hostedCount?.())).toBe(1);
    const deeds = (top: Awaited<ReturnType<typeof row>>) => top.shown.filter((name) => !top.folded.includes(name));
    let width = await narrow(page, 760, 330, (top) => top.folded.length > 0 && deeds(top).length > 0);
    const top = await row(page);
    expect(top.folded.length).toBeGreaterThan(0);
    // the head's "…" has left the head
    expect(await page.locator(".k2-ohead-top [data-hosted]").evaluate((more) => more.getClientRects().length)).toBe(0);

    await page.getByRole("button", { name: "Bar" }).click();
    await settled(page);
    const menu = await opened(page);
    expect(menu.entries.map((entry) => entry.name)).toEqual([...top.folded, "Später", "Andere Zeit …", "Löschen", "Suchen"]);
    expect(menu.focusIn).toBe(true);
    // the submenu holds its entries, the one that cannot be chosen still cannot
    await page.getByRole("menuitem", { name: "Später" }).click();
    await settled(page);
    expect((await opened(page)).entries).toEqual([
      { name: "Morgen", disabled: false },
      { name: "Gesperrt", disabled: true },
    ]);
    await closeAll(page);
    expect(await focusName(page)).toBe("Bar");

    // the panel opens as in the head
    await page.getByRole("button", { name: "Bar" }).click();
    await settled(page);
    await page.getByRole("menuitem", { name: "Andere Zeit …" }).click();
    await settled(page);
    await page.getByText("Kalender").waitFor({ state: "visible" });
    await closeAll(page);
    expect(await focusName(page)).toBe("Bar");

    // the last deed that stands takes the focus, and folds as the window narrows: the focus goes to the host's button
    const standing = deeds(top).at(-1);
    expect(standing).toBeDefined();
    await page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn", { hasText: standing! }).focus();
    await settled(page);
    while (width > 320 && !(await row(page)).folded.includes(standing!)) {
      width -= 20;
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
    }
    expect((await row(page)).folded).toContain(standing!);
    expect(await focusName(page)).toBe("Bar");
  });
}, 30_000);

// A press on the host's button need not focus it (Safari): the focus stays where it was, here in a search field, as the
// menu opens. As the menu closes, the focus still goes to the host's button, not back into that field; an entry that
// moves the focus on purpose keeps it where it put it.
test(`a hosted menu opened while another element has the focus gives the focus to the host's button as it closes`, async () => {
  await hostedPage(async (page) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await settled(page);
    const search = page.getByRole("textbox", { name: "Suche" });
    await search.focus();
    await page.evaluate(() => window.__openHosted?.());
    await settled(page);
    expect((await opened(page)).focusIn).toBe(true);
    await closeAll(page);
    expect(await focusName(page)).toBe("Bar");

    // a press on the sheet's backdrop closes it and puts the focus nowhere: it goes to the host's button, too
    await search.focus();
    await page.evaluate(() => window.__openHosted?.());
    await settled(page);
    expect((await opened(page)).focusIn).toBe(true);
    const sheet = await page.locator('[role="menu"]').filter({ visible: true }).boundingBox();
    expect(sheet).not.toBeNull();
    await page.mouse.click(300, Math.max(60, (sheet?.y ?? 400) / 2));
    await settled(page);
    expect((await opened(page)).open).toBe(false);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Bar");

    // as a popover (a sheet holds the page inert while it is open, so no entry can focus anything there)
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    await search.focus();
    await page.evaluate(() => window.__openHosted?.());
    await settled(page);
    await page.getByRole("menuitem", { name: "Suchen" }).click();
    await settled(page);
    expect((await opened(page)).open).toBe(false);
    expect(await focusName(page)).toBe("Suche");
  });
}, 30_000);

// The head's "…" itself has the focus as the window narrows under 48rem: it leaves the head, the focus goes to the host's
// button instead of falling to the page.
test(`a hosted "…" that leaves the head with the focus hands it to the host's button`, async () => {
  await hostedPage(async (page) => {
    const more = page.locator(".k2-ohead-top [data-hosted]");
    await more.focus();
    expect(await focusName(page)).toBe("Weitere Aktionen");
    await page.setViewportSize({ width: 600, height: 800 });
    await settled(page);
    await settled(page);
    expect(await more.evaluate((more) => more.getClientRects().length)).toBe(0);
    expect(await focusName(page)).toBe("Bar");
  });
}, 30_000);

// A name that is renamed, and one longer than its row: the head stays as high as the server drew it, and what the phone
// cuts stands whole under the head.
const names = ["Gateway", "Aleksandra Wiśniewska-Kowalczyk", "RE-2026-00213 · Mia Lindqvist", middle, `${long} ${long}`];
/** What the head shows where a person sees it: its height, its name, its deeds and the whole name under it. */
const seen = async (page: Page) => ({
  ...(await row(page)),
  ...(await page.evaluate(() => {
    const whole = document.querySelector<HTMLElement>(".k2-ohead-whole > b")!;
    return {
      height: document.querySelector(".k2-ohead")!.getBoundingClientRect().height,
      content: document.querySelector(".k2-list")!.getBoundingClientRect().top,
      whole: whole.checkVisibility() && whole.getClientRects().length > 0 ? whole.textContent : "",
    };
  })),
});

for (const width of [320, 390, 1024, 1440])
  test(`${width}: whatever the name, the server's page shows the head that comes alive, and a cut name stands whole on the phone`, async () => {
    for (const name of names) {
      let before: Awaited<ReturnType<typeof seen>> | undefined;
      await withPage(
        width,
        name,
        async (page) => {
          const now = await seen(page);
          expect({ name, now }).toEqual({ name, now: before! });
          expect({ name, height: now.height, whole: now.whole }).toEqual({ name, height: 56, whole: width < 1024 && now.cut ? name : "" });
        },
        {
          prepaint: true,
          drawn: async (page) => {
            before = await seen(page);
          },
        },
      );
    }
  }, 30_000);

test("390: a name renamed while the page is open takes the whole name under the head with it", async () => {
  await withPage(390, `${long} ${long}`, async (page) => {
    expect((await seen(page)).whole).toBe(`${long} ${long}`);
    await page.evaluate(() => window.__foldRename!("Gateway"));
    await settled(page);
    expect(await seen(page)).toMatchObject({ cut: false, whole: "", height: 56 });
  });
});
