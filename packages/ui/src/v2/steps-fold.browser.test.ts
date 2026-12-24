import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-steps-fold.client";
import type { StepsFoldProps } from "../../test/v2-steps-fold.fixture";
import { foldScript } from "./fold-prepaint";

// A way of steps runs across where each step's words stand whole on one line in its column and down where they do not
// (test/v2-steps-fold.fixture.tsx): measured from the words, never from a width of the column or the window. The
// server's page folds before its first paint (the page's script, fold-prepaint.ts), so nothing moves as it hydrates;
// the live way folds again on a new width. Read from the boxes as they are drawn, at 1440 and 390 px.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the ticks stand as in an app
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);
/** `STEPS_FOLD_SHOTS=<folder>` saves the light way of the mockup's case, across and down. */
const shots = process.env.STEPS_FOLD_SHOTS;

let browser: Browser;
let client: string;
let server: (props: StepsFoldProps) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-steps-fold-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-steps-fold.server.tsx", "ssr"));
  let made: { render: typeof server };
  [client, browser, made] = await Promise.all([
    bundleV2Entry("v2-steps-fold.client.tsx", "dom"),
    launchBrowser(),
    import(file) as Promise<{ render: typeof server }>,
  ]);
  server = made.render;
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The way at a width: drawn in the browser, or (`drawn`) as the server sends it with the page's script, hydrated after `drawn` has read it. */
const withPage = async (
  width: number,
  props: StepsFoldProps,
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
    await page.evaluate((props) => (window.__stepsFold = props), props);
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

/** Each way: whether it runs down, its steps' boxes and whether a word is cut or runs into the next step. */
const ways = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-steps")].map((list) => {
      const steps = [...list.querySelectorAll<HTMLElement>(":scope > .k2-step")];
      const box = list.getBoundingClientRect();
      const labels = steps.map((step) => step.querySelector<HTMLElement>(":scope > .k2-step-label")!);
      return {
        folded: list.hasAttribute("data-fold"),
        // down: each step below the one before; across: all on one top
        down: steps.every(
          (step, index) => index === 0 || step.getBoundingClientRect().top > steps[index - 1]!.getBoundingClientRect().bottom - 0.5,
        ),
        across: steps.every((step) => Math.abs(step.getBoundingClientRect().top - steps[0]!.getBoundingClientRect().top) < 0.5),
        cut: labels.some((label, index) => {
          const at = label.getBoundingClientRect();
          const next = steps[index + 1]?.getBoundingClientRect();
          const into =
            next !== undefined && Math.abs(next.top - steps[index]!.getBoundingClientRect().top) < 0.5 && at.right > next.left + 0.5;
          return label.scrollWidth > label.clientWidth + 0.5 || at.left < box.left - 0.5 || at.right > box.right + 0.5 || into;
        }),
        oneLine: labels.every(
          (label) => label.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(label).lineHeight) + 0.5,
        ),
        rects: steps.map((step) => {
          const at = step.getBoundingClientRect();
          return [Math.round(at.left * 2) / 2, Math.round(at.top * 2) / 2, Math.round(at.width * 2) / 2, Math.round(at.height * 2) / 2];
        }),
      };
    }),
  );

const shape = (way: Awaited<ReturnType<typeof ways>>[number]) => ({ down: way.down, across: way.across, cut: way.cut });

test("1440: in the pane's whole width the way of a delivery runs across, each word whole on one line", async () => {
  await withPage(1440, {}, async (page) => {
    const [way] = await ways(page);
    expect({ ...shape(way!), folded: way!.folded, oneLine: way!.oneLine }).toEqual({
      down: false,
      across: true,
      cut: false,
      folded: false,
      oneLine: true,
    });
  });
});

for (const column of [480, 400])
  test(`1440: in a column of ${column} px the same way runs down, as its words do not fit across, none cut`, async () => {
    await withPage(1440, { column }, async (page) => {
      const [way] = await ways(page);
      expect({ ...shape(way!), folded: way!.folded }).toEqual({ down: true, across: false, cut: false, folded: true });
      if (shots && column === 480) {
        mkdirSync(shots, { recursive: true });
        await page.locator("#column").screenshot({ path: resolve(shots, "steps-1440.png") });
      }
    });
  });

test("1440: in the same narrow column short words stay across: the words decide, not the width", async () => {
  await withPage(1440, { column: 400, words: "short" }, async (page) => {
    const [way] = await ways(page);
    expect({ ...shape(way!), folded: way!.folded }).toEqual({ down: false, across: true, cut: false, folded: false });
  });
});

test("390: the phone's way runs down, none of its words cut", async () => {
  await withPage(390, { parts: true }, async (page) => {
    for (const way of await ways(page)) expect(shape(way)).toEqual({ down: true, across: false, cut: false });
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page
        .locator(".k2-steps")
        .first()
        .screenshot({ path: resolve(shots, "steps-390.png") });
    }
  });
});

for (const width of [1440, 390])
  test(`${width}: parts down a narrow way keep their pies filled to their share and the dashed line between them`, async () => {
    await withPage(width, { column: width === 1440 ? 400 : undefined, parts: true }, async (page) => {
      const parts = await page.evaluate(() => {
        const list = document.querySelectorAll<HTMLElement>(".k2-steps")[1]!;
        return [...list.querySelectorAll<HTMLElement>(':scope > .k2-step[data-state="partial"]')].map((step) => {
          const line = getComputedStyle(step, "::before");
          return {
            share: step.style.getPropertyValue("--k2-step-share"),
            pie: getComputedStyle(step.querySelector(":scope > .k2-step-mark")!, "::after").backgroundImage.startsWith("conic-gradient("),
            dashed: line.display !== "none" && line.backgroundImage.startsWith("repeating-linear-gradient("),
            // the line runs down between the dots
            down: Number.parseFloat(line.width) === 1 && Number.parseFloat(line.height) > 1,
            current: step.getAttribute("aria-current"),
          };
        });
      });
      expect(parts).toEqual([
        { share: "0.77", pie: true, dashed: true, down: true, current: "step" },
        { share: "0.655", pie: true, dashed: true, down: true, current: null },
        // the last step draws no line
        { share: "0.54", pie: true, dashed: false, down: false, current: null },
      ]);
    });
  });

for (const [width, column] of [
  [1440, 480],
  [390, undefined],
] as const)
  test(`${width}: the server's page runs down before its first paint and nothing moves as it hydrates`, async () => {
    let before: Awaited<ReturnType<typeof ways>> = [];
    await withPage(
      width,
      { column },
      async (page) => {
        const after = await ways(page);
        expect(after.map((way) => ({ folded: way.folded, rects: way.rects }))).toEqual(
          before.map((way) => ({ folded: way.folded, rects: way.rects })),
        );
      },
      async (page) => {
        before = await ways(page);
        expect(before.map((way) => ({ ...shape(way), folded: width === 1440 ? way.folded : true }))).toEqual([
          { down: true, across: false, cut: false, folded: true },
        ]);
      },
    );
  });

test("1440: the live way folds anew as its column widens and narrows", async () => {
  await withPage(1440, { column: 400 }, async (page) => {
    const seen = [];
    for (const column of [1100, 400, 1100]) {
      await page.evaluate((column) => document.getElementById("column")!.style.setProperty("width", `${column}px`), column);
      await frames(page);
      const [way] = await ways(page);
      seen.push({ column, ...shape(way!) });
    }
    expect(seen).toEqual([
      { column: 1100, down: false, across: true, cut: false },
      { column: 400, down: true, across: false, cut: false },
      { column: 1100, down: false, across: true, cut: false },
    ]);
  });
});

// A fold changes the height of the box it watches. Inside the observer's own delivery the browser reports that as an
// error of the page, but only when no box further out is delivered with it, so these frames pass without `settled`, which
// watches the page's outermost box. The live way and the page's script before the way comes alive.
for (const alive of [true, false])
  test(`1440: ${alive ? "the live way" : "the page's script"} folds at a new width without an error of the page`, async () => {
    const reported = async (page: Page) =>
      page.evaluate(async () => {
        const errors: string[] = [];
        const note = (event: ErrorEvent) => errors.push(event.message);
        window.addEventListener("error", note);
        const list = document.querySelector(".k2-steps")!;
        const folded = [];
        for (const width of [1100, 400, 1100, 400]) {
          document.getElementById("column")!.style.setProperty("width", `${width}px`);
          for (let frame = 0; frame < 4; frame++) await new Promise((done) => requestAnimationFrame(done));
          folded.push(list.hasAttribute("data-fold"));
        }
        window.removeEventListener("error", note);
        return { errors, folded };
      });
    const quiet = { errors: [], folded: [false, true, false, true] };
    await withPage(
      1440,
      { column: 400 },
      async (page) => {
        if (alive) expect(await reported(page)).toEqual(quiet);
      },
      alive
        ? undefined
        : async (page) => {
            expect(await reported(page)).toEqual(quiet);
          },
    );
  });

// #6119: one German compound wider than its row ran past the end of its step. It breaks where the page's language
// splits it (`hyphens`, from `<html lang>`) and stays inside the way, in a narrow column and on the phone.
for (const [width, column] of [
  [1440, 320],
  [390, undefined],
] as const)
  test(`${width}: a compound wider than its row breaks inside its step, hyphenated by the page's language`, async () => {
    await withPage(width, { column, words: "compound" }, async (page) => {
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.locator("#column").screenshot({ path: resolve(shots, `steps-compound-light-${width}.png`) });
      }
      const [way] = await ways(page);
      const label = await page.evaluate(() => {
        const label = document.querySelector<HTMLElement>(".k2-step-label")!;
        const style = getComputedStyle(label);
        return {
          lang: label.closest("[lang]")?.getAttribute("lang"),
          hyphens: style.hyphens || style.getPropertyValue("-webkit-hyphens"),
          lines: Math.round(label.getBoundingClientRect().height / Number.parseFloat(style.lineHeight)),
          // the quiet line beside it ("3. März") keeps its words on one line
          metaLines: (() => {
            const meta = label.parentElement!.querySelector<HTMLElement>(":scope > .k2-t-meta")!;
            return Math.round(meta.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(meta).lineHeight));
          })(),
        };
      });
      expect({ ...shape(way!), lang: label.lang, hyphens: label.hyphens, metaLines: label.metaLines }).toEqual({
        down: true,
        across: false,
        cut: false,
        lang: "de",
        hyphens: "auto",
        metaLines: 1,
      });
      expect(label.lines).toBeGreaterThan(1);
    });
  });
