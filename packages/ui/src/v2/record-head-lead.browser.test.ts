import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { LeadCase } from "../../test/v2-record-head-lead.client";

// The emphasized fact of a record's head (`RecordFact.lead`, test/v2-record-head-lead.client.tsx): its amount stands
// whole on one line, its hint is as small as every other hint and shares the amount's baseline, and goes below it where
// the two do not fit side by side. Before, the hint took the amount's 18/24 and the amount broke before its "€" on the
// phone. A lead text that is longer than the head still wraps between its words. The page loads Onest, so both engines
// measure the same widths. `RECORD_HEAD_SCREENSHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const shots = process.env.RECORD_HEAD_SCREENSHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-head-lead.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, { search = "", scheme = "light" as "light" | "dark" } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 700 }, colorScheme: scheme });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://record-head-lead.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path === "/"
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"${scheme === "dark" ? ' class="dark"' : ""}><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          })
        : route.fulfill({ path: resolve(dist, `.${path}`) });
    });
    await page.goto(`http://record-head-lead.test/${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const give = async (page: Page, facts: LeadCase[]) => {
  await page.evaluate((given) => {
    window.__facts!(given);
  }, facts);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

/** What the lead fact looks like: its type, its lines and its place. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const fact = document.querySelector<HTMLElement>(".k2-ohead .k2-ohead-fact[data-lead]")!;
    const value = fact.querySelector<HTMLElement>(":scope > dd")!;
    const hint = value.querySelector<HTMLElement>(":scope > .k2-ohead-hint");
    const linesOf = (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter((rect) => rect.width > 0);
    };
    const context = document.createElement("canvas").getContext("2d")!;
    // where the first line of these words stands: the top of its box and the font's ascent
    const baseline = (node: Node, element: HTMLElement) => {
      context.font = `${getComputedStyle(element).fontWeight} ${getComputedStyle(element).fontSize} ${getComputedStyle(element).fontFamily}`;
      return linesOf(node)[0]!.top + context.measureText("0").fontBoundingBoxAscent;
    };
    const type = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return `${style.fontWeight} ${style.fontSize}/${style.lineHeight}`;
    };
    const text = [...value.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent !== "")!;
    const amount = linesOf(text);
    const words = hint ? linesOf(hint) : [];
    const boxes = [...document.querySelectorAll<HTMLElement>(".k2-ohead .k2-ohead-fact")].map((one) => one.getBoundingClientRect());
    const head = document.querySelector<HTMLElement>(".k2-ohead")!;
    const room = head.getBoundingClientRect();
    // every box of words stands inside its fact and inside the head
    const inside = [...head.querySelectorAll<HTMLElement>(".k2-ohead-fact")].every((one) => {
      const box = one.getBoundingClientRect();
      return (
        box.left >= room.left - 0.5 &&
        box.right <= room.right + 0.5 &&
        [...one.querySelectorAll("dt, dd")].every((part) =>
          linesOf(part).every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5),
        )
      );
    });
    const overlaps = boxes.some((one, index) =>
      boxes
        .slice(index + 1)
        .some(
          (two) => one.left < two.right - 0.5 && two.left < one.right - 0.5 && one.top < two.bottom - 0.5 && two.top < one.bottom - 0.5,
        ),
    );
    const sideways = [...document.querySelectorAll<HTMLElement>(".k2-pane, .k2-scroll, .k2-ohead, html")].some(
      (element) => element.scrollWidth > element.clientWidth + 0.5,
    );
    return {
      amount: type(value),
      hint: hint ? type(hint) : "",
      amountLines: new Set(amount.map((line) => Math.round(line.top))).size,
      hintLines: new Set(words.map((line) => Math.round(line.top))).size,
      /** The hint stands on the amount's line, after it. */
      beside: words.length > 0 && words[0]!.top < amount[0]!.bottom - 2 && words[0]!.left >= amount.at(-1)!.right,
      below: words.length > 0 && words[0]!.top >= amount.at(-1)!.bottom - 3 && Math.abs(words[0]!.left - amount[0]!.left) < 1,
      baselines: hint ? Math.abs(baseline(text, value) - baseline(hint.firstChild!, hint)) : 0,
      facts: boxes.map((box) => ({ top: Math.round(box.top), height: Math.round(box.height) })),
      head: Math.round(room.height),
      overlaps,
      inside,
      sideways,
    };
  });

const bids = (space: string): LeadCase[] => [
  { label: "Ends", value: "in 2 days" },
  { label: "Sold for", value: `142,00${space}€`, hint: "28 bids", lead: true },
];

for (const width of [320, 390, 1440])
  for (const [name, space] of [
    ["a normal space", " "],
    ["a non-breaking space", "\u00a0"],
  ] as const)
    test(`${width} px, ${name}: the amount and its small hint stand side by side on one baseline`, async () => {
      await withPage(width, async (page) => {
        await give(page, bids(space));
        const seen = await measure(page);
        expect(seen).toMatchObject({
          amount: "600 18px/24px",
          hint: "400 13px/20px",
          amountLines: 1,
          hintLines: 1,
          beside: true,
          overlaps: false,
          inside: true,
          sideways: false,
        });
        expect(seen.baselines).toBeLessThanOrEqual(1);
        // both facts on one row, the lead one 4 px higher than the other for its larger type
        expect(new Set(seen.facts.map((fact) => fact.top)).size).toBe(1);
        expect(seen.facts[1]!.height).toBe(43);
        if (shots && space === " ") await page.screenshot({ path: `${shots}/lead-${width}.png` });
      });
    });

for (const width of [320, 390])
  test(`${width} px: a long amount stays whole and a long hint goes below it`, async () => {
    await withPage(width, async (page) => {
      await give(page, [
        { label: "Ends", value: "in 2 days" },
        { label: "Highest bid", value: "1.234.567,89 €", hint: "incl. buyer's premium, shipping and insurance to Austria", lead: true },
      ]);
      const seen = await measure(page);
      expect(seen).toMatchObject({ amountLines: 1, below: true, overlaps: false, inside: true, sideways: false });
      expect(seen.hint).toBe("400 13px/20px");
    });
  });

test("every width from 320 to 420 px: no broken amount, no overlap, no page that scrolls sideways", async () => {
  await withPage(320, async (page) => {
    const rows: LeadCase[][] = [
      [{ label: "Höchstgebot", value: "86,00 €", hint: "21 Gebote", lead: true }],
      bids(" "),
      [
        { label: "Verkauft für", value: "1.234.567,89 €", hint: "28 Gebote", lead: true },
        { label: "Endet", value: "in 2 Tagen" },
        { label: "Zustand", value: "Gut erhalten", status: "ok" },
        { label: "Standort", value: "Regal 4, Fach 12" },
      ],
      [
        { label: "Ends", value: "Friday" },
        { label: "Open", value: "CHF 1 234 567.00", hint: "including fees", lead: true, status: "warn" },
        { label: "Lot", value: "4471" },
      ],
    ];
    for (const facts of rows) {
      await page.setViewportSize({ width: 320, height: 700 });
      await give(page, facts);
      for (let width = 320; width <= 420; width += 1) {
        await page.setViewportSize({ width, height: 700 });
        await settled(page);
        const seen = await measure(page);
        expect({ width, amountLines: seen.amountLines, overlaps: seen.overlaps, inside: seen.inside, sideways: seen.sideways }).toEqual({
          width,
          amountLines: 1,
          overlaps: false,
          inside: true,
          sideways: false,
        });
      }
    }
  });
}, 60_000);

for (const [name, value] of [
  ["a long text", "Waiting for the second payment of the buyer before the figure leaves the house"],
  ["a long word", "Nachverhandlungsbedürftigkeitsbescheinigung"],
] as const)
  test(`320 px: ${name} as the lead value wraps inside the head`, async () => {
    await withPage(320, async (page) => {
      for (const status of [undefined, "warn"] as const) {
        await give(page, [
          { label: "Status", value, hint: "since Friday", lead: true, status },
          { label: "Lot", value: "4471" },
        ]);
        const seen = await measure(page);
        expect(seen).toMatchObject({ overlaps: false, inside: true, sideways: false });
        expect(seen.amountLines).toBeGreaterThan(1);
        if (status) {
          // the state's dot stays before the first line of the words
          const gap = await page.evaluate(() => {
            const value = document.querySelector<HTMLElement>(".k2-ohead-fact[data-lead] > dd")!;
            const dot = value.querySelector(".k2-dot")!.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents([...value.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent !== "")!);
            const line = range.getClientRects()[0]!;
            return { before: dot.right <= line.left, level: dot.top >= line.top && dot.bottom <= line.bottom };
          });
          expect(gap).toEqual({ before: true, level: true });
        }
      }
    });
  });

test("a chip as the lead value keeps its centred place, and facts without lead look as before", async () => {
  await withPage(390, async (page) => {
    await give(page, [
      { label: "Ends", value: "in 2 days", hint: "Friday" },
      { label: "State", value: "Sold", chip: true, hint: "today", lead: true },
    ]);
    const seen = await page.evaluate(() => {
      const [plain, lead] = [...document.querySelectorAll<HTMLElement>(".k2-ohead-fact > dd")];
      const middle = (element: Element) => {
        const box = element.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      const style = (element: Element) => {
        const found = getComputedStyle(element);
        return `${found.fontWeight} ${found.fontSize}/${found.lineHeight}`;
      };
      return {
        chip: Math.abs(middle(lead!.querySelector(".k2-chip")!) - middle(lead!)),
        plain: [style(plain!), style(plain!.querySelector(".k2-ohead-hint")!)],
        height: plain!.getBoundingClientRect().height,
      };
    });
    expect(seen.chip).toBeLessThanOrEqual(0.5);
    expect(seen.plain).toEqual(["500 13px/20px", "400 13px/20px"]);
    expect(seen.height).toBe(24);
  });
});

test("1440 px: the line of a head that scrolled away still shows the whole amount", async () => {
  await withPage(
    1440,
    async (page) => {
      await give(page, bids(" "));
      const lead = await page.evaluate(() => {
        const found = document.querySelector<HTMLElement>(".k2-ohead-line > .k2-ohead-lead")!;
        return { text: found.textContent, whole: found.scrollWidth <= found.clientWidth };
      });
      expect(lead).toEqual({ text: "142,00 €", whole: true });
    },
    { search: "?scrolls" },
  );
});
