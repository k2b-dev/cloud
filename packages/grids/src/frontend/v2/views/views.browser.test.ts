import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchHookMs } from "../../../../../ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide } from "../_harness/lane-b.browser-page";

// A real table's views in a real browser (slice 8): engine rows of "Werkstatt › Ersatzteile" and "› Termine" through
// the views' own mapping into `ViewScreen`, as the server renders them, on the base's frame with the views' head.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const words = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

describe("a real table's views", () => {
  for (const view of [wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`tiles show the records as the display chose (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/v2/werkstatt/ersatzteile/view-tiles?variant=${variant}`);
        try {
          const cards = tab.locator("[data-k2-canvas] .gk-grid .gk-card");
          await cards.first().waitFor();
          await shoot(tab, `grids-v2-view-tiles-${variant}-light-${view.name}`);
          expect(await cards.count()).toBe(variant === "plain" ? 8 : 5);
          const first = cards.first();
          expect(await first.getAttribute("href")).toBe("/app/grids/v2/werkstatt/ersatzteile/1");
          expect(words(await first.innerText())).toContain("Bremsbelag Shimano B01S");
          expect(await first.locator(".gk-chip").textContent()).toBe("Bestellt");
          expect(words(await first.locator(".gk-foot [data-tone=bad]").textContent())).toBe("0 Stück");
          if (variant === "worst") expect(words(await cards.nth(4).innerText())).toBe("#11");
          // the phone's head names the table, as the mockup does
          if (view === phone) expect(words(await tab.locator("header").first().innerText())).toContain("Ersatzteile");
          // the views of the table are the head's tabs; "Neue Ansicht" makes one in place
          expect(await tab.getByRole("link", { name: /Katalog/ }).getAttribute("aria-current")).toBeTruthy();
          if (view === wide) expect(await tab.getByRole("button", { name: "Neue Ansicht", exact: true }).innerText()).toBe("");
          await expectClean(tab);
          expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 90_000);

  for (const view of [wide, phone])
    test(`a calendar places each record at its begin, in the colour of its kind (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/v2/werkstatt/termine/view-calendar");
      try {
        if (view === wide) {
          const entry = tab.locator(".gc-week a[href='/app/grids/v2/werkstatt/termine/1']");
          await entry.waitFor();
          expect(words(await entry.innerText())).toContain("Mia Lindqvist · Jonas");
          expect(await tab.locator(".gc-week a[href^='/app/grids/v2/werkstatt/termine/']").count()).toBe(8);
          expect(words(await tab.getByRole("group", { name: "Farben" }).innerText())).toBe("Annahme Reparatur Abholung Lieferung");
        } else {
          await tab.locator(".gc-agenda .gc-row").first().waitFor();
          expect(await tab.locator(".gc-agenda .gc-row").count()).toBe(8);
        }
        await shoot(tab, `grids-v2-view-calendar-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);
});
