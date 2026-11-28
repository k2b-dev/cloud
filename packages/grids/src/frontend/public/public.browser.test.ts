import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";

// The public document share and the public form on v2, in a real browser: the v2 rules hold at 1440, 1024 and 390 px
// for the plain and the worst case, and a link that no longer works says so without its task. The test stands in for
// the server: the pages answer from invented data.
const ui = resolve(import.meta.dir, "../../../../ui");
const origin = "https://cloud.example.test";
const shots = process.env.GRIDS_PUBLIC_SHOTS;

/** The harness as the page loads it: an ES module and its chunks by address, split as an app's islands ship. */
const buildHarness = async (): Promise<{ entry: string; scripts: Map<string, string> }> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "public.browser-harness.tsx")],
    target: "browser",
    // as islands ship: an ES module whose on-demand parts are chunks of their own (an IIFE bundle left a
    // lazily-read Cloud contract unset when Grids read it through the barrel)
    format: "esm",
    splitting: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-grids-public-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Grids public harness build failed");
  const scripts = new Map<string, string>();
  for (const output of build.outputs) scripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
  const entry = [...scripts.keys()].find((path) => path.includes("public.browser-harness"));
  if (!entry) throw new Error("the Grids public harness has no entry");
  return { entry, scripts };
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: Awaited<ReturnType<typeof buildHarness>>;
let icons: { css: string; font: string };
// the real type of Cloud (IBM Plex) instead of the system fallback, so the pictures count as evidence
let plex: { css: string; dir: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css"));
  plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
  css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../../styles.css")),
    await buildCss(resolve(import.meta.dir, "../../styles/app.css")),
    readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8"),
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean; name: string };
const views: View[] = [
  { width: 1440, height: 900, touch: false, name: "1440" },
  { width: 1024, height: 768, touch: false, name: "1024" },
  { width: 390, height: 844, touch: true, name: "390" },
];

const page = () =>
  `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/plex.css"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui"><div id="root"></div><script type="module" src="${harness.entry}"></script></body></html>`;

const open = async (view: View, address: string) => {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/share/")) return route.fulfill({ contentType: "text/html; charset=utf-8", body: page() });
    const script = harness.scripts.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === "/plex.css") return route.fulfill({ contentType: "text/css", body: plex.css });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(plex.dir, url.pathname.slice("/fonts/".length)) });
    if (url.pathname === "/api/grids/forms/public/frm_test/submit" && route.request().method() === "POST") {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ status: submitAnswer.status, json: submitAnswer.json });
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

/** What the form's submit answers, and what the page sent to it. */
let submitAnswer: { status: number; json: unknown } = { status: 200, json: {} };
const submissions: unknown[] = [];

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the public pages of Grids on v2", () => {
  for (const [name, address] of [
    ["document", "/share/grids/documents/gdl_test"],
    ["document-worst", "/share/grids/documents/gdl_test?worst"],
    ["document-gone", "/share/grids/documents/gone"],
    ["form", "/share/grids/forms/frm_test"],
    ["form-worst", "/share/grids/forms/frm_test?worst"],
    ["form-gone", "/share/grids/forms/gone"],
  ] as const)
    test(`${name} keeps the v2 rules at 1440, 1024 and 390 px`, async () => {
      for (const view of views) {
        const { context, tab, errors } = await open(view, address);
        try {
          await shoot(tab, `grids-public-${name}-light-${view.name}`);
          await tab.mouse.move(0, 0);
          const outline = await describeV2Page(tab, "#root");
          expect(outline.includes("Problems (") ? outline : "").toBe("");
          expect((await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems).toEqual([]);
          // a link that no longer works offers no download and no form
          if (name.endsWith("-gone")) expect(await tab.locator("a[href*='/download'], form").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("the form sends nothing while a required field is empty, says what the server refused, and thanks once it is in", async () => {
    submissions.length = 0;
    const { context, tab, errors } = await open(views[0]!, "/share/grids/forms/frm_test");
    try {
      const send = tab.getByRole("button", { name: "Absenden" });
      await send.click();
      expect(submissions).toHaveLength(0);
      await tab.getByRole("textbox", { name: /^Name/ }).fill("Jonas Kern");
      submitAnswer = { status: 422, json: { message: "Diese Anzahl ist nicht verfügbar." } };
      await send.click();
      await tab.getByText("Diese Anzahl ist nicht verfügbar.").waitFor();
      expect(submissions).toHaveLength(1);
      submitAnswer = { status: 200, json: {} };
      await send.click();
      await tab.getByText("Danke, Ihre Anfrage ist angekommen.").waitFor();
      expect(submissions).toHaveLength(2);
      // the refused request is the one error the browser reports
      expect(errors.filter((error) => !error.includes("422"))).toEqual([]);
    } finally {
      submitAnswer = { status: 200, json: {} };
      await context.close();
    }
  }, 60_000);
});
