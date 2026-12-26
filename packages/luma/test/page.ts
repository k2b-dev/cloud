import { join } from "node:path";
import type { Browser } from "playwright";
import { logo, photo } from "./files";

const build = await Bun.build({ entrypoints: [join(import.meta.dir, "in-page.ts")], target: "browser", format: "esm" });
const script = await build.outputs[0]!.text();
/** The files that the package only names: its fonts. */
const assets = await Promise.all(
  build.outputs
    .filter(({ kind }) => kind === "asset")
    .map(async (output) => [output.path.split("/").at(-1)!, new Uint8Array(await output.arrayBuffer())] as const),
);

/** Opens a page that has the package as `window.luma` and can load the given files by name. More files can be added to `served`. */
export const openPage = async (browser: Browser, files: Record<string, Uint8Array> = {}) => {
  const page = await browser.newPage();
  const requests: string[] = [];
  const served: Record<string, Uint8Array> = { photo, logo, ...Object.fromEntries(assets), ...files };
  await page.route("**/*", (route) => {
    // The worker that the page makes for itself. Only WebKit asks here for it.
    if (route.request().url().startsWith("blob:")) return route.fallback();
    const name = new URL(route.request().url()).pathname.slice(1);
    requests.push(name);
    if (!name) return route.fulfill({ body: "<!doctype html><title>Luma</title>", contentType: "text/html" });
    const body = served[name];
    return body ? route.fulfill({ body: Buffer.from(body) }) : route.fulfill({ status: 404 });
  });
  await page.goto("http://luma.test/");
  await page.addScriptTag({ content: script, type: "module" });
  await page.waitForFunction(() => window.luma !== undefined);
  return { page, requests, served };
};
