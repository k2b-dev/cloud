import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-fold.client";
import type { FoldFixtureProps } from "../../test/v2-record-head-fold.fixture";
import { foldScript } from "./fold-prepaint";

// A record's head with more deeds than fit beside its name (test/v2-record-head-fold.client.tsx): the deeds fold into
// its "…" (the last first) before the name shortens, in the head and in its line, as a bar's deeds do (bar-fold.ts).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// `HEAD_FOLD_SHOTS=<dir>` also saves pictures of the head and its line
const shots = process.env.HEAD_FOLD_SHOTS;
/** For the pictures only: the icon font, as `scripts/v2-preview.ts` draws the recipes (the checks never need it). */
const icons = () => {
  const dist = resolve(import.meta.dir, "../../node_modules/@tabler/icons-webfont/dist");
  if (!shots || !existsSync(resolve(dist, "tabler-icons.min.css"))) return "";
  const font = readFileSync(resolve(dist, "fonts/tabler-icons.woff2")).toString("base64");
  return readFileSync(resolve(dist, "tabler-icons.min.css"), "utf8").replace(
    /@font-face\{[^}]*\}/,
    `@font-face{font-family:"tabler-icons";font-display:block;src:url(data:font/woff2;base64,${font}) format("woff2")}`,
  );
};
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

/** A row of the head (the block's top, or the line): its name cut or whole, and the deeds that stand or folded. */
const row = (page: Page, selector: ".k2-ohead-top" | ".k2-ohead-line") =>
  page.evaluate((selector) => {
    const row = document.querySelector<HTMLElement>(selector)!;
    const name = row.querySelector<HTMLElement>(selector === ".k2-ohead-top" ? ".k2-record-title" : ".k2-ohead-line-name")!;
    const named = (deed: Element) => (deed.getAttribute("aria-label") ?? deed.textContent ?? "").trim();
    const deeds = [...row.querySelectorAll<HTMLElement>(":scope > .k2-ohead-end > .k2-btn")];
    return {
      // cut at the end of its line, or after its last line (two on the phone)
      cut: name.scrollWidth > name.clientWidth + 0.5 || name.scrollHeight > name.clientHeight + 0.5,
      shown: deeds.filter((deed) => deed.getClientRects().length > 0).map(named),
      folded: deeds.filter((deed) => deed.hasAttribute("data-k2-folded")).map(named),
    };
  }, selector);

test("a client-only head reads its width only in the measuring layout", async () => {
  await withPage(
    780,
    long,
    async (page) => {
      const reads = await page.evaluate(() =>
        performance.getEntriesByName("head-width").map((entry) => entry instanceof PerformanceMark && entry.detail),
      );
      expect(reads.length).toBeGreaterThan(0);
      expect(reads).not.toContain(false);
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

test("1440: a wrapped timestamp keeps the facts in place while actions fold", async () => {
  let before = { height: 0, facts: 0 };
  await withPage(
    1440,
    long.repeat(3),
    async (page) => {
      expect((await row(page, ".k2-ohead-top")).folded.length).toBeGreaterThan(0);
      expect(await place(page)).toEqual(before);
    },
    {
      meta: "Gateway · seit 09:12 · Zuletzt geprüft am 3. Dezember um 10:30 Uhr · Benachrichtigungen für das Betriebsteam · Nächste Prüfung am 4. Dezember um 09:00 Uhr",
      drawn: async (page) => {
        before = await place(page);
      },
    },
  );
});

test("1440: a short name leaves every deed standing", async () => {
  await withPage(1440, "Gateway antwortet nicht", async (page) => {
    expect(await row(page, ".k2-ohead-top")).toEqual({
      cut: false,
      shown: ["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten", "Weitere Aktionen"],
      folded: [],
    });
  });
});

test("1024: beside a name of middle length every deed stands, and the name takes a second line", async () => {
  await withPage(1024, middle, async (page) => {
    const head = await row(page, ".k2-ohead-top");
    if (shots) await page.screenshot({ path: resolve(shots, "kopf-mittel-1024.png") });
    expect({ folded: head.folded, cut: head.cut, lines: (await lines(page)).lines }).toEqual({ folded: [], cut: false, lines: 2 });
  });
});

for (const width of [1024, 390])
  test(`${width}: beside a long name the deeds fold into its "…", the last first, before the name shortens`, async () => {
    // a name that two lines beside every deed cannot hold, in either engine
    await withPage(width, `${long} ${long}`, async (page) => {
      const head = await row(page, ".k2-ohead-top");
      if (shots) await page.screenshot({ path: resolve(shots, `kopf-${width}.png`) });
      // deeds folded, the last first, and the "…" of the deeds stays
      expect(head.folded.length).toBeGreaterThan(0);
      expect(head.shown.at(-1)).toBe("Weitere Aktionen");
      expect([...head.shown.slice(0, -1), ...head.folded]).toEqual(["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten"]);
      // the name is cut only where nothing more can fold
      if (head.shown.length > 1) expect(head.cut).toBe(false);
      // the "…" holds the folded deeds first, then its own entries
      await page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn[aria-label='Weitere Aktionen']").click();
      const entries = await page.getByRole("menuitem").allTextContents();
      expect(entries.map((entry) => entry.trim())).toEqual([...head.folded, "Löschen"]);
    });
  });

test("1440: the line of a head that scrolled away folds its own deeds beside a long name", async () => {
  await withPage(1440, long.repeat(2), async (page) => {
    await page.locator(".k2-pane[data-head-scrolls] > .k2-scroll").evaluate((column) => column.scrollTo(0, 600));
    await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") !== null);
    await page.waitForFunction(() => document.querySelector(".k2-ohead-line[data-k2-fitted]") !== null);
    await settled(page);
    if (shots) await page.screenshot({ path: resolve(shots, "zeile-1440.png") });
    const line = await row(page, ".k2-ohead-line");
    expect(line.folded.length).toBeGreaterThan(0);
    expect(line.shown.at(-1)).toBe("Weitere Aktionen");
    if (line.shown.length > 1) expect(line.cut).toBe(false);
  });
});

test("1100 to 1500: the head and its line cut the name only when no more deed can fold, at every width", async () => {
  await withPage(1440, long, async (page) => {
    await page.locator(".k2-pane[data-head-scrolls] > .k2-scroll").evaluate((column) => column.scrollTo(0, 600));
    await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") !== null);
    // the line counts its sign's margins, its facts and the deeds' own margin: a few pixels too few cut the name beside
    // a deed that could still fold
    const cut: string[] = [];
    for (let width = 1100; width <= 1500; width += 6) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      for (const selector of [".k2-ohead-top", ".k2-ohead-line"] as const) {
        const found = await row(page, selector);
        if (found.cut && found.shown.length > 1) cut.push(`${width} ${selector}: ${found.shown.join(", ")}`);
      }
    }
    expect(cut).toEqual([]);
  });
}, 30_000);

test(`a deed with the focus that the line folds hands it to the line's "…", and that one back to the deed`, async () => {
  await withPage(
    1440,
    middle,
    async (page) => {
      // a width where the line, of one line beside its facts, folds a deed that the head, whose name takes two lines
      // before a deed folds, still shows (the other way round no longer happens: the line folds first); the window stays
      // a desktop's and a column beside the head's room (the panel) takes the rest
      const folded = (selector: string) =>
        page.evaluate(
          (selector) =>
            [...document.querySelectorAll<HTMLElement>(`${selector} > .k2-ohead-end > [data-k2-folded]`)].map((deed) =>
              (deed.getAttribute("aria-label") ?? deed.textContent ?? "").trim(),
            ),
          selector,
        );
      const column = page.locator(".k2-pane[data-head-scrolls] > .k2-scroll");
      await column.evaluate((column) => column.scrollTo(0, 600));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") !== null);
      await page.waitForFunction(() => document.querySelector(".k2-ohead-line[data-k2-fitted]") !== null);
      await settled(page);
      let width = 1440;
      while (width > 800 && ((await folded(".k2-ohead-line")).length === 0 || (await folded(".k2-ohead-top")).length > 0)) {
        width -= 16;
        await page.evaluate((beside) => {
          document.getElementById("root")!.style.right = `${beside}px`;
        }, 1440 - width);
        await settled(page);
      }
      const [held = ""] = await folded(".k2-ohead-line");
      expect({ held: held !== "", head: await folded(".k2-ohead-top") }).toEqual({ held: true, head: [] });
      await column.evaluate((column) => column.scrollTo(0, 0));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") === null);
      await settled(page);
      await page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn", { hasText: held }).focus();
      const focus = () =>
        page.evaluate(() => {
          const focused = document.activeElement as HTMLElement | null;
          return {
            where: focused?.closest(".k2-ohead-line") ? "line" : focused?.closest(".k2-ohead-top") ? "head" : focused?.tagName,
            name: (focused?.getAttribute("aria-label") ?? focused?.textContent ?? "").trim(),
            more: Boolean(focused?.closest(".k2-bar-fold")),
          };
        });
      await column.evaluate((column) => column.scrollTo(0, 600));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") !== null);
      await settled(page);
      // the deed is folded in the line: the line's "…" takes the focus
      expect(await focus()).toMatchObject({ where: "line", more: true });
      await column.evaluate((column) => column.scrollTo(0, 0));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") === null);
      await settled(page);
      expect(await focus()).toEqual({ where: "head", name: held, more: false });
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
  while (width > until && !done(await row(page, ".k2-ohead-top"))) {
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
    // the head's "…" and the line's: the line is out of reach while the head shows
    expect(await page.evaluate(() => window.__hostedCount?.())).toBe(1);
    const deeds = (top: Awaited<ReturnType<typeof row>>) => top.shown.filter((name) => !top.folded.includes(name));
    let width = await narrow(page, 760, 330, (top) => top.folded.length > 0 && deeds(top).length > 0);
    const top = await row(page, ".k2-ohead-top");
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
    while (width > 320 && !(await row(page, ".k2-ohead-top")).folded.includes(standing!)) {
      width -= 20;
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
    }
    expect((await row(page, ".k2-ohead-top")).folded).toContain(standing!);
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

// A record's name takes a second line before a deed folds; its deeds fold only for a name that two lines cannot hold
// (bar-fold.ts tries the width a fold leaves it), and then it takes more lines. Only an overlong word is elided. The head keeps the height
// the server's page drew it in. A word of about 200 px wraps beside four deeds there and would take one line once they fold; a surname
// with a hyphen breaks after it.
const hyphen = "Aleksandra Wiśniewska-Kowalczyk";
const names = [
  "Gateway",
  "Ersatzteilversorgung",
  hyphen,
  "RE-2026-00213 · Mia Lindqvist",
  middle,
  `${long} und Datenbankverbindungsüberwachungsdienstausfall`,
];
/** The head's height and where the facts under its name stand: what a change of its name's lines would move. */
const place = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector(".k2-ohead")!.getBoundingClientRect();
    return { height: head.height, facts: document.querySelector(".k2-ohead-facts")!.getBoundingClientRect().top - head.top };
  });
/** Only a word too wide for the entire line may be elided. Measure the actual face in this browser. */
const overlong = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!;
    const probe = document.createElement("span");
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
    title.append(probe);
    const clips = (title.textContent ?? "").split(/[\s-]+/).some((word) => {
      probe.textContent = word;
      return probe.getBoundingClientRect().width > title.clientWidth + 0.5;
    });
    probe.remove();
    return clips;
  });
const lines = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!;
    // the lines its words take (not the height it keeps from the server's page)
    const words = document.createRange();
    words.selectNodeContents(title);
    const tops = new Set([...words.getClientRects()].filter((box) => box.width > 0).map((box) => Math.round(box.top)));
    return { lines: Math.min(tops.size, 2), title: title.textContent };
  });

for (const width of [320, 390])
  test(`${width}: a long name wraps and folds actions before eliding an overlong word`, async () => {
    const found: Record<string, { lines: number; cut: boolean; shown: number }> = {};
    for (const name of names) {
      let before = { height: 0, facts: 0 };
      await withPage(
        width,
        name,
        async (page) => {
          const head = await row(page, ".k2-ohead-top");
          const told = await lines(page);
          found[name] = { lines: told.lines, cut: head.cut, shown: head.shown.length };
          // nothing moves from the server's page to the hydrated and measured one
          expect({ title: told.title, place: await place(page) }).toEqual({ title: name, place: before });
          expect(head.cut).toBe(await overlong(page));
        },
        {
          drawn: async (page) => {
            before = await place(page);
          },
        },
      );
    }
    const invoice = found["RE-2026-00213 · Mia Lindqvist"]!;
    // a short name stands on one line, the word too where a fold leaves it the room; the invoice's (Grids) whole on two,
    // beside a deed on a phone of 390 px, the surname whole there too; the longest takes more than two lines with only
    // its "…" beside it
    expect({
      short: [found.Gateway!.lines, found.Gateway!.cut, found.Gateway!.shown >= 3],
      // At 320 px the typeface determines whether this word fits. The measured check above covers both outcomes.
      word: [found.Ersatzteilversorgung!.lines, width < 390 || !found.Ersatzteilversorgung!.cut],
      invoice: [invoice.lines, invoice.cut, width < 390 || invoice.shown > 1],
      hyphen: width < 390 || !found[hyphen]!.cut,
      longest: found[names.at(-1)!],
    }).toEqual({
      short: [1, false, true],
      word: [1, true],
      invoice: [2, false, true],
      hyphen: true,
      longest: { lines: 2, cut: true, shown: 1 },
    });
  }, 30_000);

/** The name's own height and the height of one of its lines. */
const height = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!;
    return { height: title.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(title).lineHeight) };
  });

test("390: a head made in the browser is measured before it is painted and keeps no empty line for its word", async () => {
  await withPage(390, "Ersatzteilversorgung", async (page) => {
    const told = await height(page);
    expect({ lines: (await lines(page)).lines, height: told.height }).toEqual({ lines: 1, height: told.line });
  });
});

test("390: a name renamed while the page is open lets the height it kept from the server go", async () => {
  await withPage(
    390,
    "Ersatzteile für die Werkstatt",
    async (page) => {
      // A multi-word name keeps the height the server drew beside four deeds.
      const kept = await height(page);
      expect(kept.height).toBeGreaterThan(kept.line);
      await page.evaluate(() => window.__foldRename!("Gateway"));
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!.style.minHeight === "");
      await settled(page);
      const now = await height(page);
      expect(now.height).toBe(now.line);
    },
    { drawn: async () => {} },
  );
});

test("1440: a name longer than two lines beside the deeds folds them and stands whole on its lines", async () => {
  let before = { height: 0, facts: 0 };
  await withPage(
    1440,
    `${long} ${long}`,
    async (page) => {
      const head = await row(page, ".k2-ohead-top");
      const told = await lines(page);
      expect({ lines: told.lines, title: told.title, place: await place(page), cut: head.cut, last: head.shown.at(-1) }).toEqual({
        lines: 2,
        title: `${long} ${long}`,
        place: before,
        cut: false,
        last: "Weitere Aktionen",
      });
    },
    {
      drawn: async (page) => {
        before = await place(page);
      },
    },
  );
});

// A record's own head shows its whole name at every width, on as many lines as it takes and never "…" (look rule 5,
// #5059 item 37); its deeds fold first while it would need more than two lines.
const longest = `${long} und Datenbankverbindungsüberwachungsdienstausfall ${long}`;
/** The lines the name's words take, uncapped, and whether it ends in "…" anywhere. */
const wrapped = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!;
    const words = document.createRange();
    words.selectNodeContents(title);
    const tops = new Set([...words.getClientRects()].filter((box) => box.width > 0).map((box) => Math.round(box.top)));
    return {
      lines: tops.size,
      text: title.textContent,
      cut: title.scrollWidth > title.clientWidth + 0.5 || title.scrollHeight > title.clientHeight + 0.5,
    };
  });

/** What the head shows where a person sees it: its place, its deeds and the lines of its name. */
const seen = async (page: Page) => ({
  place: await place(page),
  shown: (await row(page, ".k2-ohead-top")).shown,
  lines: (await wrapped(page)).lines,
});

for (const width of [1440, 390])
  test(`${width}: the longest name keeps all its words accessible, and nothing moves from the server's page`, async () => {
    let before: Awaited<ReturnType<typeof seen>> | undefined;
    await withPage(
      width,
      longest,
      async (page) => {
        if (shots) await page.screenshot({ path: resolve(shots, `wrap-${width}.png`) });
        const name = await wrapped(page);
        expect({ text: name.text, cut: name.cut, seen: await seen(page) }).toEqual({ text: longest, cut: width === 390, seen: before! });
        // more lines than it kept before it wrapped: one on desktop, two on the phone
        expect(name.lines).toBeGreaterThan(width < 1024 ? 2 : 1);
      },
      {
        prepaint: true,
        drawn: async (page) => {
          before = await seen(page);
        },
      },
    );
  });

// The page's script folds a record's own head before the first paint (fold-prepaint.ts), as the live head will: the
// server's page shows the same deeds and the name on the same lines, so nothing below moves as it comes alive. A word
// wider than the room beside every deed (a company's name) folds deeds there too.
const word = "Donaudampfschifffahrtsgesellschaftskapitänsmützenfabrikant";
for (const [label, name] of [
  ["a long name", `${long} ${long}`],
  ["one long word", word],
] as const)
  test(`1024: the server's page folds ${label} as the live head does`, async () => {
    let before: Awaited<ReturnType<typeof seen>> | undefined;
    await withPage(
      1024,
      name,
      async (page) => {
        const now = await seen(page);
        expect(now).toEqual(before!);
        // a deed folds for these, so the script had something to fold
        expect(now.shown.length).toBeLessThan(5);
      },
      {
        prepaint: true,
        drawn: async (page) => {
          before = await seen(page);
        },
      },
    );
  });

test("1024: a long name takes a second line before a deed folds", async () => {
  await withPage(1024, long, async (page) => {
    const head = await row(page, ".k2-ohead-top");
    expect({ lines: (await wrapped(page)).lines, cut: head.cut, shown: head.shown.length > 1 }).toEqual({
      lines: 2,
      cut: false,
      shown: true,
    });
  });
});

test("320 to 1500: only a word wider than the full line may be clipped", async () => {
  await withPage(1440, longest, async (page) => {
    const cut: number[] = [];
    for (let width = 320; width <= 1500; width += 20) {
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
      const name = await wrapped(page);
      if (name.cut !== (await overlong(page)) || name.text !== longest) cut.push(width);
    }
    expect(cut).toEqual([]);
  });
}, 30_000);

test("390: with a way back, the deeds stand at its end and nothing folds there: the app keeps more for a wide screen", async () => {
  await withPage(
    390,
    long,
    async (page) => {
      // the head's own deeds give way to those at the way back's end (Pane headScrolls on the phone)
      await page.waitForFunction(() => document.querySelector(".k2-ohead-line[data-k2-fitted]") !== null);
      await settled(page);
      if (shots) await page.screenshot({ path: resolve(shots, "zurueck-390.png") });
      const line = await row(page, ".k2-ohead-line");
      expect(line.folded).toEqual([]);
      expect(line.shown).toEqual(["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten", "Weitere Aktionen"]);
    },
    { back: true },
  );
});

// Pictures only (`HEAD_FOLD_SHOTS`): the head and its line with a name of middle length, wide and on the phone. No wait
// for the fold, so the same pictures come from a page that does not fold.
test.if(Boolean(shots))("pictures of the head and its line at 1440 and 390", async () => {
  for (const [width, name] of [
    [1440, `${middle} im Lager Nord, Halle 3`],
    [390, middle],
  ] as const)
    await withPage(
      width,
      name,
      async (page) => {
        await page.screenshot({ path: resolve(shots!, `bild-kopf-${width}.png`) });
        await page.locator(".k2-pane[data-head-scrolls] > .k2-scroll").evaluate((column) => column.scrollTo(0, 600));
        await settled(page);
        await page.screenshot({ path: resolve(shots!, `bild-gescrollt-${width}.png`) });
      },
      { fitted: false },
    );
});
