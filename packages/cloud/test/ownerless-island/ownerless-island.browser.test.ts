import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Browser } from "playwright";
import { buildIslands } from "../../../ssr/src/build";
import { islandIdFromFile } from "../../../ssr/src/island-id";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../ui/test/browser";
import { ownerlessRatchet } from "../../../ui/test/ownerless-known";

// Islands that @k2b/ssr builds for a test page (the SSR test servers of Cloud and Mail) take Solid's development
// build, so the launcher's guard reports a memo made outside any owner there too (follow-up of #5338). The island's
// module makes one as it loads.
const directory = import.meta.dir;
const out = mkdtempSync(join(tmpdir(), "cloud-ownerless-island-"));
const id = islandIdFromFile(resolve(directory, "Ownerless.island.tsx"), directory);
let script = "";
let browser: Browser;
beforeAll(async () => {
  await buildIslands({
    pattern: "Ownerless.island.tsx",
    cwd: directory,
    componentRoots: [directory],
    outdir: out,
    dev: true,
    verbose: false,
  });
  const found = [...new Bun.Glob(`**/${id}.js`).scanSync(out)][0];
  if (!found) throw new Error(`The build wrote no ${id}.js`);
  script = found;
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  // the memos this file makes on purpose, each checked by its test, are no finding for the ratchet
  ownerlessRatchet.consume();
  await browser?.close();
  rmSync(out, { recursive: true, force: true });
});

test("an island built in development mode for a test page fails the test on a memo outside any owner", async () => {
  const page = await browser.newPage();
  const errors = pageErrors(page);
  const served = join(out, dirname(script));
  try {
    await page.route("http://islands.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/")
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><script type="module" src="/${id}.js"></script>` });
      return route.fulfill({ path: join(served, path) });
    });
    await page.goto("http://islands.test/");
    await settled(page);
    expect(errors.some((error) => error.includes("computations created outside a createRoot"))).toBe(true);
  } finally {
    await page.close();
  }
}, 20_000);
