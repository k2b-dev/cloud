import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tabs-links.client";

// `Tabs links`: the places a record leads to stand after its views, behind one quiet line with the tabs' 24 px on each
// side (test/v2-tabs-links.client.tsx). Without room they hide first, whole tab by whole tab, into "More", where a line
// parts them from hidden views too; the line hides with the first link. `TABS_LINKS_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const shots = process.env.TABS_LINKS_SHOTS;
const order = ["Übersicht", "Verlauf", "Kunde", "Quelle"];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tabs-links.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page, query = "") => {
  await page.route("http://tabs-links.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  await page.goto(`http://tabs-links.test/${query}`);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** The room of the tabs set to `width`, measured again in the frames after. */
const room = (page: Page, width: number) =>
  page.evaluate(
    (width) =>
      new Promise<void>((done) => {
        document.querySelector<HTMLElement>("#room")!.style.width = `${width}px`;
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      }),
    width,
  );

/** What stands in the row: the shown tabs by name, the line, the count of "More" and whether a tab is cut. */
const row = (page: Page) =>
  page.evaluate(() => {
    const name = (tab: Element) =>
      Array.from(tab.childNodes)
        .find((part) => part.nodeType === Node.TEXT_NODE && part.textContent?.trim())
        ?.textContent?.trim() ?? "";
    const strip = document.querySelector(".k2-tabs")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll<HTMLElement>(".k2-tabs > .k2-tab"));
    const shown = tabs.filter((tab) => !tab.hasAttribute("data-overflow"));
    const divided = tabs.find((tab) => tab.hasAttribute("data-divided"));
    const line = divided ? getComputedStyle(divided, "::before") : undefined;
    // "Mehr" stays in the page, hidden, while every tab has room
    const more = document.querySelector(".k2-tabs-nav > .k2-tab[data-k2-more]:not([hidden])");
    return {
      shown: shown.map(name),
      divided: divided ? name(divided) : null,
      line: line ? { width: line.width, height: line.height, shown: !divided!.hasAttribute("data-overflow") } : null,
      more: more ? (more.querySelector(".k2-tab-count")?.textContent ?? "") : null,
      cut: shown.some((tab) => tab.getBoundingClientRect().right > strip.right + 0.5),
    };
  });

/** The entries of the open "More" in their order, a line as "|". */
const entries = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="separator"]'), (entry) =>
      entry.getAttribute("role") === "separator"
        ? "|"
        : Array.from(entry.querySelectorAll(".k2-mi-label"), (label) => label.textContent?.trim()).join("") ||
          entry.textContent?.trim() ||
          "",
    ),
  );

test("links stand after the views behind one line with 24 px on each side, and the focus ring keeps to the link's words", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    expect(await row(page)).toEqual({
      shown: order,
      divided: "Kunde",
      line: { width: "1px", height: "16px", shown: true },
      more: null,
      cut: false,
    });
    const gaps = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll<HTMLElement>(".k2-tabs > .k2-tab"));
      const link = tabs.find((tab) => tab.hasAttribute("data-divided"))!;
      const before = tabs[tabs.indexOf(link) - 1]!.getBoundingClientRect();
      const box = link.getBoundingClientRect();
      const word = Array.from(link.childNodes).find((part) => part.nodeType === Node.TEXT_NODE && part.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(word);
      // the line is the link's first part, 1 px at its start
      return { before: box.left - before.right, after: range.getBoundingClientRect().left - (box.left + 1) };
    });
    expect(Math.round(gaps.before)).toBe(24);
    expect(Math.round(gaps.after)).toBe(24);
    // a link is a link, named with what its symbol says
    const kunde = page.getByRole("link", { name: /^Kunde.*öffnet eine andere Seite$/ });
    expect(await kunde.getAttribute("href")).toBe("#kunde");
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.locator("#room").screenshot({ path: join(shots, "tabs-links-light-640.png") });
    }
    // reached by the Tab key: the focus ring lies around the words, after the line and the room behind it
    await page.getByRole("button", { name: /Verlauf/ }).focus();
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await kunde.evaluate((element) => element === document.activeElement)).toBe(true);
    const ring = await kunde.evaluate((element) => {
      const style = getComputedStyle(element, "::after");
      return { shadow: style.boxShadow, start: style.left, end: style.right };
    });
    expect(ring.shadow).toContain("0px 0px 0px 3px");
    // 3 px before the words, which start 25 px after the tab's edge, and 3 px after them
    expect([ring.start, ring.end]).toEqual(["22px", "-3px"]);
    if (shots) await page.locator("#room").screenshot({ path: join(shots, "tabs-links-focus-light-640.png") });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("without room the links hide first, whole, with their line, and More parts hidden links from hidden views", async () => {
  const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    const found = new Map<number, number>();
    for (let width = 640; width >= 120; width -= 8) {
      await room(page, width);
      const now = await row(page);
      // the open view is first, so what shows is always the start of the order
      expect(now.shown).toEqual(order.slice(0, now.shown.length));
      expect(now.cut).toBe(false);
      expect(now.line?.shown).toBe(now.shown.includes("Kunde"));
      const hidden = order.length - now.shown.length;
      expect(now.more).toBe(hidden > 0 ? `+${hidden}` : null);
      if (!found.has(now.shown.length)) found.set(now.shown.length, width);
    }
    // the steps on the way: all four, without both links, and the open view alone ("More" coming may take "Quelle" and
    // "Kunde" in one step)
    expect([4, 2, 1].every((shown) => found.has(shown))).toBe(true);
    const more = page.locator(".k2-tabs-nav > .k2-tab[data-k2-more]");
    for (const [shown, expected] of [
      [2, ["Kunde", "Quelle"]],
      [1, ["Verlauf", "|", "Kunde", "Quelle"]],
    ] as const) {
      await room(page, found.get(shown)!);
      await settled(page);
      if (shots && shown === 1) await page.locator("#room").screenshot({ path: join(shots, "tabs-links-folded-light-narrow.png") });
      await more.click();
      await page.locator('[role="menu"]').waitFor();
      const said = await entries(page);
      expect(said.map((entry) => (entry === "|" ? entry : order.find((name) => entry.startsWith(name))))).toEqual([...expected]);
      if (shots && shown === 1) await page.screenshot({ path: join(shots, "tabs-links-more-light-narrow.png") });
      await page.keyboard.press("Escape");
      await page.locator('[role="menu"]').waitFor({ state: "hidden" });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 90_000);

// pictures at 1440 and 390: before, the four tabs in one flat row as a screen had to give them; after, with `links`
if (shots)
  for (const width of [1440, 390])
    test(`pictures at ${width} px, before and after`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 200 } });
      try {
        mkdirSync(shots, { recursive: true });
        for (const [state, query] of [
          ["before", "?flat"],
          ["after", ""],
        ] as const) {
          await open(page, query);
          await room(page, width);
          await settled(page);
          await page.locator("#room").screenshot({ path: join(shots, `tabs-links-${state}-light-${width}.png`) });
        }
      } finally {
        await page.close();
      }
    }, 30_000);
