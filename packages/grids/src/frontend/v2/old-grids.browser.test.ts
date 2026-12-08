import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../../ui/test/browser";
import {
  buildV2Browser,
  openV2,
  origin,
  phone,
  serverPage,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "./v2.browser-fixture";

// Someone who follows an old link stays in the Cloud they know: the old Grids' "no longer available" comes in the same
// shell as every other page, with Cloud's logo and the apps of the rail, as the server draws it.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const address = "/app/grids/AbC123/table/Tbl001";
const apps = ["/app/grids", "/app/files", "/app/mail", "/app/spaces"];

for (const view of [wide, phone]) {
  test(`${view.name}: an address of the old Grids says so inside the whole Cloud shell`, async () => {
    const { oldGridsRoutes } = await import("./old-grids");
    const page = await serverPage(oldGridsRoutes, address);
    expect(page.status).toBe(404);
    const { context, tab, errors } = await openV2(view, address, async (tab) => {
      await tab.route(`${origin}${address}`, (route) =>
        route.fulfill({ status: 404, contentType: "text/html; charset=utf-8", body: page.html }),
      );
    });
    try {
      expect(await tab.getByRole("heading", { name: "Das gibt es nicht mehr" }).isVisible()).toBe(true);
      const rail = tab.locator("[data-cloud-rail-apps]");
      expect(await Promise.all(apps.map((href) => rail.locator(`a[href="${href}"]`).count()))).toEqual(apps.map(() => 1));
      if (view === wide) {
        const logo = tab.locator(".layout-rail-logo img");
        expect(await logo.isVisible()).toBe(true);
        expect(await logo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
        expect(await Promise.all(apps.map((href) => rail.locator(`a[href="${href}"]`).isVisible()))).toEqual(apps.map(() => true));
      } else {
        expect(await tab.locator(".layout-header").isVisible()).toBe(true);
      }
      await shoot(tab, `old-grids-404-${view.name}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
