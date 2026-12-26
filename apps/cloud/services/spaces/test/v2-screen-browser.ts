import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../packages/ui/test/browser";

/**
 * A browser for one v2 screen of Spaces: it builds a harness entry (a `.tsx` that renders the screen from invented
 * data into `#root`), serves it at any page address, and lets the test answer the API. The harness reads the address
 * and the `data-state` of the document, as the page would.
 */
const ui = resolve(import.meta.dir, "../../../../../packages/ui");
export const ORIGIN = "https://cloud.example.test";

export type View = { width: number; height: number; touch: boolean; name: string };
export const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
export const narrow: View = { width: 1024, height: 768, touch: false, name: "1024" };
export const phone: View = { width: 390, height: 844, touch: true, name: "390" };

/** Only Date stands at `at` in every page that opens from here on; timers and animation frames stay real. */
export const pinDate = (target: BrowserContext | Page, at: number) =>
  target.addInitScript((now: number) => {
    const Real = Date;
    window.Date = new Proxy(Real, {
      construct: (date, args) => new date(...((args.length > 0 ? args : [now]) as [number])),
      get: (date, key) => (key === "now" ? () => now : Reflect.get(date, key)),
    });
  }, at);

/** Answers one API call; return `undefined` to answer 404. */
export type Api = (url: URL, route: Route) => Promise<unknown> | unknown;

const buildHarness = async (entry: string): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    splitting: false,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-spaces-v2-screen",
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
  if (!build.success) throw new AggregateError(build.logs, `Harness build failed: ${entry}`);
  return build.outputs[0]!.text();
};

export const createScreenBrowser = (entry: string) => {
  let browser: Browser;
  let css = "";
  let harness = "";
  let icons = { css: "", font: "" };
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  const plex = readFileSync(fileURLToPath(plexUrl), "utf8").replaceAll("./fonts/", "/fonts/");
  const start = async () => {
    harness = await buildHarness(entry);
    const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
    const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
    const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
    if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
    icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
    const styles = [
      resolve(import.meta.dir, "../src/styles/app.css"),
      resolve(import.meta.dir, "../../../../../packages/cloud/src/styles/global.css"),
    ];
    const built = await Promise.all(styles.map((path) => Bun.build({ entrypoints: [path], plugins: [tailwind] })));
    for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
    const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
    const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
    css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
    browser = await launchBrowser();
  };
  const stop = async () => {
    await browser?.close();
  };
  const document = (locale: string, state: string, pageMenu: boolean) =>
    `<!doctype html><html lang="${locale}" class="light" data-state="${state}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${ORIGIN}/tabler-icons.css">` +
    `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
    `<body class="k2b-ui k2-ui" ${pageMenu ? "data-k2-host-menu" : "data-k2-host-navigation"}><div id="root"></div><script type="module" src="/harness.js"></script></body></html>`;

  /** What a page loads besides its document: the harness, the icons and the fonts. */
  const asset = (path: string): Response | undefined => {
    const typed = (body: BodyInit, type: string) => new Response(body, { headers: { "content-type": type } });
    if (path === "/harness.js") return typed(harness, "text/javascript; charset=utf-8");
    if (path === "/tabler-icons.css") return typed(icons.css, "text/css");
    if (path === "/tabler-icons.woff2") return new Response(Bun.file(icons.font));
    if (path === "/onest.css") return typed(plex, "text/css");
    if (/^\/fonts\/[\w-]+\.woff2$/.test(path)) return new Response(Bun.file(fileURLToPath(new URL(`.${path}`, plexUrl))));
  };

  /**
   * The same page from a server of its own, for what happens to a request once its page is gone: a routed request ends
   * with its page. `answer` comes first, also for the pages of other apps; the harness is a page of `/app/spaces/`.
   * Stop the server at the end of the test.
   */
  const serve = (answer: (url: URL, request: Request) => Promise<Response | undefined> | Response | undefined) => {
    const server = Bun.serve({
      hostname: "0.0.0.0",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const own = await answer(url, request);
        if (own) return own;
        if (url.pathname.startsWith("/app/spaces/"))
          return new Response(document("en", "usual", true).replaceAll(ORIGIN, ""), {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
          });
        return asset(url.pathname) ?? Response.json({ message: "Not found" }, { status: 404 });
      },
    });
    return { origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
  };
  const newContext = (view: View): Promise<BrowserContext> =>
    browser.newContext({
      viewport: { width: view.width, height: view.height },
      deviceScaleFactor: 1,
      isMobile: view.touch,
      hasTouch: view.touch,
      reducedMotion: "reduce",
      colorScheme: "light",
      timezoneId: "Europe/Berlin",
    });

  /** Opens an address; `pages` are the paths the harness answers as a page, `api` answers everything under `/api/`. */
  const open = async (
    view: View,
    address: string,
    options: {
      pages: string[];
      api?: Api;
      /** Where `api` answers besides `/api/`, such as the page addresses the Cloud app part reads its lists from. */
      apiPaths?: string[];
      locale?: string;
      state?: string;
      now?: string;
      pageMenu?: boolean;
    },
  ) => {
    const context = await newContext(view);
    if (options.now) await pinDate(context, Date.parse(options.now));
    const tab = await context.newPage();
    tab.setDefaultTimeout(10_000);
    const errors = pageErrors(tab);
    const visited: string[] = [];
    await tab.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      const answered = options.api && ["/api/", ...(options.apiPaths ?? [])].some((path) => url.pathname.startsWith(path));
      // A page address the API also answers (a list read from its own address) is a page only for the document.
      if (options.pages.includes(url.pathname) && (!answered || route.request().resourceType() === "document")) {
        visited.push(`${url.pathname}${url.search}`);
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body: document(options.locale ?? "en", options.state ?? "", options.pageMenu ?? false),
        });
      }
      const answer = asset(url.pathname) ?? (answered ? await options.api?.(url, route) : undefined);
      // A Response keeps its status, headers and bytes: JSON from `Response.json`, or media with its ranges.
      if (answer instanceof Response) {
        return route.fulfill({
          status: answer.status,
          headers: Object.fromEntries(answer.headers),
          body: Buffer.from(await answer.arrayBuffer()),
        });
      }
      if (answer !== undefined) return route.fulfill({ json: answer });
      return route.fulfill({ status: 404, json: { message: "Not found" } });
    });
    await tab.goto(`${ORIGIN}${address}`);
    await tab.waitForSelector('body[data-ready="true"]');
    await tab.evaluate(() => window.document.fonts.ready);
    await settled(tab);
    return { context, tab, errors, visited };
  };
  return { start, stop, open, serve, newContext };
};

/** The rules of v2 on the resting page: no outline problem and no layout finding. */
export const layoutProblems = async (tab: Page): Promise<string[]> => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]", skip: "[data-k2-canvas]" });
  // A row's title may wrap, but never into a narrow tower: a wide end (words where a symbol belongs) squeezes it to a
  // few letters a line, which the shared rules do not see in rows of one or two lines.
  const squeezed = await tab.evaluate(() =>
    // A row's title is what names it: the element its open link or its box points at, else its first named span.
    // (a Space's list rows are ported from the mockup: `.sl-it` with its title link)
    [...document.querySelectorAll<HTMLElement>('[data-k2-part="Row"], .sl-it')]
      .map((row) => {
        const named = row.querySelector("[aria-labelledby]")?.getAttribute("aria-labelledby");
        return (named ? document.getElementById(named) : null) ?? row.querySelector<HTMLElement>("span[id], a.sl-t");
      })
      .filter((title): title is HTMLElement => title !== null && title.getClientRects().length > 0)
      .filter((title) => {
        const box = title.getBoundingClientRect();
        const style = getComputedStyle(title);
        return box.height > Number.parseFloat(style.lineHeight) * 2.5 && box.width < Number.parseFloat(style.fontSize) * 8;
      })
      .map((title) => `the title of Row "${title.textContent?.trim().slice(0, 30)}" is squeezed into a narrow tower`),
  );
  return [...(outline.includes("Problems (") ? [outline] : []), ...layout.problems, ...squeezed];
};
