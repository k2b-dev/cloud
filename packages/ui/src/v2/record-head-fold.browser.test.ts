import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-fold.client";
import type { FoldFixtureProps } from "../../test/v2-record-head-fold.fixture";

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
  options: { back?: boolean; fitted?: boolean; menu?: boolean; drawn?: (page: Page) => Promise<void> } = {},
) => {
  const { back = false, fitted = true, menu = true, drawn } = options;
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = drawn ? server({ name, back, noMenu: !menu }) : { html: "", script: "" };
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}${icons()}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    if (drawn) await drawn(page);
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
      // cut at the end of its line, or after its last line (two on the phone)
      cut: name.scrollWidth > name.clientWidth + 0.5 || name.scrollHeight > name.clientHeight + 0.5,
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
    { menu: false },
  );
}, 30_000);

// On the phone a record's name takes a second line before it ends in "…"; its deeds fold only for a name that two
// lines cannot hold (bar-fold.ts tries the width a fold leaves it), and the head keeps the height the server's page
// drew it in. A word of about 200 px wraps beside four deeds there and would take one line once they fold; a surname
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
const lines = (page: Page) =>
  page.evaluate(() => {
    const title = document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!;
    // the lines its words take (not the height it keeps from the server's page)
    const words = document.createRange();
    words.selectNodeContents(title);
    const tops = new Set([...words.getClientRects()].filter((box) => box.width > 0).map((box) => Math.round(box.top)));
    return { lines: Math.min(tops.size, 2), title: title.title };
  });

for (const width of [320, 390])
  test(`${width}: a long name takes two lines, then "…"; its deeds fold only for a name two lines cannot hold`, async () => {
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
          // cut only where nothing more can fold
          if (head.cut) expect(head.shown).toEqual(["Weitere Aktionen"]);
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
    // beside a deed on a phone of 390 px, the surname whole there too; the longest is cut after two lines with only its
    // "…" beside it
    expect({
      short: [found.Gateway!.lines, found.Gateway!.cut, found.Gateway!.shown >= 3],
      // (at 320 px no fold leaves the word its 200 px: it breaks inside itself only then, and is not cut)
      word: width < 390 ? [found.Ersatzteilversorgung!.cut] : [found.Ersatzteilversorgung!.lines, found.Ersatzteilversorgung!.cut],
      invoice: [invoice.lines, invoice.cut, width < 390 || invoice.shown > 1],
      hyphen: width < 390 || !found[hyphen]!.cut,
      longest: found[names.at(-1)!],
    }).toEqual({
      short: [1, false, true],
      word: width < 390 ? [false] : [1, false],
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
    "Ersatzteilversorgung",
    async (page) => {
      // the word wrapped on the server's page beside four deeds: its name keeps that height after the fold
      const kept = await height(page);
      expect(kept.height).toBe(2 * kept.line);
      await page.evaluate(() => window.__foldRename!("Gateway"));
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2-ohead-top .k2-record-title")!.style.minHeight === "");
      await settled(page);
      const now = await height(page);
      expect(now.height).toBe(now.line);
    },
    { drawn: async () => {} },
  );
});

test("1440: the name stays on one line and says itself whole under the pointer", async () => {
  let before = { height: 0, facts: 0 };
  await withPage(
    1440,
    `${long} ${long}`,
    async (page) => {
      const head = await row(page, ".k2-ohead-top");
      const told = await lines(page);
      expect({ lines: told.lines, title: told.title, place: await place(page), cut: head.cut, shown: head.shown }).toEqual({
        lines: 1,
        title: `${long} ${long}`,
        place: before,
        cut: true,
        shown: ["Weitere Aktionen"],
      });
    },
    {
      drawn: async (page) => {
        before = await place(page);
      },
    },
  );
});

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
