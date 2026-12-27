import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";

// Who did something, as a history shows it: the person stands out, the account follows, a key marks the picture, and
// names that are long or written from right to left keep to their place. Invented people only.
const ui = resolve(import.meta.dir, "../../../ui");
const origin = "https://cloud.example.test";
setDefaultTimeout(30_000);
const shots = process.env.CLOUD_HISTORY_SHOTS;
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "HistoryActor.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-history-actor-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "History harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../styles/global.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", await build.outputs[0]!.text(), v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, locale: "en" | "de") => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", colorScheme: "light" });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/history")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          `<!doctype html><html lang="${locale}" class="light"><head><meta charset="utf-8"><title>History</title>` +
          `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
          `<style>${css}</style><style>body{margin:0}main{padding:16px;max-width:760px}</style></head>` +
          `<body class="k2b-ui k2-ui"><div id="root"></div><script src="/harness.js"></script></body></html>`,
      });
    if (pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    // the robot of an account without a photo
    if (pathname.endsWith("/avatar"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#0e7490"/></svg>',
      });
    return route.fulfill({ status: 404 });
  });
  await tab.goto(`${origin}/history`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

for (const width of [1440, 390])
  test(`${width} px: the person stands out, the account follows, and no name leaves its place`, async () => {
    const { context, tab, errors } = await open(width, "en");
    try {
      const entries = tab.locator('[data-k2-part="Digest.Entry"]');
      const said = await entries.locator(".k2-event-actor").allInnerTexts();
      expect(said.slice(0, 3)).toEqual(["Anna Feld · via Backup script", "Anna Feld", "Website form"]);
      // Only the person who acted through an account is bold and carries the key.
      const looks = await entries.evaluateAll((rows) =>
        rows.slice(0, 3).map((row) => {
          const weights = [...row.querySelectorAll(".k2-event-actor bdi")].map((name) => Number(getComputedStyle(name).fontWeight) >= 600);
          return { weights, key: row.querySelectorAll(".k2-row-badge").length };
        }),
      );
      expect(looks).toEqual([
        { weights: [true, false], key: 1 },
        { weights: [false], key: 0 },
        { weights: [false], key: 0 },
      ]);
      // A name from right to left keeps its own order, and the words around it theirs: the person stays before the account.
      const order = await entries.nth(5).evaluate((row) => {
        const [person, account] = [...row.querySelectorAll(".k2-event-actor bdi")].map((name) => name.getClientRects()[0]!);
        return person!.top < account!.top || person!.left < account!.left;
      });
      expect(order).toBe(true);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const outside = await tab.locator("bdi").evaluateAll((names) =>
        names.flatMap((name) => {
          const box = name.closest('[data-k2-part="Digest.Entry"], [data-alone]')!.getBoundingClientRect();
          return [...name.getClientRects()].some((part) => part.left < box.left - 1 || part.right > box.right + 1)
            ? [name.textContent]
            : [];
        }),
      );
      expect(outside).toEqual([]);
      const outline = await describeV2Page(tab, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      if (shots) await tab.screenshot({ path: join(shots, `history-actor-${width}.png`), fullPage: true });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

test("a screen reader hears the person and the account as one text, in the language of the page, and the picture is silent", async () => {
  for (const [locale, sentence] of [
    ["en", "Anna Feld · via Backup script"],
    ["de", "Anna Feld · über Backup script"],
  ] as const) {
    const { context, tab, errors } = await open(1440, locale);
    try {
      const first = tab.locator('[data-k2-part="Digest.Entry"]').first();
      const heard = await first.ariaSnapshot();
      expect(heard.replace(/\s+/g, " ")).toContain(sentence.split(" · ")[1]!);
      expect(await first.locator(".k2-event-actor").innerText()).toBe(sentence);
      expect(heard).not.toContain("img");
      expect(await first.locator(".k2-row-lead [role=img], .k2-row-lead img:not([alt=''])").count()).toBe(0);
      expect(await tab.locator("[data-alone]").first().innerText()).toContain(sentence);
      await tab.evaluate(axeSource);
      const violations = await tab.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (root: string) => Promise<{ violations: { id: string }[] }> } }).axe;
        return (await axe.run("#root")).violations.map(({ id }) => id);
      });
      expect(violations).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
