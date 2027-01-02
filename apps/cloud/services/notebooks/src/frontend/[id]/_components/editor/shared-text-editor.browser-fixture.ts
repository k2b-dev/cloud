/** Builds the actual Notebook editor composition from source with fictional data. */
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { iconFontFile, iconSheet } from "../../../../../../../../../packages/ui/test/icon-font";
import { createBrowserTableServer } from "../../../../../../../../../scripts/fixtures/notebooks-text-editor-browser";

const buildHarness = async () => {
  // Resolve from the directory: `[id]` in a filesystem path is not a URL segment.
  const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "shared-text-editor.browser-harness.tsx")],
    target: "browser",
    // Keep deferred Notebook extensions deferred, as in the application's island
    // build. An IIFE eagerly parses every diagram module on each test navigation.
    format: "esm",
    splitting: true,
    minify: true,
    naming: { entry: "harness.[ext]", chunk: "chunk-[hash].[ext]", asset: "asset-[hash].[ext]" },
    conditions: ["browser", "production"],
    plugins: [
      {
        name: "solid-shared-text-editor-test",
        setup(builder) {
          builder.onResolve({ filter: /^@k2b\/ui$/ }, () => ({ path: resolve(ui, "src/index.ts") }));
          builder.onResolve({ filter: /^@k2b\/ui\/text-editor$/ }, () => ({ path: resolve(ui, "src/text-editor.ts") }));
          builder.onResolve({ filter: /^@k2b\/ui\/text-editor\/model$/ }, () => ({
            path: resolve(ui, "src/text-editor/markdown-table.ts"),
          }));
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
  if (!build.success) throw new AggregateError(build.logs, "Shared editor harness build failed");
  return new Map(build.outputs.map((output) => [`/${basename(output.path)}`, output]));
};

const buildCss = async (entry: string) => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

export const startNotebookEditorFixture = async (port = 0) => {
  const tableServer = createBrowserTableServer();
  const fonts = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css")));
  const fontCss = await Bun.file(resolve(fonts, "onest.css")).text();
  const scripts = await buildHarness();
  const css =
    (await buildCss(resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css"))) +
    (await buildCss(resolve(import.meta.dir, "../../../../styles/app.css"))) +
    (await Bun.file(resolve(import.meta.dir, "../../../../../../../../../packages/ui/src/styles/text-editor.css")).text()) +
    // The menus of the bar: without their sheet and its scope (#root) a long one neither scrolls nor ends inside the window.
    (await Bun.file(Bun.resolveSync("@k2b/ui/v2.css", import.meta.dir)).text()) +
    // Formulas take the room they have on the note page; their fonts are not served here.
    (await Bun.file(fileURLToPath(import.meta.resolve("katex/dist/katex.min.css"))).text()).replace(/@font-face\{[^}]*\}/g, "");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/onest.css") return new Response(fontCss, { headers: { "content-type": "text/css" } });
      if (path === "/tabler.css") return new Response(iconSheet(), { headers: { "content-type": "text/css" } });
      if (path.startsWith("/icon-font/")) return new Response(Bun.file(iconFontFile(path)));
      if (path.startsWith("/fonts/") && basename(path) === path.slice("/fonts/".length))
        return new Response(Bun.file(resolve(fonts, "fonts", basename(path))));
      if (path === "/fixture-table-action" && request.method === "POST") return tableServer.handle(request);
      if (path === "/fixture-late-input" && request.method === "POST") return tableServer.accept(request);
      if (path.startsWith("/api/notebooks/Book01/attachments/"))
        return new Response(
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#9ca3af"/></svg>',
          {
            headers: { "content-type": "image/svg+xml" },
          },
        );
      const script = scripts.get(path);
      if (script) return new Response(script);
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css; charset=utf-8" } });
      return new Response(
        '<!doctype html><html lang="en" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
          '<script>document.documentElement.className=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.lang=new URLSearchParams(location.search).get("locale")||"en";</script><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0">' +
          '<div id="root" class="k2-ui" style="display:flex;width:100%;height:100dvh;min-width:0"></div><script type="module" src="/harness.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  return {
    url: server.url,
    stop(force = true) {
      server.stop(force);
      tableServer.clear();
    },
  };
};
