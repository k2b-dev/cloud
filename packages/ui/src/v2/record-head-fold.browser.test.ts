import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-fold.client";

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
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-fold.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const long = "Gateway antwortet nicht: Zeitüberschreitung bei der Verbindung zum Speicher im Lager Nord";
const middle = "Gateway antwortet nicht: Zeitüberschreitung beim Speicher";

const withPage = async (width: number, name: string, run: (page: Page) => Promise<void>, back = false, fitted = true, menu = true) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}${icons()}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(
      ({ name, back, menu }) => {
        window.__foldName = name;
        window.__foldBack = back;
        window.__foldNoMenu = !menu;
      },
      { name, back, menu },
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
      cut: name.scrollWidth > name.clientWidth + 0.5,
      shown: deeds.filter((deed) => deed.getClientRects().length > 0).map(named),
      folded: deeds.filter((deed) => deed.hasAttribute("data-k2-folded")).map(named),
    };
  }, selector);

test("1440: a short name leaves every deed standing", async () => {
  await withPage(1440, "Gateway antwortet nicht", async (page) => {
    expect(await row(page, ".k2-ohead-top")).toEqual({
      cut: false,
      shown: ["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten", "Weitere Aktionen"],
      folded: [],
    });
  });
});

test("1024: beside a name of middle length some deeds fold, and the name stands whole", async () => {
  await withPage(1024, middle, async (page) => {
    const head = await row(page, ".k2-ohead-top");
    if (shots) await page.screenshot({ path: resolve(shots, "kopf-mittel-1024.png") });
    expect(head.folded.length).toBeGreaterThan(0);
    expect(head.shown.length).toBeGreaterThan(1);
    expect(head.cut).toBe(false);
  });
});

for (const width of [1024, 390])
  test(`${width}: beside a long name the deeds fold into its "…", the last first, before the name shortens`, async () => {
    await withPage(width, long, async (page) => {
      const head = await row(page, ".k2-ohead-top");
      if (shots) await page.screenshot({ path: resolve(shots, `kopf-${width}.png`) });
      // deeds folded, the last first, and the "…" of the deeds stays
      expect(head.folded.length).toBeGreaterThan(0);
      expect(head.shown.at(-1)).toBe("Weitere Aktionen");
      expect([...head.shown.slice(0, -1), ...head.folded]).toEqual(["Bestätigen", "Stummschalten", "Teilen", "Bearbeiten"]);
      // the name is cut only where nothing more can fold
      if (head.shown.length > 1) expect(head.cut).toBe(false);
      // the "…" holds the folded deeds first, then its own entries
      await page.locator(".k2-ohead-top .k2-btn[aria-label='Weitere Aktionen']").click();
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

test(`the head's own "…" with the focus hands it to the deed it held in the line, and that one back to the "…"`, async () => {
  await withPage(
    1440,
    middle,
    async (page) => {
      // a width where the head folds and its line, of smaller type, holds every deed
      const folds = (selector: string) =>
        page.evaluate((selector) => document.querySelectorAll(`${selector} > .k2-ohead-end > [data-k2-folded]`).length, selector);
      let width = 1440;
      while (width > 700 && ((await folds(".k2-ohead-top")) === 0 || (await folds(".k2-ohead-line")) > 0)) {
        width -= 8;
        await page.setViewportSize({ width, height: 800 });
        await settled(page);
      }
      expect({ head: (await folds(".k2-ohead-top")) > 0, line: await folds(".k2-ohead-line") }).toEqual({ head: true, line: 0 });
      const [held = ""] = (await row(page, ".k2-ohead-top")).folded;
      const more = page.locator(".k2-ohead-top > .k2-ohead-end > .k2-bar-fold .k2-btn");
      await more.focus();
      const focus = () =>
        page.evaluate(() => {
          const focused = document.activeElement as HTMLElement | null;
          return {
            where: focused?.closest(".k2-ohead-line") ? "line" : focused?.closest(".k2-ohead-top") ? "head" : focused?.tagName,
            name: (focused?.getAttribute("aria-label") ?? focused?.textContent ?? "").trim(),
            more: Boolean(focused?.closest(".k2-bar-fold")),
          };
        });
      const column = page.locator(".k2-pane[data-head-scrolls] > .k2-scroll");
      await column.evaluate((column) => column.scrollTo(0, 600));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") !== null);
      await settled(page);
      expect(await focus()).toEqual({ where: "line", name: held, more: false });
      // the deed is folded in the head: the head's "…" takes the focus back
      await column.evaluate((column) => column.scrollTo(0, 0));
      await page.waitForFunction(() => document.querySelector(".k2-pane[data-head-rolled]") === null);
      await settled(page);
      expect(await focus()).toMatchObject({ where: "head", more: true });
    },
    false,
    true,
    false,
  );
}, 30_000);

// A host's bar holds the head's hosted "…" on the phone (Cloud's phone bar; here the page marks `data-k2-host-menu`
// and stands in with a button of its own). The fold goes to that bar, read in the page's scope only, and only while the
// "…" has left the head; a deed that folds while it has the focus hands it to the host's button.
test(`a hosted "…" gives the host's bar its folded deeds only where it has left the head, and the focus goes there`, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:48px 0 0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui" data-k2-host-menu><button data-k2-host-menu-button aria-label="Bar">…</button><div id="other"></div><div id="root"></div></body></html>`,
    );
    await page.evaluate((name) => {
      window.__foldName = name;
      window.__foldHosted = true;
    }, middle);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.waitForFunction(() => document.querySelector(".k2-ohead-top[data-k2-fitted]") !== null);
    await settled(page);
    const given = () =>
      page.evaluate(() => ({
        page: window.__hostedFold?.(document.getElementById("root")!) ?? [],
        other: window.__hostedFold?.(document.getElementById("other")!) ?? [],
      }));
    /** Narrows the window in steps from `from` until `done` holds of the head's row, and says the width it stopped at. */
    const narrow = async (from: number, until: number, done: (top: Awaited<ReturnType<typeof row>>) => boolean) => {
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
    // a wide screen: the "…" stands in the head and lists what folded itself; the bar gets nothing
    await narrow(1440, 800, (top) => top.folded.length > 0);
    expect((await row(page, ".k2-ohead-top")).folded.length).toBeGreaterThan(0);
    expect(await given()).toEqual({ page: [], other: [] });
    // the phone: the "…" has left the head; the bar gets every folded deed, the other scope none
    const deeds = (top: Awaited<ReturnType<typeof row>>) => top.shown.filter((name) => !top.folded.includes(name));
    let width = await narrow(760, 330, (top) => top.folded.length > 0 && deeds(top).length > 0);
    const top = await row(page, ".k2-ohead-top");
    expect(top.folded.length).toBeGreaterThan(0);
    expect(await given()).toEqual({ page: top.folded, other: [] });
    // the last deed that stands takes the focus, and folds as the window narrows: the focus goes to the host's button
    const standing = deeds(top).at(-1);
    expect(standing).toBeDefined();
    await page.locator(".k2-ohead-top > .k2-ohead-end > .k2-btn", { hasText: standing! }).focus();
    while (width > 320 && !(await row(page, ".k2-ohead-top")).folded.includes(standing!)) {
      width -= 20;
      await page.setViewportSize({ width, height: 800 });
      await settled(page);
    }
    expect((await row(page, ".k2-ohead-top")).folded).toContain(standing!);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Bar");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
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
    true,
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
      false,
      false,
    );
});
