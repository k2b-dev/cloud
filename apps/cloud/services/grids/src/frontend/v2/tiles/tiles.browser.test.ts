import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchHookMs, missedByFinger, offLook } from "../../../../../../../../packages/ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide, xl } from "../_harness/lane-b.browser-page";

// A table's view as tiles (mockup cloud-dev/grids-v2-neu v19, part 2, "Werkstatt › Ersatzteile") in a real browser:
// the cards hold picture, title and fields as the table chose them, each card is one link to its record, the kind
// switch shows the open kind and leads to the others, two cards stand side by side on the phone, the worst case and a
// full page break nothing, and a filter nothing matches says so.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const grid = "[data-k2-canvas] .gk-grid";

describe("the tiles view", () => {
  for (const view of [xl, wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`keeps the cards and the v2 rules (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/werkstatt/ersatzteile/tiles?variant=${variant}`);
        try {
          await tab.locator(grid).waitFor();
          await shoot(tab, `grids-v2-tiles-${variant}-light-${view.name}`);
          const cards = tab.locator(`${grid} .gk-card`);
          expect(await cards.count()).toBe(variant === "plain" ? 8 : 5);
          if (variant === "plain") {
            const second = cards.nth(1);
            expect(await second.getAttribute("href")).toBe("/app/grids/werkstatt/ersatzteile/et-002");
            expect(await second.getAttribute("aria-current")).toBe("true");
            expect((await second.innerText()).replace(/\s+/g, " ").trim()).toContain("Kette KMC X9");
            // "0 Stück" says the part is out, in red; the chosen choice stands on the picture
            expect(await cards.first().locator(".gk-foot [data-tone=bad]").textContent()).toBe("0 Stück");
            expect(await cards.first().locator(".gk-chip").textContent()).toBe("Bestellt");
          }
          // the phone shows two cards side by side; wider screens at least four
          const columns = await tab.evaluate(
            (selector) => getComputedStyle(document.querySelector(selector)!).gridTemplateColumns.split(" ").length,
            grid,
          );
          if (view === phone) expect(columns).toBe(2);
          else expect(columns).toBeGreaterThanOrEqual(4);
          // no card runs past its column, whatever its words
          const overflow = await tab.evaluate((selector) => {
            return [...document.querySelectorAll(`${selector} .gk-card`)].filter((card) => {
              const box = card.getBoundingClientRect();
              return [...card.querySelectorAll("*")].some((part) => part.getBoundingClientRect().right > box.right + 0.5);
            }).length;
          }, grid);
          expect(overflow).toBe(0);
          await expectClean(tab);
          expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 90_000);

  test("the kind switch shows tiles as the open kind and leads to the same view as a table or a calendar", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/tiles");
    try {
      const kinds = tab.getByRole("navigation", { name: "Art der Ansicht" });
      expect(await kinds.getByRole("link", { name: "Kacheln" }).getAttribute("aria-current")).toBe("true");
      expect(await kinds.getByRole("link", { name: "Tabelle" }).getAttribute("href")).toBe(
        "/app/grids/werkstatt/ersatzteile?ansicht=katalog&art=table",
      );
      expect(await kinds.getByRole("link", { name: "Kalender" }).getAttribute("href")).toBe(
        "/app/grids/werkstatt/ersatzteile?ansicht=katalog&art=calendar",
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  // the switch stands in a Canvas, which hides what stands out of it; narrower than 1024 px a menu takes its place
  for (const width of [1024, 1440])
    test(`a finger gets 44 × 44 px on every kind at ${width} px`, async () => {
      const { context, tab, errors } = await open({ ...wide, width, touch: true }, "/app/grids/werkstatt/ersatzteile/tiles");
      try {
        const kinds = tab.getByRole("navigation", { name: "Art der Ansicht" }).locator(".gw-kind");
        expect(await kinds.count()).toBe(3);
        expect(await missedByFinger(kinds)).toEqual([]);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  for (const [width, touch] of [
    [1024, true],
    [1440, false],
  ] as const)
    test(`the kinds have the quiet look of a segmented control at ${width} px with ${touch ? "touch" : "a mouse"}`, async () => {
      const { context, tab, errors } = await open({ ...wide, width, touch }, "/app/grids/werkstatt/ersatzteile/tiles");
      try {
        expect(await offLook(tab.getByRole("navigation", { name: "Art der Ansicht" }).locator(".gw-kind"))).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  test("a full page stays one grid and offers the next page", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/tiles?variant=many");
    try {
      expect(await tab.locator(`${grid} .gk-card`).count()).toBe(96);
      expect(await tab.getByRole("link", { name: "Weitere zeigen" }).getAttribute("href")).toBe("/app/grids/werkstatt/ersatzteile?nach=96");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const view of [wide, phone])
    test(`a filter nothing matches says so (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/ersatzteile/tiles?variant=empty");
      try {
        await tab.getByText("Kein Datensatz passt zu diesen Filtern").waitFor();
        expect(await tab.locator(grid).count()).toBe(0);
        await shoot(tab, `grids-v2-tiles-empty-light-${view.name}`);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
});
