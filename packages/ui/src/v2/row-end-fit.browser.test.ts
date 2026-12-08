import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-end-fit.client";
import type { RowEndFitProps } from "../../test/v2-row-end-fit.fixture";
import { measureRowEnds } from "./fold-measure";
import { foldScript } from "./fold-prepaint";

declare global {
  interface Window {
    __k2MeasureEnds?: typeof measureRowEnds;
  }
}

// A row's end stands beside its words while it leaves them as much room as it takes, and under them, on the title's
// edge, where it does not (test/v2-row-end-fit.fixture.tsx): measured from the end and the row, never from a width of
// the window. Two deeds with their words and a "…" crushed the title of a phone row to a letter per line; a lone "…",
// a chip with a "…" and an amount stay beside the words. The server's page places the ends before its first paint
// (fold-prepaint.ts), so nothing moves as it hydrates; the live row places its end again on a new width.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the "…" and the marks stand as in an app
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);
/** `ROW_END_FIT_SHOTS=<folder>` saves the light list at 390 and 1440 px. */
const shots = process.env.ROW_END_FIT_SHOTS;

let browser: Browser;
let client: string;
let server: (props: RowEndFitProps) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-row-end-fit-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-row-end-fit.server.tsx", "ssr"));
  let made: { render: typeof server };
  [client, browser, made] = await Promise.all([
    bundleV2Entry("v2-row-end-fit.client.tsx", "dom"),
    launchBrowser(),
    import(file) as Promise<{ render: typeof server }>,
  ]);
  server = made.render;
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The rows at a width: drawn in the browser, or (`drawn`) as the server sends them with the page's script, hydrated after `drawn` has read them. */
const withPage = async (
  width: number,
  props: RowEndFitProps,
  run: (page: Page) => Promise<void>,
  drawn?: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = drawn ? server(props) : { html: "", script: "" };
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${sent.script}${drawn ? `<script>${foldScript}</script>` : ""}<style>${iconCss}</style><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    if (drawn) await drawn(page);
    await page.evaluate((props) => (window.__rowEndFit = props), props);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Two frames after the page settled: a ResizeObserver answers within them. */
const frames = async (page: Page) => {
  await settled(page);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

/** Each row: whether its end stands under its words, on the title's edge, whether its title keeps one line and its note stands beside it. */
const rows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
      const title = row.querySelector<HTMLElement>(":scope > .k2-row-l1 > .k2-row-title")!;
      const meta = row.querySelector<HTMLElement>(":scope > .k2-row-l1 > .k2-row-meta");
      const end = row.querySelector<HTMLElement>(":scope > .k2-row-end")!;
      const words = [...row.querySelectorAll<HTMLElement>(":scope > :is(.k2-row-l1, .k2-row-l2)")].map((line) =>
        line.getBoundingClientRect(),
      );
      const at = (box: DOMRect) => [
        Math.round(box.left * 2) / 2,
        Math.round(box.top * 2) / 2,
        Math.round(box.width * 2) / 2,
        Math.round(box.height * 2) / 2,
      ];
      const t = title.getBoundingClientRect();
      const e = end.getBoundingClientRect();
      const parts = [...end.children].map((part) => part.getBoundingClientRect()).filter((box) => box.width > 0);
      return {
        under: e.top >= Math.max(...words.map((box) => box.bottom)) - 0.5,
        // beside the title's line (a second line may reach under the end)
        beside: e.left >= words[0]!.right - 0.5 && e.top < words[0]!.bottom,
        // the words of the first deed start where the title's words start
        onEdge: (() => {
          const first = end.firstElementChild as HTMLElement;
          const style = getComputedStyle(first);
          const words =
            first.getBoundingClientRect().left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
          return Math.abs(words - t.left) < 0.5;
        })(),
        oneLine: t.height <= Number.parseFloat(getComputedStyle(title).lineHeight) + 0.5,
        metaBeside: meta === null || Math.abs(meta.getBoundingClientRect().top - t.top) < 4,
        inside: parts.every((box) => box.right <= row.getBoundingClientRect().right + 0.5),
        rects: [at(row.getBoundingClientRect()), at(t), at(e)],
      };
    }),
  );

const shape = (row: Awaited<ReturnType<typeof rows>>[number]) => ({
  under: row.under,
  beside: row.beside,
  oneLine: row.oneLine,
  inside: row.inside,
});
const beside = { under: false, beside: true, oneLine: true, inside: true };

const save = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.locator(".k2-list").screenshot({ path: resolve(shots, name) });
};

test("390: two deeds with their words and a '…' take a line under the text, on the title's edge; the title keeps its line and its note beside it", async () => {
  await withPage(390, {}, async (page) => {
    const [stack, ...rest] = await rows(page);
    expect({ ...shape(stack!), onEdge: stack!.onEdge, metaBeside: stack!.metaBeside }).toEqual({
      under: true,
      beside: false,
      oneLine: true,
      inside: true,
      onEdge: true,
      metaBeside: true,
    });
    // a lone "…", a chip with a "…" and an amount stay beside the words
    expect(rest.map(shape)).toEqual([beside, beside, beside]);
    await save(page, "row-end-390.png");
  });
});

test("1440: in the pane's whole width every end stands beside the words", async () => {
  await withPage(1440, {}, async (page) => {
    expect((await rows(page)).map(shape)).toEqual([beside, beside, beside, beside]);
    await save(page, "row-end-1440.png");
  });
});

test("1440: in a column of 420 px the same deeds go under the text: the end decides, not the window", async () => {
  await withPage(1440, { column: 420 }, async (page) => {
    const [stack, ...rest] = await rows(page);
    expect({ ...shape(stack!), onEdge: stack!.onEdge }).toEqual({ under: true, beside: false, oneLine: true, inside: true, onEdge: true });
    expect(rest.map(shape)).toEqual([beside, beside, beside]);
    await save(page, "row-end-1440-column.png");
  });
});

for (const [width, column] of [
  [1440, 420],
  [390, undefined],
] as const)
  test(`${width}: the server's page places the ends before its first paint and nothing moves as it hydrates`, async () => {
    let before: Awaited<ReturnType<typeof rows>> = [];
    await withPage(
      width,
      { column },
      async (page) => {
        const after = await rows(page);
        expect(after.map((row) => row.rects)).toEqual(before.map((row) => row.rects));
      },
      async (page) => {
        before = await rows(page);
        expect(before.map((row) => row.under)).toEqual([true, false, false, false]);
      },
    );
  });

// Under the title an end loses its start padding and its first deed reaches out; a measure that read the end there gave
// another answer than beside the words, and a row at the limit took the one form or the other by its past (row-geometry
// at 390 px: a Progress of 162 px stood under or beside from run to run).
test("1440: at every column width a row's end measures the same whichever form it stands in now", async () => {
  await withPage(1440, { column: 440 }, async (page) => {
    await page.addScriptTag({ content: `window.__k2MeasureEnds = ${measureRowEnds}` });
    const differ: unknown[] = [];
    for (let column = 440; column >= 200; column -= 8) {
      await page.evaluate((column) => document.getElementById("column")!.style.setProperty("width", `${column}px`), column);
      await frames(page);
      const found = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")];
        const was = rows.map((row) => row.hasAttribute("data-end-under"));
        const measure = (under: boolean) => {
          for (const row of rows) row.toggleAttribute("data-end-under", under);
          return window.__k2MeasureEnds!(rows);
        };
        const seen = { under: measure(true), beside: measure(false) };
        rows.forEach((row, index) => row.toggleAttribute("data-end-under", was[index]));
        return seen;
      });
      if (found.under.join() !== found.beside.join()) differ.push({ column, ...found });
    }
    expect(differ).toEqual([]);
  });
}, 30_000);

test("1440: the live row places its end anew as its column widens and narrows", async () => {
  await withPage(1440, { column: 420 }, async (page) => {
    const seen = [];
    for (const column of [1100, 420, 1100]) {
      await page.evaluate((column) => document.getElementById("column")!.style.setProperty("width", `${column}px`), column);
      await frames(page);
      const [stack] = await rows(page);
      seen.push({ column, under: stack!.under });
    }
    expect(seen).toEqual([
      { column: 1100, under: false },
      { column: 420, under: true },
      { column: 1100, under: false },
    ]);
  });
});
