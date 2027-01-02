import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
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
export const buildSplitPage = async ({ files = false } = {}) => {
  const root = mkdtempSync(resolve(tmpdir(), "k2-split-islands-"));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  const { render } = await import("./page.server");
  const build = await Bun.build({
    entrypoints: [resolve(here, "page.entry.tsx")],
    target: "browser",
    // in files, as a page loads it, or in one piece
    ...(files
      ? { format: "esm" as const, splitting: true, outdir: resolve(root, "out"), naming: { entry: "[name].js", chunk: "chunk-[hash].js" } }
      : { format: "iife" as const }),
    conditions: ["browser", "development"],
    plugins: [solidTestPlugin("dom")],
  });
  if (!build.success) throw new AggregateError(build.logs, "the split page did not build");
  // the entry first, then the files it loads
  const scripts = build.outputs
    .filter(({ path }) => path.endsWith(".js"))
    .sort((a, b) => Number(b.kind === "entry-point") - Number(a.kind === "entry-point"));
  const texts = await Promise.all(scripts.map(async (output) => [basename(output.path), await output.text()] as const));
  return { render, script: texts[0]![1], files: new Map(files ? texts : []) };
};
export type SplitPage = Awaited<ReturnType<typeof buildSplitPage>>;

/** `until`: what the file `name` with this text waits for before the page gets it. */
export type OpenOptions = { width?: number; height?: number; touch?: boolean; until?: (text: string) => Promise<void> | undefined };

/** Opens the page from a server that reads the widths from the request's cookie; nothing of it is alive yet. */
export const openSplitPage = async (
  browser: Browser,
  { render, script, files }: SplitPage,
  props: PageProps | ((cookie: string) => PageProps),
  { width = 1440, height = 800, touch = false, until }: OpenOptions = {},
): Promise<{ page: Page; errors: string[] }> => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://split.test/**", async (route) => {
    const file = files.get(new URL(route.request().url()).pathname.slice(1));
    if (file !== undefined) {
      await until?.(file);
      return route.fulfill({ contentType: "text/javascript", body: file });
    }
    const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
    const html = render(typeof props === "function" ? props(cookie) : props);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${base}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    });
  });
  await load(page, files.size > 0 ? { url: `/${files.keys().next().value}` } : { content: script });
  return { page, errors };
};

/** Loads the page as the server sends it now. */
const load = async (page: Page, script: { url: string } | { content: string }) => {
  await page.goto("http://split.test/");
  await page.addScriptTag({ ...script, type: "url" in script ? "module" : undefined });
  await page.waitForFunction(() => window.__loaded === true);
  await settled(page);
};

/** Every island of the page comes alive, in the order of the page. */
export const wakeAll = async (page: Page) => {
  const count = await page.locator("solid-island, solid-client").count();
  for (let index = 0; index < count; index++) await page.evaluate((at) => window.__wake(at), index);
  await settled(page);
};
