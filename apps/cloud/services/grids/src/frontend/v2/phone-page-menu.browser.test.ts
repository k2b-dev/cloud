import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../../../../../packages/ui/test/browser";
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
// and its button runs as its island does in Cloud (v2.browser-harness.tsx). Every count takes all the "…" a person sees,
// whatever they are named: the page's, the shell's, and a head's own fold of its buttons.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

type Configure = (tab: Page) => Promise<void>;
let open: (view: View, configure?: Configure) => ReturnType<typeof openV2>;
let openLong: (view: View) => ReturnType<typeof openV2>;
beforeAll(async () => {
  const [usual, long] = await Promise.all([werkstattEngine(), werkstattEngine({ names: [LONG] })]);
  const mia = (ids: Map<string, number>) => `/app/grids/werkstatt/rechnungen/${ids.get("re-mia")}`;
  open = (view, configure) =>
    openV2(
      view,
      mia(usual.ids),
      async (tab) => {
        await serveWerkstatt(tab, usual.engine);
        await configure?.(tab);
      },
      undefined,
      { pageMenu: true },
    );
  openLong = (view) => openV2(view, mia(long.ids), (tab) => serveWerkstatt(tab, long.engine), undefined, { pageMenu: true });
});

/** A customer's name too long to stand beside the record's deeds even on two lines (a head's name wraps before its
 * deeds fold), so its head folds them. */
const LONG =
  "Fahrradwerkstatt Lindqvist-Hohenberg am Bodensee für Lastenräder, Tandems und Liegeräder GmbH & Co. KG, Ersatzteilversorgung, Kundendienst und Werkstattkoordination für den ganzen Landkreis Konstanz";

const pages = [
  {
    name: "base home",
    shot: "base-home",
    label: "Mehr zu dieser Base",
    entries: ["Einstellungen", "Zugriff", "In den Papierkorb"],
    open: (view: View, configure?: Configure) => openV2(view, `/app/grids/${WERKSTATT_BASE.id}`, configure, undefined, { pageMenu: true }),
  },
  {
    name: "record",
    shot: "record",
    label: "Weitere Aktionen",
    entries: ["Zu "],
    open: (view: View, configure?: Configure) => open(view, configure),
  },
];

/** Every "…" a person sees, whatever its name: where it stands (the shell's bar or the page) and its name. */
const dots = (tab: Page) =>
  tab.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("button:has(.ti-dots)")]
      .filter((button) => !button.closest("[inert]") && button.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((button) => `${button.closest(".layout-header") ? "shell" : "page"}: ${button.getAttribute("aria-label")}`),
  );

/** The entries of the open menu, as a person reads them. */
const entries = async (tab: Page) => (await tab.getByRole("menuitem").allInnerTexts()).map((text) => text.trim());

for (const page of pages) {
  test(`${page.name} at 390 px: one "…", in the shell's bar beside the search, opens the page's actions, and Apps stays`, async () => {
    const { context, tab, errors } = await page.open(phone);
    try {
      expect(await dots(tab)).toEqual([`shell: ${page.label}`]);
      await tab.locator('.layout-header [aria-label="Apps öffnen"]').first().waitFor({ state: "visible" });
      await shoot(tab, `phone-page-menu-${page.shot}-390`);
      const bar = tab.locator(".layout-header").getByRole("button", { name: page.label, exact: true });
      await bar.click();
      await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
      const shown = await entries(tab);
      expect(shown).toHaveLength(page.entries.length);
      for (const [index, entry] of page.entries.entries()) expect(shown[index]).toStartWith(entry);
      // the bar's "…" says that the head's menu is open, and names it
      const named = await bar.evaluate((button) => {
        const id = button.getAttribute("aria-controls");
        const menu = id ? document.getElementById(id) : null;
        return { expanded: button.getAttribute("aria-expanded"), role: menu?.getAttribute("role"), shows: menu?.checkVisibility() };
      });
      expect(named).toEqual({ expanded: "true", role: "menu", shows: true });
      await shoot(tab, `phone-page-menu-${page.shot}-390-open`);
      await tab.keyboard.press("Escape");
      // closed again, with the focus back on the bar's "…"
      await tab.locator('.layout-header [data-k2-host-menu-button][aria-expanded="false"]').filter({ visible: true }).waitFor();
      await tab.waitForFunction(() => document.activeElement?.hasAttribute("data-k2-host-menu-button") === true);
      await expectClean(tab);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`${page.name} at 1440 px: the head keeps its "…", and the shell shows none`, async () => {
    const { context, tab, errors } = await page.open(wide);
    try {
      expect(await dots(tab)).toEqual([`page: ${page.label}`]);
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

// The shell's bar shows under 48rem, so with a smaller font of the browser (12 px: 576 px) it goes before the page's
// phone layout does (768 px). The head lets its "…" go exactly where the bar shows it: one "…" at every width around
// both edges. Only Chromium sets the browser's font size (Page.setFontSizes); WebKit checks the edge at the usual size.
const smallFont: Configure = async (tab) => {
  const cdp = await tab.context().newCDPSession(tab);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 12 } });
};
for (const page of pages)
  test(`${page.name}: one "…" at every width around the bar's edge, also with a smaller font of the browser`, async () => {
    const runs = [
      ...[767, 768].map((width) => ({ width, configure: undefined })),
      ...(browserName === "chromium" ? [560, 575, 576, 600, 700, 767].map((width) => ({ width, configure: smallFont })) : []),
    ];
    for (const { width, configure } of runs) {
      const { context, tab, errors } = await page.open({ width, height: 800, touch: false, name: String(width) }, configure);
      try {
        const where = configure ? `${width} px at 12 px` : `${width} px`;
        const shell = await tab.evaluate(() => matchMedia("not all and (min-width: 64rem)").matches);
        expect({ where, dots: await dots(tab) }).toEqual({ where, dots: [`${shell ? "shell" : "page"}: ${page.label}`] });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

// A record whose name leaves no room for its deeds: they fold into the page's one "…" ("Weitere Aktionen") at every
// width, first the deeds, then a line, then the page's own entries. The main action (Finalisieren) never folds: it stays
// in the head on a wide screen and stands in the record's foot on the phone. On a wide screen that "…" stands in the head; on
// the phone in the shell's bar, which opens the head's own menu (`hostedMenus`), and the head draws no "…" of its own.
for (const view of [wide, phone])
  test(`a record with a long name at ${view.width} px: one "…" holds its folded deeds and the page's entries`, async () => {
    const { context, tab, errors } = await openLong(view);
    try {
      const all = await dots(tab);
      await shoot(tab, `phone-page-menu-record-long-${view.name}`);
      if (view === wide) {
        expect(all).toEqual(["page: Weitere Aktionen"]);
        await tab.locator("[data-k2-workspace]").getByRole("button", { name: "Weitere Aktionen", exact: true }).first().click();
        await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
        const shown = await entries(tab);
        // the main action stays in the head, beside the "…": it does not fold
        expect(shown[0]).toBe("Löschen");
        expect(shown).not.toContain("Finalisieren");
        expect(shown.at(-1)).toStartWith("Zu ");
        await tab.keyboard.press("Escape");
        await tab.locator("[data-k2-workspace]").getByRole("button", { name: "Finalisieren", exact: true }).waitFor({ state: "visible" });
        await tab.locator("[data-k2-workspace]").getByRole("button", { name: "Weitere Aktionen", exact: true }).first().click();
        await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
        await shoot(tab, `phone-page-menu-record-long-${view.name}-open`);
        await tab.keyboard.press("Escape");
      } else {
        expect(all).toEqual(["shell: Weitere Aktionen"]);
        await tab.locator(".layout-header").getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
        await tab.getByRole("menuitem").first().waitFor({ state: "visible" });
        const shown = await entries(tab);
        // the main action stands in the phone's foot, not in the "…"
        expect(shown).toHaveLength(2);
        expect(shown[0]).toBe("Löschen");
        expect(shown[1]).toStartWith("Zu ");
        // the head's own menu, opened from the bar: the line between the deeds and the page's own entries is its own
        const menu = tab.locator('[data-k2-part="Menu"]').filter({ visible: true });
        expect(await menu.count()).toBe(1);
        expect(await menu.getByRole("separator").count()).toBe(1);
        await shoot(tab, `phone-page-menu-record-long-${view.name}-open`);
        // a folded deed runs in the page from the bar: "Löschen" asks first, as its button does
        await tab.getByRole("menuitem", { name: "Löschen", exact: true }).click();
        await tab.getByRole("alertdialog").waitFor({ state: "visible" });
        await tab.keyboard.press("Escape");
        await tab.locator('[data-slot="foot"]').getByRole("button", { name: "Finalisieren", exact: true }).waitFor({ state: "visible" });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
