import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-head-place.client";
import type { Place } from "../../test/v2-record-head-place.fixture";
import { foldScript } from "./fold-prepaint";

// The head of a list and of an opened record (#7606): 56 px, or 96 px with a row for its tabs; heads beside each other
// end on one line; what has no room in a record's head stands in the white row under it, and nothing is gone. The
// server's page stands as the live one does, and nothing jumps while the page scrolls or changes its width.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
const fontFile = (weight: number) =>
  readFileSync(resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`));
const weights = [400, 500, 600];
const face = (weight: number, source: string) =>
  `@font-face { font-family: "Onest"; font-weight: ${weight}; src: url(${source}) format("woff2"); font-display: swap; }`;
const inline = weights.map((weight) => face(weight, `data:font/woff2;base64,${fontFile(weight).toString("base64")}`)).join("");
const fontHost = "https://k2-fonts.test";
const late = weights.map((weight) => face(weight, `${fontHost}/${weight}.woff2`)).join("");

let browser: Browser;
let client: string;
let render: (props: Place) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-record-head-place-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-record-head-place.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-place.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

type Open = { width: number; height?: number; zoom?: number; live?: boolean; fonts?: "inline" | "late"; slow?: number; app?: string };
const withPage = async (
  props: Place,
  { width, height = width < 1024 ? 844 : 900, zoom = 1, live = true, fonts = "inline", slow, app }: Open,
  run: (page: Page, hydrate: () => Promise<void>, release: () => void) => Promise<void>,
) => {
  // a zoom of 125 % gives the page fewer CSS pixels of more screen pixels each
  const page = await browser.newPage({
    viewport: { width: Math.round(width / zoom), height: Math.round(height / zoom) },
    deviceScaleFactor: zoom,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  if (fonts === "late")
    await page.route(`${fontHost}/**`, async (route) => {
      await held;
      await route.fulfill({
        contentType: "font/woff2",
        body: fontFile(Number(/(\d+)\.woff2/.exec(route.request().url())?.[1])),
        headers: { "access-control-allow-origin": "*" },
      });
    });
  if (slow && browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: slow });
  }
  const server = render(props);
  const hydrate = async () => {
    await page.evaluate((props) => {
      window.__placeProps = props;
    }, props);
    await page.addScriptTag({ content: client });
    // an error of the page says why it did not come alive, rather than a wait that ends
    expect(errors).toEqual([]);
    await page.waitForFunction(() => window.__placeLive === true);
    await settled(page);
  };
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<script>${foldScript}</script><style>${fonts === "late" ? late : inline}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${app ? ` style="--k2-app: ${app}"` : ""}><div id="root">${server.html}</div></body></html>`,
      { waitUntil: fonts === "late" ? "commit" : "load" },
    );
    if (fonts === "inline") await settled(page);
    if (live) await hydrate();
    await run(page, hydrate, release);
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.close();
  }
};

/** Where the parts of the heads stand, by their words: what a person would see move. */
const places = (page: Page) =>
  page.evaluate(() => {
    const found: Record<string, number[]> = {};
    for (const part of document.querySelectorAll<HTMLElement>(
      ".k2-ohead, .k2-ohead-top > *, .k2-ohead-end > *, .k2-ohead-more, .k2-ohead-fact > *, .k2-ohead-deeds > *, .k2-ohead-rest > *, .k2-ohead-whole > *, .k2-tab, [data-slot='head'] > .k2-bar, .k2-bar-start > *, .k2-bar-end > *, .k2-row:nth-child(-n + 3), .k2-table thead th",
    )) {
      if (!part.checkVisibility({ visibilityProperty: true })) continue;
      const box = part.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const name = `${part.className.split(" ")[0]} ${(part.textContent ?? "").trim().slice(0, 40)}`;
      found[name in found ? `${name} (again)` : name] = [box.left, box.top, box.width, box.height].map(
        (value) => Math.round(value * 10) / 10,
      );
    }
    return found;
  });
/** The parts that stand elsewhere by more than half a pixel, or only on one of the two. */
const moved = (before: Record<string, number[]>, after: Record<string, number[]>) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name) => {
    const [from, to] = [before[name], after[name]];
    return from && to && from.every((value, index) => Math.abs(value - to[index]!) <= 0.5) ? [] : [`${name}: ${from} → ${to}`];
  });

/** The lower edge of each pane's head, its height and the colour of its ground. */
const heads = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-pane")].flatMap((pane) => {
      const own = pane.querySelector(':scope > .k2-scroll > [data-slot="head"] > .k2-ohead');
      const bar = pane.querySelector(":scope > [data-slot]:first-child > :is(.k2-bar, .k2-tabs-nav)");
      const top = pane.getBoundingClientRect().top;
      if (own) {
        const parts = [own, ...own.children].map((part) => part.getBoundingClientRect()).filter((box) => box.height > 0);
        return [{ kind: "record", height: Math.max(...parts.map((box) => box.bottom)) - top }];
      }
      if (!bar) return [];
      // a head with a toolbar in a row of its own draws its line as a picture at its own height
      const block = bar.closest("[data-block]") && getComputedStyle(bar).gridTemplateRows.split(" ").length > 1;
      return [
        {
          kind: "list",
          height: block ? Number.parseFloat(getComputedStyle(bar).gridTemplateRows) + 1 : bar.getBoundingClientRect().height,
        },
      ];
    }),
  );

const frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

const long: Place = {
  name: "Genehmigung der Umstellung aller Außenstellen auf die neue Ablage für Verträge 27",
  meta: "Service request of the Northgate team for the year 2027, handed over by Erika Brandl",
  facts: 12,
  tabs: 6,
  actions: 5,
  kinds: 2,
};
const unbroken: Place = {
  name: "Genehmigungsverfahrensumstellungsprotokollablageverzeichnis2027GesamtfassungEndstand",
  facts: 4,
  tabs: 3,
  actions: 2,
};
const plain: Place = { name: "Service request 38", meta: "Erika Brandl · IT team", facts: 3, tabs: 4, actions: 2, kinds: 1 };
const bare: Place = { name: "Service request 38", sign: false };

for (const width of [1440, 1024])
  test(`${width} px: a list and the record beside it end on one line, whatever their heads hold, and opening moves nothing in the list`, async () => {
    for (const list of ["title", "tabs", "title-tabs", "filter", "filter-set", "status", "status-row", "search"] as const)
      for (const tabs of [0, 4])
        await withPage({ ...plain, tabs, list, closed: true }, { width }, async (page) => {
          const names = () =>
            page.evaluate(() =>
              [...document.querySelectorAll(".k2-pane:first-child [data-slot='head'] :is(.k2-t-lead, .k2-tab[aria-current])")].map(
                (part) => {
                  const box = part.getBoundingClientRect();
                  return [Math.round(box.left), Math.round(box.top), part.textContent];
                },
              ),
            );
          const before = await names();
          await page.evaluate(() => window.__place!.open(true));
          await settled(page);
          const all = await heads(page);
          // a name with its tabs has no room in a narrow list: the tabs have a row, also before an entry opens
          const height = tabs || list === "title-tabs" ? 96 : 56;
          const expected =
            list === "search"
              ? [{ kind: "record", height }]
              : [
                  { kind: "list", height },
                  { kind: "record", height },
                ];
          expect({ list, tabs, all }).toEqual({ list, tabs, all: expected });
          expect({ list, tabs, names: await names() }).toEqual({ list, tabs, names: before });
        });
  }, 90_000);

for (const width of [1440, 1024])
  test(`${width} px: beside an opened record the name of a list stays whole and its tabs stay, in a row of their own where they need it`, async () => {
    for (const [listName, listTabs, height] of [
      ["Shared links", 4, 96],
      ["Service requests", 3, 96],
      ["Inbox", 2, 56],
    ] as const)
      for (const listWidth of [340, 432])
        await withPage({ ...plain, tabs: 0, list: "title-tabs", listName, listTabs, listWidth, closed: true }, { width }, async (page) => {
          const read = () =>
            page.evaluate(() => {
              const name = document.querySelector<HTMLElement>(".k2-bar-start > .k2-t-lead")!;
              const tab = document.querySelector(".k2-bar-start .k2-tab")!.getBoundingClientRect();
              const box = name.getBoundingClientRect();
              const row = document.querySelector(".k2-bar-start .k2-tabs-nav")!.getBoundingClientRect();
              return {
                name: [box.left, box.top].map(Math.round),
                whole: name.scrollWidth <= name.clientWidth,
                tab: [tab.left, tab.top].map(Math.round),
                under: row.top >= box.bottom,
                row: Math.round(row.height),
                shown: [...document.querySelectorAll(".k2-bar-start .k2-tabs > .k2-tab:not([data-overflow])")].length,
              };
            });
          const before = await read();
          expect({ listName, ...before }).toMatchObject({ listName, whole: true, under: height === 96, shown: listTabs });
          if (height === 96) expect(before.row).toBe(41);
          await page.evaluate(() => window.__place!.open(true));
          await settled(page);
          const { shown, ...after } = await read();
          const { shown: all, ...closed } = before;
          expect({ listName, listWidth, ...after }).toEqual({ listName, listWidth, ...closed });
          expect({ listName, listWidth, left: all - shown <= 1 }).toEqual({ listName, listWidth, left: true });
          expect(await heads(page)).toEqual([
            { kind: "list", height },
            { kind: "record", height },
          ]);
        });
  }, 90_000);

test("the tabs of a list that stands alone are beside its name while both fit, and under it where they do not", async () => {
  await withPage({ list: "title-tabs", alone: true, listTabs: 6 }, { width: 1440 }, async (page) => {
    for (const [width, height] of [
      [1440, 56],
      [1024, 56],
      [700, 96],
      [620, 96],
      [1440, 56],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const whole = await page.locator(".k2-bar-start > .k2-t-lead").evaluate((name) => name.scrollWidth <= name.clientWidth);
      expect({ width, heads: await heads(page), whole }).toEqual({ width, heads: [{ kind: "list", height }], whole: true });
    }
  });
}, 60_000);

test("390 px: every head is 56 px, or 96 px with tabs; only a name of two lines over tabs makes it higher", async () => {
  const at = async (props: Place) => {
    let found: Awaited<ReturnType<typeof heads>> = [];
    await withPage(props, { width: 390 }, async (page) => {
      found = await heads(page);
    });
    return found;
  };
  expect(await at({ ...plain, tabs: 0 })).toEqual([{ kind: "record", height: 56 }]);
  expect(await at(plain)).toEqual([{ kind: "record", height: 96 }]);
  expect(await at({ ...long, tabs: 0 })).toEqual([{ kind: "record", height: 56 }]);
  const [high] = await at({ ...long, meta: undefined });
  expect(high!.height).toBeGreaterThan(96);
  expect(high!.height).toBeLessThan(104);
  for (const [list, height] of [
    ["title", 56],
    ["tabs", 56],
    ["title-tabs", 96],
    ["filter", 56],
    ["status-row", 56],
  ] as const)
    expect({ list, heads: await at({ list, closed: true }) }).toEqual({ list, heads: [{ kind: "list", height }] });
}, 60_000);

test("the facts stand all beside the name or all in the white row, in the order of the application, and the row scrolls away", async () => {
  for (const [width, props, beside] of [
    [1440, plain, true],
    [1440, { ...plain, facts: 12 }, false],
    [1440, long, false],
    [1024, { ...plain, facts: 6 }, false],
    [390, plain, false],
  ] as const)
    await withPage({ ...props, back: true }, { width }, async (page) => {
      const read = () =>
        page.evaluate(() => {
          const head = document.querySelector(".k2-ohead")!;
          const row = (head.querySelector(".k2-ohead-top") ?? head).getBoundingClientRect();
          const facts = [...document.querySelectorAll(".k2-ohead-fact")].map((fact) => fact.getBoundingClientRect());
          return {
            marked: document.querySelector(".k2-ohead-more")!.hasAttribute("data-k2-beside"),
            inHead: facts.map((fact) => fact.top >= row.top && fact.bottom <= row.bottom),
            inOrder: facts.every((fact, index) => index === 0 || fact.top > facts[index - 1]!.top || fact.left > facts[index - 1]!.left),
            inside: facts.every((fact) => fact.left >= 0 && fact.right <= innerWidth),
          };
        });
      const start = await read();
      const all = Array.from({ length: props.facts! }, () => beside);
      expect({ width, facts: props.facts, ...start }).toEqual({
        width,
        facts: props.facts,
        marked: beside,
        inHead: all,
        inOrder: true,
        inside: true,
      });
      await page.evaluate(() => {
        document.querySelector(".k2-pane > .k2-scroll[data-head]")!.scrollTop = 600;
      });
      await frames(page);
      const gone = await page.evaluate(() => {
        const row = document.querySelector(".k2-ohead-more")!.getBoundingClientRect();
        return row.height === 0 || row.bottom <= 0;
      });
      expect({ width, gone }).toEqual({ width, gone: true });
      // beside the name they stay with the head
      if (beside) expect(await read()).toEqual(start);
    });
}, 60_000);

/** What stands over each other in a record's head, and where its content begins. */
const stands = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => element.getBoundingClientRect();
    const words = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const facts = [...document.querySelectorAll(".k2-ohead-fact > dd, .k2-ohead-fact > dt")].map(words);
    const others = [...document.querySelectorAll(".k2-ohead-end > *, .k2-ohead-name > *")]
      .filter((part) => part.getClientRects().length > 0)
      .map(box);
    const meta = document.querySelector<HTMLElement>(".k2-ohead-meta")!;
    return {
      beside: document.querySelector(".k2-ohead-more")!.hasAttribute("data-k2-beside"),
      over: facts.some((fact) =>
        others.some((other) => fact.left < other.right && fact.right > other.left && fact.top < other.bottom && fact.bottom > other.top),
      ),
      content: Math.round(box(document.querySelector(".k2-row")!).top),
      title: meta.title,
      whole: document.querySelector(".k2-ohead-whole > span")!.textContent,
    };
  });

test("a fact or a quiet line whose part changes on its own never lies over anything, and its tooltip is its text", async () => {
  const wordy = "Waiting for the answer of the team at the north gate, which reads the request on Monday";
  const line = `${wordy}, and then hands it over to the warehouse in hall 4 and to everyone who reads along there`;
  for (const width of [1440, 1100])
    await withPage({ ...plain, tabs: 0, facts: 3, live: true }, { width }, async (page) => {
      expect(await stands(page)).toMatchObject({ beside: true, over: false });
      // nobody types in the record: a value that loads late is read whole
      await page.evaluate((words) => window.__place!.say(`${words} ${words}`), wordy);
      await settled(page);
      expect({ width, ...(await stands(page)) }).toMatchObject({ width, beside: false, over: false });
      expect(await page.locator(".k2-ohead-fact[data-k2-cut]").count()).toBe(0);
    });
  for (const width of [1440, 1100, 390])
    await withPage({ ...plain, tabs: 0, facts: 3, live: true }, { width }, async (page) => {
      for (const words of [`${line} ${line}`, `Second: ${line} ${line}`]) {
        await page.evaluate((words) => window.__place!.quiet(words), words);
        await settled(page);
        expect({ width, ...(await stands(page)) }).toMatchObject({ width, over: false, title: words, whole: width === 390 ? words : "" });
      }
    });
}, 60_000);

test("a value that changes keeps the facts where they stand, and words it declares move nothing at any width", async () => {
  await withPage({ ...plain, tabs: 0, facts: 3, live: true }, { width: 1440 }, async (page) => {
    const say = async (words: string) => {
      await page.evaluate((words) => window.__place!.say(words), words);
      await settled(page);
      return stands(page);
    };
    // the narrowest page on which the facts stand beside the name
    let width = 1440;
    for (; width > 1024; width -= 4) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      if (!(await stands(page)).beside) break;
    }
    await page.setViewportSize({ width: width + 4, height: 900 });
    await settled(page);
    const start = await stands(page);
    expect({ width, ...start }).toMatchObject({ width, beside: true, over: false });
    expect(await say("Active 1")).toEqual(start);
    // longer than the room: all of them go to the row, and shorter words do not bring them back under the reader
    const row = await say("Active and waiting for the warehouse");
    expect(row).toMatchObject({ beside: false, over: false });
    expect(await say("Active")).toEqual(row);
    // a new width decides anew
    await page.setViewportSize({ width: 1440, height: 900 });
    await settled(page);
    expect(await stands(page)).toMatchObject({ beside: true, over: false });
  });
  const reserve = ["Active", "Waiting for the answer", "Not saved yet"];
  await withPage({ ...plain, tabs: 0, facts: 4, live: true, reserve }, { width: 1440 }, async (page) => {
    for (let width = 1984; width >= 400; width -= width > 1024 ? 48 : 104) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const start = await stands(page);
      for (const words of [...reserve.slice(1), "Active"]) {
        await page.evaluate((words) => window.__place!.say(words), words);
        await settled(page);
        expect({ width, words, ...(await stands(page)) }).toEqual({ width, words, ...start });
      }
    }
  });
}, 90_000);

/** Where the field that has the focus stands, and what lies over each other or ends unseen in the head. */
const underTyping = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => element.getBoundingClientRect();
    const facts = [...document.querySelectorAll<HTMLElement>(".k2-ohead-fact")];
    const ends = [...document.querySelectorAll(".k2-ohead-end > *")].filter((part) => part.getClientRects().length > 0).map(box);
    const name = box(document.querySelector(".k2-ohead-name")!);
    const line = document.querySelector(".k2-ohead-more")!;
    return {
      top: Math.round(box(document.activeElement!).top * 10) / 10,
      beside: line.hasAttribute("data-k2-beside"),
      clear: facts.every((fact, index) => {
        const own = box(fact);
        const before = index === 0 ? undefined : box(facts[index - 1]!);
        return (
          own.right <= innerWidth &&
          (!before || own.left >= before.right || own.top >= before.bottom) &&
          [...ends, name].every((other) => own.right <= other.left || own.left >= other.right || own.top >= other.bottom)
        );
      }),
      // a value that is cut says so, and its tooltip holds the whole of it
      told: facts.every((fact) => {
        const value = fact.querySelector<HTMLElement>("dd")!;
        return value.scrollWidth <= value.clientWidth || (fact.hasAttribute("data-k2-cut") && value.title === value.textContent);
      }),
    };
  });

test("while a person types in a record, nothing under its head moves, whatever a value, its name or its quiet line becomes", async () => {
  const words = "Delivery note B-2207, second part, for the workshop in hall 4 behind the north gate, without the two pumps";
  for (const facts of [3, 9])
    for (const width of [1440, 1180, 1040, 700, 390])
      await withPage({ ...plain, tabs: 0, facts, live: true, content: "fields" }, { width }, async (page) => {
        await page.getByRole("textbox", { name: "Field 1", exact: true }).focus();
        await settled(page);
        const start = await underTyping(page);
        expect({ width, facts, ...start }).toMatchObject({ width, facts, clear: true, told: true });
        for (const part of ["say", "rename", "quiet"] as const)
          for (let length = 6; length <= words.length; length += 14) {
            await page.evaluate(([part, text]) => window.__place![part](text), [part, words.slice(0, length)] as const);
            await settled(page);
            expect({ width, facts, part, length, ...(await underTyping(page)) }).toEqual({ width, facts, part, length, ...start });
          }
        // shorter words leave no gap either
        await page.evaluate(() => {
          window.__place!.say("A");
          window.__place!.rename("B");
          window.__place!.quiet("C");
        });
        await settled(page);
        expect({ width, facts, ...(await underTyping(page)) }).toEqual({ width, facts, ...start });
        // once nobody is in the record, another name is another record: everything finds its place anew, with every word whole
        await page.evaluate((text) => {
          (document.activeElement as HTMLElement).blur();
          window.__place!.say(text);
          window.__place!.rename("Service request 39");
        }, words);
        await settled(page);
        expect(await page.locator(".k2-ohead-fact[data-k2-cut]").count()).toBe(0);
        // and only this moved it
        await page.evaluate(() => window.__place!.say("Active"));
      });
}, 90_000);

test("a record drawn anew after a save keeps the form of its head while a person is in a field", async () => {
  const words = "Delivery note B-2207, second part, for the workshop in hall 4 behind the north gate";
  for (const [width, facts] of [
    [1180, 3],
    [1040, 9],
    [390, 3],
  ] as const)
    await withPage({ ...plain, tabs: 0, facts, live: true, content: "fields" }, { width }, async (page) => {
      await page.getByRole("textbox", { name: "Field 1", exact: true }).focus();
      await settled(page);
      const start = await underTyping(page);
      await page.evaluate((words) => {
        window.__place!.say(words);
        window.__place!.rename(words);
      }, words);
      await settled(page);
      await page.evaluate(() => window.__place!.again());
      await settled(page);
      expect({ width, facts, ...(await underTyping(page)) }).toEqual({ width, facts, ...start });
      // with nobody in a field the record drawn anew shows every word
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await page.evaluate(() => window.__place!.again());
      await settled(page);
      expect(await page.locator(".k2-ohead-fact[data-k2-cut]").count()).toBe(0);
    });
}, 60_000);

test("a count that grows in a tab moves no head: the tabs stay beside the name or under it", async () => {
  await withPage({ list: "title-tabs", alone: true, listTabs: 6 }, { width: 1024 }, async (page) => {
    for (let width = 1000; width >= 700; width -= 20) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const start = await heads(page);
      for (const count of [7, 12345, 0]) {
        await page.evaluate((count) => window.__place!.count(count), count);
        await settled(page);
        expect({ width, count, heads: await heads(page) }).toEqual({ width, count, heads: start });
      }
    }
  });
}, 60_000);

test("the panes of a split under a record scroll on their own while no white row stands over them, else the record scrolls", async () => {
  for (const [facts, deeds, own] of [
    [0, false, true],
    [3, false, true],
    [12, false, false],
    [3, true, false],
  ] as const)
    await withPage({ ...plain, tabs: 0, facts, deeds, content: "split" }, { width: 1440, live: false }, async (page, hydrate) => {
      const scrolls = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-scroll")].map((column) => {
            column.scrollTop = 100;
            const moved = column.scrollTop > 0;
            column.scrollTop = 0;
            return moved;
          }),
        );
      const expected = own ? [false, true, true] : [true, false, false];
      expect({ facts, deeds, server: await scrolls() }).toEqual({ facts, deeds, server: expected });
      await hydrate();
      expect({ facts, deeds, live: await scrolls() }).toEqual({ facts, deeds, live: expected });
      if (facts !== 3 || deeds) return;
      // a window without room for the facts gives them their row, and the record scrolls in one piece
      await page.setViewportSize({ width: 1024, height: 900 });
      await page.evaluate(() => document.querySelector(".k2-ohead-end")!.append("x".repeat(60)));
      await settled(page);
      expect(await scrolls()).toEqual([true, false, false]);
    });
}, 60_000);

test("without facts, deeds, steps, a note or a problem there is no white row; each of them alone has one", async () => {
  for (const width of [1440, 390])
    for (const [props, there] of [
      [bare, false],
      [{ ...bare, tabs: 3, actions: 2 }, false],
      [{ ...bare, deeds: true }, true],
      [{ ...bare, steps: true }, true],
      [{ ...bare, note: true }, true],
      [{ ...bare, problem: true }, true],
      [{ ...plain, deeds: true, note: true }, true],
    ] as const)
      await withPage(props, { width }, async (page) => {
        const found = await page.evaluate(() => {
          const head = document.querySelector(".k2-ohead")!;
          const last = head.querySelector(".k2-ohead-tabs") ?? (head.getClientRects().length ? head : head.querySelector(".k2-ohead-top")!);
          const content = document.querySelector(".k2-scroll[data-head] > .k2-list")!.getBoundingClientRect().top;
          return Math.round(content - Math.max(last.getBoundingClientRect().bottom, head.getBoundingClientRect().bottom));
        });
        expect({ width, props, there: found > 1 }).toEqual({ width, props, there });
      });
}, 60_000);

test("nothing of a long head is gone: each word stands whole somewhere, a cut name in its tooltip and on the phone in the row", async () => {
  for (const width of [1440, 1024, 390])
    for (const props of [long, unbroken, { ...long, tabs: 0 }, { ...long, list: "title" as const }])
      await withPage({ ...props, note: true, problem: true, deeds: true, steps: true }, { width }, async (page) => {
        const found = await page.evaluate(() => {
          const pane = document.querySelector(".k2-pane:has(> .k2-scroll[data-head])")!;
          const shown = (element: Element | null | undefined) => {
            const box = element?.getBoundingClientRect();
            return !!box && box.width > 1 && box.height > 1 && element!.checkVisibility({ visibilityProperty: true });
          };
          const edge = pane.getBoundingClientRect();
          const name = pane.querySelector<HTMLElement>(".k2-record-title")!;
          const meta = pane.querySelector<HTMLElement>(".k2-ohead-meta");
          const whole = pane.querySelector(".k2-ohead-whole")!;
          const cut = (element: HTMLElement) =>
            element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 8;
          const row = [...whole.children].filter(shown).map((part) => part.textContent);
          return {
            title: name.title,
            name: !cut(name) || row.includes(name.textContent),
            meta: !meta || (shown(meta) && !cut(meta)) || row.includes(meta.textContent) || meta.title === meta.textContent,
            facts: [...pane.querySelectorAll(".k2-ohead-fact")].every(shown),
            rest: [".k2-ohead-deeds .k2-btn", ".k2-ohead-steps", ".k2-ohead-problem", ".k2-ohead-note"].every((part) =>
              shown(pane.querySelector(part)),
            ),
            outside: [...pane.querySelectorAll(".k2-ohead-top > *, .k2-ohead-fact, .k2-tab, .k2-ohead-rest > *")]
              .filter((part) => shown(part) && !part.hasAttribute("data-overflow"))
              .filter((part) => part.getBoundingClientRect().right > edge.right + 1 || part.getBoundingClientRect().left < edge.left - 1)
              .map((part) => part.className),
          };
        });
        const phone = width < 1024;
        expect({ width, props, ...found, name: found.name || !phone }).toEqual({
          width,
          props,
          title: props.name!,
          name: true,
          meta: true,
          facts: true,
          rest: true,
          outside: [],
        });
      });
}, 90_000);

test("tabs stand 24 px apart and from the name, move closer together down to 16 px, and only then go into the menu", async () => {
  await withPage({ list: "title-tabs", listName: "Inbox", listTabs: 2, closed: true }, { width: 1440 }, async (page) => {
    const gap = await page.evaluate(() => {
      const name = document.querySelector(".k2-bar-start > .k2-t-lead")!.getBoundingClientRect();
      const [first, second] = [...document.querySelectorAll(".k2-tab:not([data-k2-more])")].map((tab) => tab.getBoundingClientRect());
      return [first!.left - name.right, second!.left - first!.right].map(Math.round);
    });
    expect(gap).toEqual([24, 24]);
  });
  await withPage({ name: "Service request 38", tabs: 6, back: true }, { width: 800 }, async (page) => {
    const seen: { gap: number; more: boolean; tabs: number }[] = [];
    for (let width = 760; width >= 380; width -= 10) {
      await page.setViewportSize({ width, height: 844 });
      await settled(page);
      seen.push(
        await page.evaluate(() => {
          const row = document.querySelector(".k2-ohead-tabs .k2-tabs")!.getBoundingClientRect();
          const tabs = [...document.querySelectorAll(".k2-tabs > .k2-tab")]
            .map((tab) => tab.getBoundingClientRect())
            .filter((tab) => tab.width > 0 && tab.top < row.bottom - 4 && tab.top >= row.top - 4);
          const more = document.querySelector<HTMLElement>(".k2-tab[data-k2-more]");
          return {
            gap: tabs.length > 1 ? tabs[1]!.left - tabs[0]!.right : 24,
            more: !!more && !more.hidden && more.getClientRects().length > 0,
            tabs: tabs.length,
          };
        }),
      );
    }
    expect(Math.round(seen[0]!.gap)).toBe(24);
    for (const { gap } of seen) expect({ gap, fits: gap > 15.9 && gap < 24.1 }).toEqual({ gap, fits: true });
    // a row that is short of room moves its tabs first: none leaves while they stand further apart than 16 px
    for (const { gap, more } of seen.filter((each) => each.more && each.tabs > 1))
      expect({ more, gap: Math.round(gap) }).toEqual({ more, gap: 16 });
    expect(seen.some(({ gap, more }) => !more && gap > 16.5 && gap < 23.5)).toBe(true);
    expect(seen.some(({ more }) => more)).toBe(true);
  });
}, 90_000);

test("the server's page is the page that comes alive, with its fonts at hand, at 125 % and on a slow machine", async () => {
  for (const width of [390, 1024, 1440])
    for (const props of [
      plain,
      long,
      unbroken,
      { ...plain, meta: "link" },
      { ...plain, list: "title-tabs" },
      { ...plain, list: "filter", tabs: 0 },
    ] as Place[])
      for (const open of [{}, { zoom: 1.25 }, { slow: 6 }])
        await withPage(props, { width, live: false, ...open }, async (page, hydrate) => {
          const server = await places(page);
          await hydrate();
          expect({ width, props, open, moved: moved(server, await places(page)) }).toEqual({ width, props, open, moved: [] });
        });
}, 180_000);

test("fonts that come late leave the head as a page that had them from the start", async () => {
  for (const width of [390, 1024, 1440])
    for (const props of [plain, long] as Place[]) {
      let ready: Record<string, number[]> = {};
      await withPage(props, { width }, async (page) => {
        ready = await places(page);
      });
      await withPage(props, { width, live: false, fonts: "late" }, async (page, hydrate, release) => {
        // the heads keep their height while the fonts are on their way
        const before = await heads(page);
        release();
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        expect({ width, heads: await heads(page) }).toEqual({ width, heads: before });
        expect({ width, props, moved: moved(ready, await places(page)) }).toEqual({ width, props, moved: [] });
        await hydrate();
        expect({ width, props, moved: moved(ready, await places(page)) }).toEqual({ width, props, moved: [] });
      });
    }
}, 120_000);

test("in every frame, scrolled down and up, the head stands still and the content goes with the scroll alone", async () => {
  for (const width of [1440, 1024, 390])
    for (const content of ["rows", "table"] as const)
      await withPage({ ...plain, facts: 12, deeds: true, back: true, content }, { width }, async (page) => {
        const jumps = await page.evaluate(async () => {
          const column = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll[data-head]")!;
          const head = column.querySelector<HTMLElement>(".k2-ohead")!;
          const wide = innerWidth >= 1024;
          const stays = wide ? head : head.querySelector<HTMLElement>(".k2-ohead-tabs")!;
          const row = column.querySelector<HTMLElement>(".k2-ohead-more")!;
          const top = column.getBoundingClientRect().top;
          const first = {
            stays: stays.getBoundingClientRect().top - top,
            height: stays.getBoundingClientRect().height,
            row: row.getBoundingClientRect().top + column.scrollTop,
          };
          const found: string[] = [];
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          const way = [
            ...Array.from({ length: 60 }, (_, index) => index * 7),
            ...Array.from({ length: 30 }, (_, index) => 420 + index * 90),
          ];
          for (const to of [...way, ...way.toReversed()]) {
            column.scrollTop = to;
            await frame();
            const box = stays.getBoundingClientRect();
            const at = column.scrollTop;
            const expected = Math.max(0, first.stays - at);
            if (Math.abs(box.top - top - expected) > 0.6 || Math.abs(box.height - first.height) > 0.6)
              found.push(`head at ${at}: ${box.top - top}, not ${expected}`);
            if (Math.abs(row.getBoundingClientRect().top + at - first.row) > 0.6) found.push(`row at ${at}`);
          }
          return found.slice(0, 5);
        });
        expect({ width, content, jumps }).toEqual({ width, content, jumps: [] });
      });
}, 90_000);

test("through every width the head keeps its height, and the facts never lie over the name or the deeds", async () => {
  await withPage({ ...plain, facts: 5, back: true }, { width: 1440 }, async (page) => {
    for (let width = 1600; width >= 1024; width -= 16) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const found = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const facts = [...document.querySelectorAll(".k2-ohead-fact")].map((fact) => fact.getBoundingClientRect());
        const beside = document.querySelector(".k2-ohead-more")!.hasAttribute("data-k2-beside");
        return {
          height: box(".k2-ohead").height,
          clear: !beside || (facts[0]!.left >= box(".k2-ohead-name").right + 19 && facts.at(-1)!.right <= box(".k2-ohead-end").left - 31),
        };
      });
      expect({ width, ...found }).toEqual({ width, height: 96, clear: true });
    }
  });
}, 60_000);

// WebKit brings the line of words of a text field into view and not its frame around it, at the window's edge too: 8 px in
// a field of 36 px, 10 px in the phone's 44 px
const frameOfField = (width: number) => (browserName !== "webkit" ? 0 : width < 1024 ? 10 : 8);
test("what the Tab key reaches in the content comes to stand below the head, down and back up", async () => {
  for (const width of [1440, 390])
    await withPage({ ...plain, back: true, content: "fields" }, { width, height: 500 }, async (page) => {
      await page.locator(".k2-scroll[data-head] input").first().focus();
      for (const [key, times] of [
        ["Tab", 20],
        ["Shift+Tab", 18],
      ] as const)
        for (let step = 0; step < times; step++) {
          await page.keyboard.press(key);
          await settled(page);
          const found = await page.evaluate(() => {
            const head = document.querySelector(".k2-ohead")!;
            const stays = innerWidth >= 1024 ? head : head.querySelector(".k2-ohead-tabs")!;
            const focus = document.activeElement!.getBoundingClientRect();
            return { below: focus.top - stays.getBoundingClientRect().bottom, inView: focus.top < innerHeight };
          });
          expect({ width, key, step, ...found, clear: found.below >= -frameOfField(width) && found.inView }).toEqual({
            width,
            key,
            step,
            ...found,
            clear: true,
          });
        }
    });
}, 60_000);

test("the words of every head keep 4.5:1 on the ground of the app, also where the tabs stay over the content", async () => {
  for (const app of ["#2563eb", "#0e7490", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#64748b"])
    for (const width of [1440, 390])
      await withPage({ ...plain, list: "title-tabs" }, { width, app }, async (page) => {
        await page.evaluate(() => {
          document.querySelector(".k2-pane > .k2-scroll[data-head]")!.scrollTop = 400;
        });
        await frames(page);
        const low = await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const draw = canvas.getContext("2d", { willReadFrequently: true })!;
          const light = (colors: string[]) => {
            draw.clearRect(0, 0, 1, 1);
            for (const color of colors) {
              draw.fillStyle = color;
              draw.fillRect(0, 0, 1, 1);
            }
            const [r, g, b] = [...draw.getImageData(0, 0, 1, 1).data].map((value) => {
              const part = value / 255;
              return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const words = document.querySelectorAll(
            ".k2-record-title, .k2-ohead-meta, .k2-ohead-more[data-k2-beside] .k2-ohead-fact > *, .k2-ohead-tabs .k2-tab, [data-slot='head'] > .k2-bar .k2-tab, [data-slot='head'] > .k2-bar .k2-t-lead",
          );
          return [...words].flatMap((part) => {
            if (!part.checkVisibility() || part.getBoundingClientRect().width <= 1) return [];
            const head = part.closest(".k2-ohead-tabs, .k2-ohead-top, .k2-bar") ?? document.querySelector(".k2-ohead")!;
            const grounds = [
              "white",
              getComputedStyle(head.closest(".k2-ohead") ?? head).backgroundColor,
              getComputedStyle(head).backgroundColor,
            ];
            const [ink, ground] = [light([...grounds, getComputedStyle(part).color]), light(grounds)];
            const ratio = (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
            return ratio >= 4.5 && ground < 0.999
              ? []
              : [`${part.textContent}: ${ratio.toFixed(2)} on ${getComputedStyle(head).backgroundColor}`];
          });
        });
        expect({ app, width, low }).toEqual({ app, width, low: [] });
      });
}, 90_000);
