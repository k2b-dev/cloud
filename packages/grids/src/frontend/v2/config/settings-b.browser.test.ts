import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchHookMs } from "../../../../../ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide, xl } from "../_harness/lane-b.browser-page";

// The configuration tab "Darstellung" (mockup cloud-dev/grids-v2-neu v20, part 4 D) in a real
// browser: the settings stand label-left with their control beside them, every change applies at once and the preview
// follows it, the form's fields keep their visibility and order, and the v2 rules and axe hold at 1920, 1440 and 390.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const display = "/app/grids/v2/werkstatt/ersatzteile/konfiguration/darstellung";
const settings = async (tab: import("playwright").Page) => JSON.parse((await tab.evaluate(() => document.body.dataset.settings)) ?? "{}");

describe("the tab Darstellung", () => {
  for (const view of [wide, phone])
    test(`keeps worst-case names, labels and values contained (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, `${display}?variant=worst`);
      try {
        await tab.locator(".gs-tset").waitFor();
        await shoot(tab, `grids-v2-darstellung-worst-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [xl, wide, phone])
    test(`shows record, tiles and calendar with a preview (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, display);
      try {
        // the phone names the page in the shell's bar; the tab's body is there at every width
        await tab.locator(".gs-tset").waitFor();
        await shoot(tab, `grids-v2-darstellung-light-${view.name}`);
        expect(await tab.locator(".gs-sec h2").allTextContents()).toEqual(["Datensatz", "Kacheln", "Kalender"]);
        expect(await tab.getByRole("link", { name: "Darstellung" }).getAttribute("aria-current")).toBe("page");
        // the preview shows the first part as its tile and its calendar entry
        const preview = tab.getByRole("complementary", { name: "Vorschau" });
        // (the phone's tiles leave the quiet first field out, as on the tiles view)
        expect((await preview.locator(".gk-card").innerText()).replace(/\s+/g, " ").trim()).toBe(
          view === phone ? "Bestellt Bremsbelag Shimano B01S 0 Stück 24,90 €" : "Bestellt Bremsbelag Shimano B01S SH-B01S 0 Stück 24,90 €",
        );
        expect((await preview.locator(".gs-ev").innerText()).replace(/\s+/g, " ").trim()).toBe(
          "Bremsbelag Shimano B01S Do., 03.12. · Regal B",
        );
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test("a change applies at once and the preview follows it", async () => {
    const { context, tab, errors } = await open(wide, display);
    try {
      await tab.getByRole("heading", { name: "Konfiguration Ersatzteile" }).waitFor();
      // no choice on the picture: the chip leaves the preview's tile
      await tab.getByRole("combobox", { name: "Auswahl auf dem Bild" }).click();
      await tab.getByRole("option", { name: "keins" }).click();
      await tab.waitForFunction(() => !document.querySelector(".gs-preview .gk-chip"));
      expect((await settings(tab)).tiles.choice).toBeNull();
      // no begin: the calendar entry leaves the preview
      await tab.getByRole("combobox", { name: "Beginn" }).click();
      await tab.getByRole("option", { name: "keins" }).click();
      await tab.waitForFunction(() => !document.querySelector(".gs-ev"));
      expect((await settings(tab)).calendar.start).toBeNull();
      // the record's name
      await tab.getByRole("textbox", { name: "Name eines Datensatzes" }).fill("Teil");
      expect((await settings(tab)).recordName).toBe("Teil");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
