import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../../../../packages/ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide, xl } from "../_harness/lane-b.browser-page";

// A table's view as a calendar (mockup cloud-dev/grids-v2-neu v19, part 3, "Werkstatt › Termine") in a real browser
// (Chromium; WebKit with TEST_BROWSER=webkit): the week of @k2b/ui Calendar with the records as entries, the legend and
// the kind switch in its toolbar; the entries are opaque and lie above the hour lines, and only the blue now line lies
// above them (maintainer, grids-v2-neu v11); on the phone the week is a day list.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const address = (variant = "plain") => `/app/grids/werkstatt/termine/calendar?variant=${variant}`;
const band = (tab: Page, title: string) => tab.locator(".k2b-calendar-band", { hasText: title });

/** What lies on top at a point, and whether it belongs to the given band or to the now line. */
const topAt = (tab: Page, x: number, y: number) =>
  tab.evaluate(
    ([x, y]) => {
      const element = document.elementFromPoint(x, y);
      return {
        band: element?.closest(".k2b-calendar-band")?.textContent ?? null,
        now: Boolean(element?.closest(".k2b-calendar-now")),
        line: Boolean(element?.closest(".k2b-calendar-week__lines")),
      };
    },
    [x, y] as const,
  );

describe("the calendar view", () => {
  for (const view of [xl, wide])
    for (const variant of ["plain", "worst"] as const)
      test(`shows the week with its entries and the v2 rules (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, address(variant));
        try {
          await band(tab, "Lastenrad, Bremse vorne").waitFor();
          await shoot(tab, `grids-v2-calendar-${variant}-light-${view.name}`);
          // the worst case has an entry over midnight, folded into the night under the day's hours
          const bands = await tab.locator(".k2b-calendar-band").count();
          if (variant === "plain") expect(bands).toBe(8);
          // crowded hours fold into "+n": at least every entry of the plain week stands
          else expect(bands).toBeGreaterThanOrEqual(8);
          // the legend and the kind switch stand in the calendar's toolbar
          expect((await tab.locator(".gc-legend").innerText()).replace(/\s+/g, " ").trim()).toBe("Annahme Reparatur Abholung Lieferung");
          expect(
            await tab
              .getByRole("navigation", { name: "Art der Ansicht" })
              .getByRole("link", { name: "Kalender" })
              .getAttribute("aria-current"),
          ).toBe("true");
          expect(await band(tab, "Lastenrad, Bremse vorne").locator("a").first().getAttribute("href")).toBe(
            "/app/grids/werkstatt/termine/t-03",
          );
          // every entry shows its title and who it is for, and no line is cut at the entry's bottom edge
          expect((await band(tab, "Inspektion annehmen").innerText()).replace(/\s+/g, " ").trim()).toContain("Mia Lindqvist · Jonas");
          const cut = await tab.evaluate(() =>
            [...document.querySelectorAll(".k2b-calendar-band")].flatMap((entry) => {
              const box = entry.getBoundingClientRect();
              return [...entry.querySelectorAll(".k2b-calendar-event__title, .k2b-calendar-event__meta")]
                .filter((line) => line.getBoundingClientRect().bottom > box.bottom + 0.5)
                .map((line) => line.textContent);
            }),
          );
          expect(cut).toEqual([]);
          // the phone's day list waits for the phone
          await tab.locator(".gc-list").waitFor({ state: "hidden" });
          await expectClean(tab);
          expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 90_000);

  test("entries are opaque and lie above the hour lines; only the now line lies above them", async () => {
    const { context, tab, errors } = await open(wide, address());
    try {
      const long = band(tab, "Lastenrad, Bremse vorne");
      await long.waitFor();
      // the now line lets the pointer through; the test hit-tests it to see what is painted on top
      await tab.addStyleTag({ content: ".k2b-calendar-now { pointer-events: auto !important; }" });
      const box = (await long.boundingBox())!;
      // an opaque fill: nothing behind shows through
      const alpha = await long.evaluate((element) => {
        const colour = getComputedStyle(element).backgroundColor;
        const parts = colour.match(/[\d.]+/g) ?? [];
        return parts.length === 4 ? Number(parts[3]) : 1;
      });
      expect(alpha).toBe(1);
      // every hour line that crosses the entry passes behind it: at the line, the entry is on top
      const crossing = await tab.evaluate(
        ([top, bottom]) =>
          [...document.querySelectorAll(".k2b-calendar-week__line")]
            .map((line) => line.getBoundingClientRect().top)
            .filter((y) => y > top + 2 && y < bottom - 2),
        [box.y, box.y + box.height] as const,
      );
      expect(crossing.length).toBeGreaterThanOrEqual(3);
      for (const y of crossing) {
        const top = await topAt(tab, box.x + box.width / 2, y + 0.5);
        expect(top.band).toContain("Lastenrad, Bremse vorne");
        expect(top.line).toBe(false);
      }
      // today at 10:18 the running entry "Inspektion annehmen" lies under the now line, which stays on top of it
      const running = (await band(tab, "Inspektion annehmen").boundingBox())!;
      const now = (await tab.locator(".k2b-calendar-now").first().boundingBox())!;
      expect(now.y).toBeGreaterThan(running.y);
      expect(now.y).toBeLessThan(running.y + running.height);
      const atNow = await topAt(tab, running.x + running.width / 2, now.y + now.height / 2);
      expect(atNow.now).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  for (const variant of ["plain", "worst", "empty"] as const)
    test(`on the phone the week is a day list (390, ${variant})`, async () => {
      const { context, tab, errors } = await open(phone, address(variant));
      try {
        await tab.locator(".gc-agenda").waitFor();
        await shoot(tab, `grids-v2-calendar-${variant}-light-390`);
        await tab.locator(".gc-week").waitFor({ state: "hidden" });
        expect(await tab.locator(".gc-weeknav b").textContent()).toBe("KW 49");
        expect(await tab.getByRole("link", { name: "Nächste Woche" }).getAttribute("href")).toBe(
          "/app/grids/werkstatt/termine?ansicht=woche&woche=2026-12-07",
        );
        if (variant === "plain") {
          expect((await tab.locator(".gc-day").first().innerText()).replace(/\s+/g, " ")).toBe("Heute · Mo., 30.11.");
          const first = tab.locator(".gc-row").first();
          expect((await first.innerText()).replace(/\s+/g, " ").trim()).toBe("09:00 10:30 Inspektion annehmen Mia Lindqvist · Jonas");
          expect(await first.getAttribute("href")).toBe("/app/grids/werkstatt/termine/t-01");
          expect(await tab.locator(".gc-day").count()).toBe(5);
        }
        if (variant === "empty") await tab.getByText("Keine Termine in dieser Woche").waitFor();
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
});
