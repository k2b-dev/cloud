import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchHookMs } from "../../../../../ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide, xl } from "../_harness/lane-b.browser-page";

// The configuration tabs "Darstellung" and "Formular" (mockup cloud-dev/grids-v2-neu v19, part 4 D and E) in a real
// browser: the settings stand label-left with their control beside them, every change applies at once and the preview
// follows it, the form's fields keep their visibility and order, and the v2 rules and axe hold at 1920, 1440 and 390.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const display = "/app/grids/v2/werkstatt/ersatzteile/konfiguration/darstellung";
const form = "/app/grids/v2/werkstatt/auftraege/konfiguration/formular";
const settings = async (tab: import("playwright").Page) => JSON.parse((await tab.evaluate(() => document.body.dataset.settings)) ?? "{}");

describe("the tab Darstellung", () => {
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

describe("the tab Formular", () => {
  for (const view of [xl, wide, phone])
    test(`shows the public link and the fields with their visibility (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, form);
      try {
        await tab.locator(".gs-tset").waitFor();
        await shoot(tab, `grids-v2-formular-light-${view.name}`);
        expect(await tab.getByRole("switch", { name: "Öffentliches Formular" }).isChecked()).toBe(true);
        await expect(tab.getByText("cloud.example.org/f/werkstatt-auftrag")).toBeTruthy();
        const rows = tab.locator(".gs-flist .gs-r");
        expect(await rows.count()).toBe(7);
        expect((await rows.nth(0).innerText()).replace(/\s+/g, " ").trim()).toBe("Kontakt sichtbar, Pflicht");
        expect((await rows.nth(6).innerText()).replace(/\s+/g, " ").trim()).toBe("Status Standard: Offen nur intern");
        // the preview shows the visible fields only, the required ones with a star
        const labels = await tab.locator(".gs-fprev .gs-fld-label").allInnerTexts();
        expect(labels.map((label) => label.replace(/\s+/g, " ").trim())).toEqual([
          "Kontakt *",
          "Telefon",
          "Fahrrad",
          "Wunsch *",
          "Wunschtermin",
        ]);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test("visibility and order change at once; a field made internal leaves the preview", async () => {
    const { context, tab, errors } = await open(wide, form);
    try {
      await tab.getByRole("heading", { name: "Konfiguration Aufträge" }).waitFor();
      await tab
        .locator(".gs-r", { hasText: "Telefon" })
        .getByRole("button", { name: /sichtbar/ })
        .click();
      await tab
        .getByRole("menuitemcheckbox", { name: "nur intern" })
        .or(tab.getByRole("menuitem", { name: "nur intern" }))
        .click();
      await tab.waitForFunction(
        () => ![...document.querySelectorAll(".gs-fprev .gs-fld-label")].some((label) => label.textContent?.includes("Telefon")),
      );
      expect((await settings(tab)).fields[1]).toEqual({ id: "telefon", visibility: "internal" });
      // the keyboard on the grip moves a field: Wunsch one place up
      const grip = tab.getByRole("button", { name: "Wunsch verschieben" });
      await grip.focus();
      await tab.keyboard.press("Space");
      await tab.keyboard.press("ArrowUp");
      await tab.keyboard.press("Space");
      await tab.waitForFunction(() => document.querySelectorAll(".gs-flist .gs-nm")[2]?.textContent === "Wunsch");
      expect((await settings(tab)).fields.map((field: { id: string }) => field.id).slice(0, 4)).toEqual([
        "kontakt",
        "telefon",
        "wunsch",
        "fahrrad",
      ]);
      // the public switch hides the link and its settings
      // the switch's box is drawn over its input: a press on the drawing reaches it
      await tab.locator(".gs-act").click();
      await tab.waitForFunction(() => !document.querySelector(".gs-link"));
      expect((await settings(tab)).public).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
