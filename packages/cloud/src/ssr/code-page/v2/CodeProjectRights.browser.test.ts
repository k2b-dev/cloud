import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { Dynamic } from "solid-js/web";
import { launchBrowser, pageErrors, settled } from "../../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import type { User } from "../../../contracts/shared";
import type { RuntimeContext } from "../../runtime";
import { codeRightsProvenanceFixture } from "./rights-provenance.fixture";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir, componentRoots: [] });

const { defineApp } = await import("../../../_internal/define-app");
const { person } = await import("../../../_internal/define-app.test-fixture");
const { default: Layout } = await import("../../Layout");
const { default: CodeProject } = await import("./CodeProject");
const rail = await import("../../../services/rail-snapshot");
const settings = await import("../../../server/middleware/settings");
const consent = await import("../../panel-consent");
const { defaultRailPreferences } = await import("../../../contracts/rail-preferences");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];
const app = defineApp({
  id: "mail",
  name: "Mail",
  icon: "ti ti-mail",
  description: "Fictional Code rights proof",
  baseUrl: "http://rights-proof:3000",
  routes: ["/app/mail"],
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/mail", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/mail/Mb4kd2/code",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          panel: false,
          fullPage: true,
          fullWidth: true,
          title: [{ title: "Mail", href: "/app/mail" }, { title: "Code von info@" }],
          get children() {
            return createComponent(Dynamic, {
              component: "div",
              "data-rights-root": "",
              children: createComponent(CodeProject, { data: codeRightsProvenanceFixture("de", c.req.query("revoked") === "1") }),
            });
          },
        }),
    ),
  );

let browser: Browser;
const documents = new Map<boolean, string>();
let browserScript: string;
beforeAll(async () => {
  setSystemTime(new Date("2026-11-14T12:00:00.000Z"));
  const styles = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../../styles.css")], plugins: [tailwind] });
  if (!styles.success) throw new AggregateError(styles.logs, "Rights stylesheet failed");
  const iconPath = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const fontPath = import.meta.resolve("@k2b/ui/fonts/onest.css");
  const inlineFonts = async (path: string) => {
    let css = await Bun.file(new URL(path)).text();
    for (const match of [...css.matchAll(/url\(["']?(\.\/[^)"']+\.woff2)["']?\)/g)]) {
      const body = await Bun.file(new URL(match[1]!, path)).arrayBuffer();
      css = css.replace(match[0], `url(data:font/woff2;base64,${Buffer.from(body).toString("base64")})`);
    }
    return css;
  };
  const stylesheet = `${await styles.outputs[0]!.text()}\n${await inlineFonts(iconPath)}\n${await inlineFonts(fontPath)}`;
  const logo = await Bun.file(resolve(import.meta.dir, "../../../../public/logo.svg")).text();
  for (const revoked of [false, true]) {
    const response = await server.request(`/app/mail/Mb4kd2/code?tab=rights${revoked ? "&revoked=1" : ""}`, {
      headers: { "Accept-Language": "de", Cookie: "theme=light" },
    });
    expect(response.status).toBe(200);
    let documentHtml = (await response.text())
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
      .replace(/<link\b[^>]*>/g, "")
      .replace("</head>", `<style>${stylesheet}</style></head>`);
    documentHtml = documentHtml.replace('src="/branding/logo"', `src="data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}"`);
    documents.set(revoked, documentHtml);
    if (process.env.CODE_RIGHTS_SITE) {
      mkdirSync(process.env.CODE_RIGHTS_SITE, { recursive: true });
      await Bun.write(resolve(process.env.CODE_RIGHTS_SITE, revoked ? "revoked.html" : "index.html"), documentHtml);
    }
  }
  const ui = resolve(import.meta.dir, "../../../../../ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "CodeProjectRights.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: ["browser"],
    plugins: [
      {
        name: "rights-browser",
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
  if (!build.success) throw new AggregateError(build.logs, "Rights browser build failed");
  browserScript = await build.outputs.find((output) => output.kind === "entry-point")!.text();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  setSystemTime();
  for (const spy of spies) spy.mockRestore();
});

for (const width of [390, 1440])
  for (const revoked of [false, true])
    test(`Rights ${width} ${revoked ? "revoked" : "approved"}: canonical evidence survives the first client render in the real shell`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 1100 }, reducedMotion: "reduce" });
      const errors = pageErrors(page);
      try {
        await page.route("**/*", (route) => route.fulfill({ status: 503, body: "Fixture: unavailable" }));
        await page.setContent(documents.get(revoked)!);
        await settled(page);
        expect(await page.locator(".layout-header").count()).toBeGreaterThan(0);
        expect(await page.locator(".cp-rx").count()).toBe(1);
        const rightsText = await page.locator(".cp-rx").textContent();
        expect(rightsText).toContain(revoked ? "Zugriff entzogen am 29.10." : "zuerst in Version 1");
        expect(rightsText?.match(/Version 4 freigegeben 28.10. von Ben Schulz/g)).toHaveLength(1);
        expect(rightsText).not.toContain("Nicht mehr angefordert");
        expect(rightsText).not.toContain("Unterhaltungen verschieben");
        const metadata = await page.locator(".cp-right-history").evaluateAll((nodes) =>
          nodes.map((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return { lines: range.getClientRects().length, text: node.textContent, children: node.children.length };
          }),
        );
        expect(metadata).toHaveLength(4);
        for (const meta of metadata) {
          expect(meta.lines).toBe(1);
          expect(meta.children).toBe(0);
          expect(meta.text).toMatch(revoked ? /^Zugriff entzogen am 29\.10\.$/ : /^zuerst in Version \d+$/);
        }
        const geometry = await page.locator(".cp-rx").evaluate((root) =>
          [...root.querySelectorAll(".cp-grant")].map((row) => {
            const box = row.getBoundingClientRect();
            return { left: box.left, right: box.right, scroll: row.scrollWidth, width: row.clientWidth };
          }),
        );
        for (const row of geometry) {
          expect(row.left).toBeGreaterThanOrEqual(0);
          expect(row.right).toBeLessThanOrEqual(width);
          expect(row.scroll).toBeLessThanOrEqual(row.width + 1);
        }
        const gaps = await page.locator(".cp-grant:has(.cp-right-history)").evaluateAll((rows) =>
          rows.map((row) => {
            const title = row.querySelector(".cp-w")!.getBoundingClientRect();
            const target = row.querySelector(".cp-o")!.getBoundingClientRect();
            return target.top - title.bottom;
          }),
        );
        for (const gap of gaps) {
          expect(gap).toBeGreaterThanOrEqual(-1);
          expect(gap).toBeLessThanOrEqual(8);
        }
        const serverText = await page.locator(".cp-rx").textContent();
        const dataScript = await page.addScriptTag({
          type: "application/json",
          content: JSON.stringify(codeRightsProvenanceFixture("de", revoked)),
        });
        await dataScript.evaluate((node) => {
          if (node instanceof HTMLElement) node.id = "rights-data";
        });
        await page.addScriptTag({ type: "module", content: browserScript });
        await page.waitForSelector("[data-rights-root][data-parity]");
        expect(await page.locator(".cp-rx").textContent()).toBe(serverText);
        expect(errors).toEqual([]);
        expect(await page.locator(".cp-rx").count()).toBe(1);
      } finally {
        await page.close();
      }
    }, 15_000);
