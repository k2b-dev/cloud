import { afterAll, beforeAll } from "bun:test";
import type { launchBrowser } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// The files that share this fixture build the site's assets once when they run in one process. The components and the
// server load after the plugin and the generated files they need.
registerSsrTestPlugin(await import("../../ssr"));
await (await import("../../build-assets")).buildAssets();
export const { showcases } = await import("./components");
export const { default: app } = await import("../../server");

type Browser = Awaited<ReturnType<typeof launchBrowser>>;

/**
 * Serves the site to a browser for the tests of the calling file. Read the result inside a test or a hook. The file passes
 * `launchBrowser` itself, because the test runner finds the files for WebKit by that import.
 */
export function serveSite(launch: typeof launchBrowser): () => { browser: Browser; origin: string } {
  let browser: Browser | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  beforeAll(async () => {
    browser = await launch();
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
  }, 120_000);
  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      server?.stop(true);
    }
  });
  return () => ({ browser: browser!, origin: `http://127.0.0.1:${server!.port}` });
}
