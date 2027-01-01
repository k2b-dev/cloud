import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { pageErrors, settled } from "../browser";
import { solidTestPlugin } from "../solid-test-plugin";
import { registerSsrTestPlugin } from "../ssr-test-plugin";
import type {} from "./page.entry";
import type { PageProps } from "./page.server";

const here = import.meta.dir;
// the shipped sheet, which sees through an island's element, and the style every page of @k2b/ssr carries
const css = shippedV2Css(readFileSync(resolve(here, "../../src/v2/v2.css"), "utf8"));
const base = "solid-island,solid-client{display:contents}html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}";

/** The page's script and the server that renders it, compiled as `@k2b/ssr` compiles a page with islands. */
export const buildSplitPage = async () => {
  const root = mkdtempSync(resolve(tmpdir(), "k2-split-islands-"));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  const { render } = await import("./page.server");
  const build = await Bun.build({
    entrypoints: [resolve(here, "page.entry.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser", "development"],
    plugins: [solidTestPlugin("dom")],
  });
  if (!build.success) throw new AggregateError(build.logs, "the split page did not build");
  return { render, script: await build.outputs[0]!.text() };
};
export type SplitPage = Awaited<ReturnType<typeof buildSplitPage>>;

export type OpenOptions = { width?: number; height?: number; touch?: boolean };

/** Opens the page from a server that reads the widths from the request's cookie; nothing of it is alive yet. */
export const openSplitPage = async (
  browser: Browser,
  { render, script }: SplitPage,
  props: PageProps | ((cookie: string) => PageProps),
  { width = 1440, height = 800, touch = false }: OpenOptions = {},
): Promise<{ page: Page; errors: string[] }> => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://split.test/**", async (route) => {
    const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
    const html = render(typeof props === "function" ? props(cookie) : props);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${base}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    });
  });
  await load(page, script);
  return { page, errors };
};

/** Loads the page (again) as the server sends it now. */
export const load = async (page: Page, script: string) => {
  await page.goto("http://split.test/");
  await page.addScriptTag({ content: script });
  await page.waitForFunction(() => window.__loaded === true);
  await settled(page);
};

/** Every island of the page comes alive, in the order of the page. */
export const wakeAll = async (page: Page) => {
  const count = await page.locator("solid-island, solid-client").count();
  for (let index = 0; index < count; index++) await page.evaluate((at) => window.__wake(at), index);
  await settled(page);
};
