import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import type { BunPlugin } from "bun";
import type { Browser, ConsoleMessage } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../ui/test/browser";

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
const org = { name: "Werkstatt Kern", logo: "/branding/logo" };
const field = (id, name, type, config = {}) => ({ id, tableId: "TABLE1", name, type, config, required: id === "F1", description: null,
  deletedAt: null, createdAt: "2026-09-14T12:00:00Z", updatedAt: "2026-09-14T12:00:00Z", position: 0, presentable: false,
  hideInTable: false, defaultValue: null, indexed: false, uniqueConstraint: false });
const fields = [field("F1", "Name", "text"), field("F2", "Wunschtermin", "date"), field("F3", "Abholung", "datetime"),
  field("F4", "Fahrrad", "select", { options: [{ id: "B1", label: "Gazelle Orange C7" }] }), field("F5", "Anzahl", "number"),
  field("F6", "Notiz", "longtext")];
export function Fixture() {
  return <LocaleProvider locale="de"><main class="k2-ui minimal-layout-main">
    <PublicDocumentShare org={org} document={{ filename: "RE-2026-0182.pdf", kind: "PDF", sentence: "Rechnung · geteilt von Jonas Kern",
      size: "84 KB", issued: "Fr., 27.11.2026", validUntil: "Mi., 02.12.", left: "noch 4 Tage", endsToday: false,
      downloadHref: "/share/grids/documents/gdl_test/download" }} />
    <PublicFormScreen org={org} publicToken="frm_test" fields={fields} dateConfig={{ locale: "de", timeZone: "Europe/Berlin" }}
      form={{ id: "FORM01", name: "Auftrag annehmen", config: { title: "Auftrag annehmen",
        fields: fields.map((each) => ({ kind: "user_input", fieldId: each.id, ...(each.id === "F3" ? { defaultValue: "2026-12-02T08:30:00.000Z" } : {}) })) } }} />
  </main></LocaleProvider>;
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
export const render = () => renderToString(() => createComponent(Fixture, {}));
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
const { render, hydrationScript }: { render: () => string; hydrationScript: string } = await import(resolve(directory, serverModule.path));

const clientEntry = resolve(import.meta.dir, "public.hydration-client.ts");
const clientBuild = await Bun.build({
  entrypoints: [clientEntry],
  files: {
    [fixturePath]: fixture,
    [clientEntry]: `
import { createComponent } from "solid-js";
import { hydrate } from "solid-js/web";
import { Fixture } from "./public.hydration-fixture";
hydrate(() => createComponent(Fixture, {}), document.getElementById("app"));
document.body.dataset.hydrated = "true";`,
  },
  target: "browser",
  conditions: ["browser"],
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

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the shared document page and the public form hydrate what the server sent: the same elements, texts, fields and download link", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
  page.on("console", (message: ConsoleMessage) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  try {
    await page.route("http://cloud.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      // the installation's sign, so its picture stands on both sides
      if (path === "/branding/logo")
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
        });
      const script = clientScripts.get(path);
      if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"></head><body class="k2b-ui"><div id="app">${render()}</div>${hydrationScript}</body></html>`,
      });
    });
    await page.goto("http://cloud.test/share/grids/documents/gdl_test");
    const shape = () =>
      page.evaluate(() => {
        const root = document.getElementById("app");
        return {
          // what the visitor sees: a closed choice's option list comes only with the browser, hidden (v2 Select)
          elements: [...(root?.querySelectorAll("*") ?? [])].filter((element) => element.checkVisibility()).length,
          text: root?.innerText ?? "",
          download: root?.querySelector('a[href$="/download"]')?.getAttribute("href") ?? null,
          fields: [...(root?.querySelectorAll("input, textarea") ?? [])].map((input) => [input.id, (input as HTMLInputElement).value]),
        };
      });
    await settled(page);
    const server = await shape();
    expect(server.download).toBe("/share/grids/documents/gdl_test/download");
    // the time of a point in time stands in the visitor's zone on both sides
    expect(server.fields.map(([, value]) => value)).toContain("09:30");
    await page.addScriptTag({ url: `http://cloud.test/${clientModule.path.replace(/^\.\//, "")}`, type: "module" });
    await page.locator('body[data-hydrated="true"]').waitFor();
    await settled(page);
    expect(await shape()).toEqual(server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
