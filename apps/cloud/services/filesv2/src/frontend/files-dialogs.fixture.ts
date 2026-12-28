import { readFileSync } from "node:fs";
import type { Browser, Page, Request } from "playwright";
import { pageErrors } from "../../../../../../packages/ui/test/browser";

const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;

/** The dialogs of Files as the browser gets them, built from their sources. */
export const buildFilesDialogs = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./FilesDialogs.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-files-dialogs-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Files dialogs harness build failed");
  return build.outputs[0]!.text();
};

const sheets = ["tabler.css", "onest.css", "styles.css", "v2.css"];
const pageHtml = (lang: string, dark: boolean) =>
  `<!doctype html><html lang="${lang}"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  sheets.map((name) => `<link rel="stylesheet" href="/${name}">`).join("") +
  `</head><body class="k2b-ui" data-theme="${dark ? "dark" : "light"}"><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** A page that only opens the dialogs; `post` answers what they send. */
export const openFilesDialogs = async (
  browser: Browser,
  harness: string,
  options: {
    lang?: "en" | "de";
    width?: number;
    dark?: boolean;
    post?: (request: Request) => { status?: number; json: unknown } | "offline";
  },
): Promise<{ page: Page; errors: string[] }> => {
  const width = options.width ?? 1440;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1024, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  await page.route("http://files.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: pageHtml(options.lang ?? "en", options.dark ?? false) });
    if (path === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (route.request().method() === "POST") {
      const answer = options.post?.(route.request()) ?? { json: {} };
      return answer === "offline" ? route.abort() : route.fulfill({ status: answer.status ?? 200, json: answer.json });
    }
    if (sheets.includes(path.slice(1))) return route.fulfill({ contentType: "text/css", body: readFileSync(`${ui}dist${path}`, "utf8") });
    if (path.endsWith(".woff2")) return route.fulfill({ contentType: "font/woff2", body: readFileSync(`${ui}dist${path}`) });
    return route.fulfill({ status: 404 });
  });
  await page.goto("http://files.test/");
  await page.waitForFunction(() => typeof window.openShare === "function");
  await page.evaluate(() => document.fonts.ready);
  await page.locator("#opener").focus();
  return { page, errors };
};
