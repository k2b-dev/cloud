import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../ui/test/browser";
import { WERKSTATT_BASE } from "./_fixtures/bases";
import { serveWerkstatt, werkstattEngine } from "./_fixtures/werkstatt-engine";
import {
  buildV2Browser,
  expectClean,
  openV2,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  type View,
  v2BuildMs,
  wide,
} from "./v2.browser-fixture";

// A Grids v2 page with a "…" in its head, inside the Cloud shell: on the phone the shell's bar shows that "…" beside its
// search and "Apps" stays, and the head lets its own go, so exactly one "…" opens the page's actions; on a wide screen
// the head keeps it as before. The shell is marked as the page's server render marks it (phone-page-menu.render.test),
// and its button runs as its island does in Cloud (v2.browser-harness.tsx).

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

let mia = "";
let open: (view: View) => ReturnType<typeof openV2>;
beforeAll(async () => {
  const { engine, ids } = await werkstattEngine();
  mia = `/app/grids/v2/werkstatt/rechnungen/${ids.get("re-mia")}`;
  open = (view) => openV2(view, mia, (tab) => serveWerkstatt(tab, engine), undefined, { pageMenu: true });
});

const pages = [
  {
    name: "base home",
    shot: "base-home",
    label: "Mehr zu dieser Base",
    entries: ["Einstellungen", "Zugriff", "Papierkorb"],
    open: (view: View) => openV2(view, `/app/grids/v2/${WERKSTATT_BASE.id}`, undefined, undefined, { pageMenu: true }),
  },
  { name: "record", shot: "record", label: "Weitere Aktionen", entries: ["Zu "], open: (view: View) => open(view) },
];

/** The buttons named `label` a person sees: in the shell's bar or in the page, outside a hidden or inert part. */
const seen = (tab: Page, label: string) =>
  tab.evaluate(
    (label) =>
      [...document.querySelectorAll<HTMLElement>(`button[aria-label="${label}"]`)]
        .filter((button) => !button.closest("[inert]") && button.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        .map((button) => (button.closest(".layout-header") ? "shell" : "page")),
    label,
  );

/** The entries of the open menu, as a person reads them. */
const entries = async (tab: Page) => (await tab.getByRole("menuitem").allInnerTexts()).map((text) => text.trim());

for (const page of pages) {
  test(`${page.name} at 390 px: one "…", in the shell's bar beside the search, opens the page's actions, and Apps stays`, async () => {
    const { context, tab, errors } = await page.open(phone);
    try {
      expect(await seen(tab, page.label)).toEqual(["shell"]);
      await expect(tab.locator('.layout-header [aria-label="Apps öffnen"]').first().isVisible()).resolves.toBe(true);
      await shoot(tab, `phone-page-menu-${page.shot}-390`);
      await tab.locator(".layout-header").getByRole("button", { name: page.label, exact: true }).click();
      await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
      const shown = await entries(tab);
      expect(shown).toHaveLength(page.entries.length);
      for (const [index, entry] of page.entries.entries()) expect(shown[index]).toStartWith(entry);
      await shoot(tab, `phone-page-menu-${page.shot}-390-open`);
      await tab.keyboard.press("Escape");
      await expectClean(tab);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`${page.name} at 1440 px: the head keeps its "…", and the shell shows none`, async () => {
    const { context, tab, errors } = await page.open(wide);
    try {
      expect(await seen(tab, page.label)).toEqual(["page"]);
      await shoot(tab, `phone-page-menu-${page.shot}-1440`);
      await tab.locator("[data-k2-workspace]").getByRole("button", { name: page.label, exact: true }).first().click();
      await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
      const shown = await entries(tab);
      for (const [index, entry] of page.entries.entries()) expect(shown[index]).toStartWith(entry);
      await tab.keyboard.press("Escape");
      await expectClean(tab);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}
