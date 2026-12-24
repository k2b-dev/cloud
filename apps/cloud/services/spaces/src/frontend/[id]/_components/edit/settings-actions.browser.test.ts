import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";

const screen = createScreenBrowser(resolve(import.meta.dir, "settings-actions.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

for (const [label, action, path] of [
  ["Ready", "Delete Status", "/columns/Col001"],
  ["Support / Open", "Delete wormhole", "/wormholes/Wormh1"],
] as const)
  test(`${action} stays busy when a new snapshot replaces the row object`, async () => {
    let finish!: (response: Response) => void;
    let writes = 0;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { context, tab, errors } = await screen.open(wide, "/settings-actions", {
      pages: ["/settings-actions"],
      api: (url, route) => {
        if (url.pathname.endsWith(path) && route.request().method() === "DELETE") {
          writes++;
          return pending;
        }
        return undefined;
      },
    });
    try {
      const menu = tab.getByRole("button", { name: `More actions for ${label}`, exact: true });
      await menu.click();
      await tab.getByRole("menuitem", { name: action, exact: true }).click();
      const question = tab.getByRole("alertdialog");
      await question.getByRole("button", { name: "Delete", exact: true }).click();
      await question.waitFor({ state: "detached" });
      await tab.getByRole("button", { name: "Replace rows", exact: true }).click();
      await menu.click();
      const remove = tab.getByRole("menuitem", { name: action, exact: true });
      expect(await remove.getAttribute("aria-disabled")).toBe("true");
      expect(writes).toBe(1);
      expect(errors).toEqual([]);
      finish(Response.json({ message: "Delete refused" }, { status: 500 }));
      await tab.getByText("Delete refused", { exact: true }).waitFor();
    } finally {
      finish(Response.json({}));
      await context.close();
    }
  }, 60_000);
