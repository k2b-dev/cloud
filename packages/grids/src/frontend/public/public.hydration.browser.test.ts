import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import type { BunPlugin } from "bun";
import type { Browser, ConsoleMessage } from "playwright";
import { receptionStylesheet, renderReceptionFrame } from "../../../../../tests/fixtures/reception-frame";
import { browserTestConditions, launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";

// The shared document page as the server sends it and the browser takes it over: rendered with hydration keys on the
// server, hydrated in the page, the same elements, texts and link, and no hydration error. The UI source is compiled
// too, since its distributed SSR build has no hydration keys.
const ui = resolve(import.meta.dir, "../../../../ui");
const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
const directory = mkdtempSync(resolve(tmpdir(), "grids-public-hydration-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

const fixturePath = resolve(import.meta.dir, "public.hydration-fixture.tsx");
const fixture = `
import { LocaleProvider } from "@k2b/ui";
import { PublicDocumentShare } from "./documents/[token]/PublicDocumentShare";
import { PublicFormScreen } from "./forms/[token]/PublicFormScreen";
import { publicFormFixture } from "./public-fixtures";
export function Fixture(props) {
  const form = publicFormFixture({ rich: true });
  form.form.config.fields.find((entry) => entry.fieldId === "F9").defaultValue = "2026-12-02T08:30:00.000Z";
  return <LocaleProvider locale="de">
    {props.document ? <PublicDocumentShare sharedBy="Werkstatt Kern" document={{ filename: "RE-2026-0182.pdf", kind: "PDF",
      size: "84 KB", issued: "Fr., 27.11.2026", validUntil: "Do., 03.12.", left: "noch 2 Tage", endsToday: false,
      downloadHref: "/share/grids/documents/gdl_test/download" }} />
      : <PublicFormScreen org={{ name: "Werkstatt Kern" }} {...form} />}
  </LocaleProvider>;
}
`;

const compile = (generate: "ssr" | "dom"): BunPlugin => ({
  name: `grids-public-hydration-${generate}`,
  setup(builder) {
    builder.onResolve({ filter: /^@k2b\/ui$/ }, () => ({ path: resolve(ui, "src/index.ts") }));
    builder.onResolve({ filter: /^@k2b\/ui\/v2$/ }, () => ({ path: resolve(ui, "src/v2/index.ts") }));
    builder.onResolve({ filter: /public\.hydration-fixture$/ }, () => ({ path: fixturePath, namespace: "grids-fixture" }));
    for (const namespace of ["file", "grids-fixture"])
      builder.onLoad({ filter: /\.tsx$/, namespace }, async ({ path }) => {
        const result = await transformAsync(path === fixturePath ? fixture : await Bun.file(path).text(), {
          filename: path,
          babelrc: false,
          configFile: false,
          presets: [typescript, [solid, { generate, hydratable: true }]],
        });
        if (!result?.code) throw new Error(`Could not compile ${path}`);
        return { contents: result.code, loader: "js", resolveDir: dirname(path) };
      });
  },
});

const serverEntry = resolve(import.meta.dir, "public.hydration-server.ts");
const serverBuild = await Bun.build({
  entrypoints: [serverEntry],
  files: {
    [fixturePath]: fixture,
    [serverEntry]: `
import { createComponent } from "solid-js";
import { renderToString, generateHydrationScript } from "solid-js/web";
import { Fixture } from "./public.hydration-fixture";
export const render = (document) => renderToString(() => createComponent(Fixture, { document }));
export const hydrationScript = generateHydrationScript();`,
  },
  target: "node",
  conditions: ["node"],
  // as the server loads modules: an ES module and its chunks (one file evaluated the form's contract cycle out of order)
  format: "esm",
  splitting: true,
  naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
  plugins: [compile("ssr")],
});
if (!serverBuild.success) throw new AggregateError(serverBuild.logs, "Could not bundle the public pages' SSR fixture");
for (const output of serverBuild.outputs) writeFileSync(resolve(directory, output.path), await output.text());
const serverModule = serverBuild.outputs.find((output) => output.kind === "entry-point");
if (!serverModule) throw new Error("the public pages' SSR fixture has no entry");
const { render, hydrationScript }: { render: (document: boolean) => string; hydrationScript: string } = await import(
  resolve(directory, serverModule.path)
);

const clientEntry = resolve(import.meta.dir, "public.hydration-client.ts");
const clientBuild = await Bun.build({
  entrypoints: [clientEntry],
  files: {
    [fixturePath]: fixture,
    [clientEntry]: `
import { createComponent } from "solid-js";
import { hydrate } from "solid-js/web";
import { Fixture } from "./public.hydration-fixture";
hydrate(() => createComponent(Fixture, { document: location.pathname.includes("/documents/") }), document.getElementById("app"));
document.body.dataset.hydrated = "true";`,
  },
  target: "browser",
  conditions: browserTestConditions,
  // as islands ship: an ES module and its chunks, served by address
  format: "esm",
  splitting: true,
  naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
  plugins: [compile("dom")],
});
if (!clientBuild.success) throw new AggregateError(clientBuild.logs, "Could not bundle the public pages' client fixture");
const clientScripts = new Map<string, string>();
for (const output of clientBuild.outputs) clientScripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
const clientModule = clientBuild.outputs.find((output) => output.kind === "entry-point");
if (!clientModule) throw new Error("the public pages' client fixture has no entry");

const frame = await renderReceptionFrame();
let browser: Browser;
let css: string;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../cloud")))).default;
  const built = await Bun.build({
    entrypoints: [receptionStylesheet, resolve(import.meta.dir, "../../styles/app.css")],
    plugins: [tailwind],
  });
  if (!built.success) throw new AggregateError(built.logs, "Could not build reception CSS");
  css = (await Promise.all(built.outputs.map((output) => output.text()))).join("\n");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  frame.restore();
});

for (const width of [1440, 390])
  for (const documentPage of [false, true])
    test(`reception ${documentPage ? "document" : "form"} has no hydration shift at ${width}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce" });
      const errors = pageErrors(page);
      page.on("console", (message: ConsoleMessage) => {
        if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
      });
      const address = `http://cloud.test/share/grids/${documentPage ? "documents/gdl_test" : "forms/frm_test"}`;
      try {
        await page.route("http://cloud.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          const script = clientScripts.get(path);
          if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
          const body = frame
            .html({ url: address, operator: "Werkstatt Kern", reception: { width: "document", align: "start" } })
            .replace(/<div\b[^>]*id="root"[^>]*>[\s\S]*?<\/div>/, `<div id="app">${render(documentPage)}</div>`);
          if (!body.includes('id="app"')) throw new Error("Reception frame has no hydration root");
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2-ui">${body}${hydrationScript}</body></html>`,
          });
        });
        await page.goto(address);
        const shape = () =>
          page.evaluate(() => {
            const root = document.getElementById("app");
            const box = (selector: string) => {
              const rect = document.querySelector(selector)?.getBoundingClientRect();
              return rect ? [rect.x, rect.y, rect.width, rect.height] : null;
            };
            return {
              elements: [...(root?.querySelectorAll("*") ?? [])].filter((element) => element.checkVisibility()).length,
              text: root?.innerText ?? "",
              download: root?.querySelector('a[href$="/download"]')?.getAttribute("href") ?? null,
              fields: [...(root?.querySelectorAll("input, textarea") ?? [])].map((input) => [input.id, (input as HTMLInputElement).value]),
              plate: box(".minimal-reception-plate"),
              head: box(".gp-pub-head"),
              firstField: box('.gp-pub-form [data-k2-part="Field"]'),
            };
          });
        await settled(page);
        const server = await shape();
        expect(server.plate).not.toBeNull();
        expect(server.head).not.toBeNull();
        if (documentPage) expect(server.download).toBe("/share/grids/documents/gdl_test/download");
        else {
          expect(server.firstField).not.toBeNull();
          expect(server.fields.map(([, value]) => value)).toContain("09:30");
        }
        await page.addScriptTag({ url: `http://cloud.test/${clientModule.path.replace(/^\.\//, "")}`, type: "module" });
        await page.locator('body[data-hydrated="true"]').waitFor();
        await settled(page);
        expect(await shape()).toEqual(server);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
