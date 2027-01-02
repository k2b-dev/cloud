import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { pageErrors, waitInPage } from "../../../../../../packages/ui/test/browser";
import type { MailV2Server } from "./mail-v2.browser-server";

export const mailV2Page = async (browser: Pick<Browser, "newPage">, server: MailV2Server, options?: Parameters<Browser["newPage"]>[0]) => {
  const page = await browser.newPage(options);
  const origin = new URL(server.url).origin;
  // Chromium cancels in-flight module requests on network changes (the captured failure was ERR_NETWORK_CHANGED).
  // Fulfill them directly from this fixture's immutable build, as other fixtures serve their compiled scripts.
  // Real missing/invalid chunks still fail; API requests and the live socket keep their normal browser transport.
  await page.route(
    (asset) => asset.origin === origin && /^\/_ssr\/[\w-]+\.js$/.test(asset.pathname),
    async (route) => {
      const path = join(server.islandDirectory, new URL(route.request().url()).pathname.slice("/_ssr/".length));
      if (!existsSync(path)) return route.fulfill({ status: 404 });
      await route.fulfill({ path });
    },
  );
  return page;
};

/** A rejected island import is terminal: report it with its failed requests instead of waiting for readiness. */
export const waitForMailV2 = async (page: Page) => {
  const errors = pageErrors(page);
  try {
    await waitInPage(
      page,
      "Mail v2 ready",
      () => {
        const failed = document.documentElement.dataset.mailV2Error;
        if (failed) throw new Error(failed);
        return document.documentElement.dataset.mailV2Ready === "true";
      },
      () => errors,
    );
  } catch (error) {
    await page.close();
    throw error;
  }
};
