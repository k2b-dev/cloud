import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);

// The actions of a row take no clicks until the row is pointed at, and the panel is their child (#6683).
test("a press of the mouse on Save in a row's Due panel saves this task's day and opens no other task", async () => {
  const writes: { path: string; body: unknown }[] = [];
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list", "usual", {
    api: (url, route) => {
      if (route.request().method() !== "PATCH") return undefined;
      writes.push({ path: url.pathname, body: route.request().postDataJSON() });
      return {};
    },
  });
  try {
    const before = tab.url();
    const row = tab.locator(".sl-it").filter({ hasText: "Clear out shelf B" });
    const id = new URL((await row.locator("a.sl-t").getAttribute("href"))!, before).searchParams.get("item");
    await row.hover();
    await row.getByRole("button", { name: "Due" }).click();
    const panel = tab.locator('[data-k2-part="Popover"]');
    await panel.getByRole("textbox", { name: "Date" }).fill("11/30/2026");
    await settled(tab);
    const save = (await panel.getByRole("button", { name: "Save", exact: true }).boundingBox())!;
    const at = [save.x + save.width / 2, save.y + save.height / 2] as const;
    // the panel lies over the rows below; the pointer leaves the row on its way to the button
    expect(await row.evaluate((element, y) => element.getBoundingClientRect().bottom < y, at[1])).toBe(true);
    await tab.mouse.move(...at, { steps: 5 });
    await settled(tab);
    await tab.mouse.down();
    await tab.mouse.up();
    await settled(tab);
    expect({ writes, url: tab.url() }).toEqual({
      writes: [{ path: `/api/spaces/Space1/items/${id}`, body: { deadline: "2026-11-30" } }],
      url: before,
    });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
