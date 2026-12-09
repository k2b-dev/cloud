import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { transformAsync } from "@babel/core";
import typescript from "@babel/preset-typescript";
import solid from "babel-preset-solid";
import type { Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "./browser";
import { ownerlessGuard } from "./ownerless-guard";
import { bundleV2Entry } from "./v2-bundle";
import type {} from "./v2-reactions.fixture";

/** Production-style chunks, but Solid's strict hydration checks, for the reaction tests and visual review. */
export const reactionsBrowser = async () => {
  const entry = resolve(import.meta.dir, "v2-reactions.client.tsx");
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    conditions: ["browser", "development"],
    splitting: true,
    metafile: true,
    naming: { entry: "[name].js", chunk: "[name]-[hash].js" },
    plugins: [
      {
        name: "reactions-solid",
        setup(builder) {
          builder.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: true }]],
            });
            if (!result?.code) throw new Error(`Could not transform ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success || !build.metafile) throw new AggregateError(build.logs, "reactions bundle failed");
  const outputs = new Map(Object.entries(build.metafile.outputs).map(([path, output]) => [basename(path), output]));
  const closure = new Set(["v2-reactions.client.js"]);
  for (const name of closure)
    for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
  const data = [...outputs].find(([, output]) => Object.keys(output.inputs).some((path) => path.endsWith("emoji-data.ts")));
  const picker = [...outputs].find(([, output]) => Object.keys(output.inputs).some((path) => path.endsWith("v2/emoji-picker.tsx")));
  if (!picker) throw new Error("emoji picker has no chunk");
  if (!data) throw new Error("emoji data has no chunk");
  const scripts = new Map(await Promise.all(build.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));
  const directory = mkdtempSync(join(tmpdir(), "k2-reactions-ssr-"));
  const serverFile = join(directory, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-reactions.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  const css = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
  const testCss =
    "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/") {
        const { html, script } = render();
        return new Response(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${ownerlessGuard}</script>${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="light"><div id="root">${html}</div></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      return new Response(scripts.get(path.slice(1)), {
        status: scripts.has(path.slice(1)) ? 200 : 404,
        headers: { "Content-Type": "text/javascript" },
      });
    },
  });
  const browser = await launchBrowser();
  return {
    dataChunk: data[0],
    pickerChunk: picker[0],
    initialInputs: [...closure].flatMap((name) => Object.keys(outputs.get(name)?.inputs ?? {})),
    lazyInputs: [...outputs].filter(([name]) => !closure.has(name)).flatMap(([, output]) => Object.keys(output.inputs)),
    async withPage(
      width: number,
      run: (page: Page) => Promise<void>,
      options: {
        pickerChunk?: (route: Route) => Promise<void> | void;
        chunk?: (route: Route) => Promise<void> | void;
        beforeHydrate?: (page: Page) => Promise<void>;
        fonts?: boolean;
        touch?: boolean;
      } = {},
    ) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        deviceScaleFactor: 2,
        isMobile: width < 1024,
        hasTouch: width < 1024 || options.touch === true,
      });
      page.setDefaultTimeout(5000);
      const errors = pageErrors(page);
      try {
        if (options.pickerChunk) await page.route(`**/${picker[0]}`, options.pickerChunk);
        if (options.chunk) await page.route(`**/${data[0]}`, options.chunk);
        if (options.fonts)
          await page.route("http://k2-reactions.test/**", (route) =>
            route.fulfill({
              path: resolve(import.meta.dir, "../dist", `.${new URL(route.request().url()).pathname}`),
              headers: { "Access-Control-Allow-Origin": "*" },
            }),
          );
        await page.goto(`http://localhost:${server.port}/`);
        if (options.fonts) {
          await page.addStyleTag({ url: "http://k2-reactions.test/onest.css" });
          await page.addStyleTag({ url: "http://k2-reactions.test/tabler.css" });
          await page.evaluate(async () => {
            await Promise.all(["400 12px", "500 14px", "600 14px"].map((font) => document.fonts.load(`${font} 'Onest'`)));
            await document.fonts.ready;
          });
        }
        await options.beforeHydrate?.(page);
        await page.addScriptTag({ type: "module", url: `http://localhost:${server.port}/v2-reactions.client.js` });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        await run(page);
        expectNoErrors(errors);
      } finally {
        await page.close();
      }
    },
    async close() {
      await browser.close();
      server.stop(true);
      rmSync(directory, { recursive: true, force: true });
    },
  };
};

const expectNoErrors = (errors: string[]) => {
  if (errors.length) throw new Error(errors.join("\n"));
};
