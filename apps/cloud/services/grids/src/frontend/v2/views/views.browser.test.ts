import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../../../../packages/ui/test/browser";
import { PART_ROWS } from "../_fixtures/views";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide } from "../_harness/lane-b.browser-page";

// A real table's views in a real browser (slice 8): engine rows of "Werkstatt › Ersatzteile" and "› Termine" through
// the views' own mapping into `ViewScreen`, as the server renders them, on the base's frame with the views' head.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const words = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

/** The option colours of "Art" (the field's `colors`): Annahme blue, Reparatur emerald, Abholung amber, Lieferung violet. */
const KINDS = { Annahme: "#2563eb", Reparatur: "#047857", Abholung: "#b45309", Lieferung: "#7c3aed" };
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;

describe("a real table's views", () => {
  for (const view of [wide, phone])
    for (const variant of ["plain", "worst"] as const)
      test(`tiles show the records as the display chose (${view.name}, ${variant})`, async () => {
        const { context, tab, errors } = await open(view, `/app/grids/werkstatt/ersatzteile/view-tiles?variant=${variant}`);
        try {
          const cards = tab.locator("[data-k2-canvas] .gk-grid .gk-card");
          await cards.first().waitFor();
          await shoot(tab, `grids-v2-view-tiles-${variant}-light-${view.name}`);
          expect(await cards.count()).toBe(variant === "plain" ? 8 : 5);
          const first = cards.first();
          expect(await first.getAttribute("href")).toBe("/app/grids/werkstatt/ersatzteile/1");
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
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/termine/view-calendar");
      try {
        if (view === wide) {
          const entry = tab.locator(".gc-week a[href='/app/grids/werkstatt/termine/1']");
          await entry.waitFor();
          expect(words(await entry.innerText())).toContain("Mia Lindqvist · Jonas");
          expect(await tab.locator(".gc-week a[href^='/app/grids/werkstatt/termine/']").count()).toBe(8);
          expect(words(await tab.getByRole("group", { name: "Farben" }).innerText())).toBe("Annahme Reparatur Abholung Lieferung");
          // each kind stands in its option's own colour, in the legend and on its entries (1 Annahme, 2 Abholung, 3 Reparatur)
          const legend = await tab
            .getByRole("group", { name: "Farben" })
            .locator("i")
            .evaluateAll((all) => all.map((mark) => getComputedStyle(mark).backgroundColor));
          expect(legend).toEqual(Object.values(KINDS).map(rgb));
          const accents: string[] = [];
          for (const id of [1, 2, 3])
            accents.push(
              await tab.locator(`.gc-week a[href='/app/grids/werkstatt/termine/${id}']`).evaluate((link) => {
                const own =
                  link.closest("[style*='--k2b-calendar-accent']") ?? link.querySelector("[style*='--k2b-calendar-accent']") ?? link;
                return getComputedStyle(own).getPropertyValue("--k2b-calendar-accent").trim().toLowerCase();
              }),
            );
          expect(accents).toEqual([KINDS.Annahme, KINDS.Abholung, KINDS.Reparatur]);
        } else {
          await tab.locator(".gc-agenda .gc-row").first().waitFor();
          expect(await tab.locator(".gc-agenda .gc-row").count()).toBe(8);
          // the agenda's dots: the same colours, in time order (Annahme, Abholung, Reparatur)
          const dots = await tab
            .locator(".gc-agenda .gc-row .gc-dot")
            .evaluateAll((all) => all.slice(0, 3).map((dot) => getComputedStyle(dot).backgroundColor));
          expect(dots).toEqual([KINDS.Annahme, KINDS.Abholung, KINDS.Reparatur].map(rgb));
          // and in words, as the phone shows no legend
          const lines = (await tab.locator(".gc-agenda .gc-row .gc-meta").allInnerTexts()).slice(0, 3).map(words);
          expect(lines).toEqual(["Annahme · Mia Lindqvist · Jonas", "Abholung · Küche Lindqvist", "Reparatur · Campus-Café Nord · Sami"]);
        }
        await shoot(tab, `grids-v2-view-calendar-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  // the light step of each option's colour on a dark page (`--k2-data-<name>`), as its chip in a table takes it
  const DARK = { Annahme: "#60a5fa", Reparatur: "#34d399", Abholung: "#fbbf24", Lieferung: "#a78bfa" };
  const darken = (tab: Page) => tab.evaluate(() => document.documentElement.classList.add("dark"));

  for (const view of [wide, phone])
    test(`a tile's choice stands in its option's own colour, also on a dark page (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/ersatzteile/view-tiles");
      try {
        const chip = tab.locator("[data-k2-canvas] .gk-card").first().locator(".gk-chip");
        await chip.waitFor();
        const tone = () => chip.evaluate((element) => getComputedStyle(element).getPropertyValue("--gk-c").trim().toLowerCase());
        const color = await chip.getAttribute("data-color");
        const light = await tone();
        await darken(tab);
        await shoot(tab, `grids-v2-view-tiles-dark-${view.name}`);
        // "Bestellt" is amber in the field's `colors`; its chip mixes the tone into the surface, opaque on the photo
        expect([color, light, await tone()]).toEqual(["amber", "#b45309", "#fbbf24"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [wide, phone])
    test(`on a dark page the calendar's legend and agenda dots take each option's light step (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/termine/view-calendar");
      try {
        await darken(tab);
        await tab
          .locator(view === wide ? ".gc-week a[href='/app/grids/werkstatt/termine/1']" : ".gc-agenda .gc-row")
          .first()
          .waitFor();
        await shoot(tab, `grids-v2-view-calendar-dark-${view.name}`);
        if (view === wide) {
          const legend = await tab
            .getByRole("group", { name: "Farben" })
            .locator("i")
            .evaluateAll((all) => all.map((mark) => getComputedStyle(mark).backgroundColor));
          expect(legend).toEqual(Object.values(DARK).map(rgb));
        } else {
          const dots = await tab
            .locator(".gc-agenda .gc-row .gc-dot")
            .evaluateAll((all) => all.slice(0, 3).map((dot) => getComputedStyle(dot).backgroundColor));
          expect(dots).toEqual([DARK.Annahme, DARK.Abholung, DARK.Reparatur].map(rgb));
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [wide, phone])
    test(`a calendar of loans names each by the item it lends, and by its own number when the item is unknown (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/ausleihen/view-calendar?variant=loans");
      try {
        const loans = "/app/grids/werkstatt/ausleihen";
        if (view === wide) {
          await tab.locator(`.gc-week a[href='${loans}/1']`).waitFor();
          await shoot(tab, "grids-v2-view-calendar-loans-light-1440");
          // the entry's words and its link's name both begin with the item, never with the loan's number
          for (const [id, title] of [
            [1, "Akkuschrauber"],
            [2, "Lastenrad"],
            [3, "Beamer"],
            [4, "#4"],
          ] as const) {
            const entry = tab.locator(`.gc-week a[href='${loans}/${id}']`);
            expect(words(await entry.innerText()).startsWith(title)).toBe(true);
            expect(await tab.getByRole("link", { name: new RegExp(`^${title}`) }).getAttribute("href")).toBe(`${loans}/${id}`);
          }
        } else {
          await tab.locator(".gc-agenda .gc-row").first().waitFor();
          await shoot(tab, "grids-v2-view-calendar-loans-light-390");
          const rows = await tab.locator(".gc-agenda .gc-row").allInnerTexts();
          expect(rows.map((row) => ["Akkuschrauber", "Lastenrad", "Beamer", "#4"].find((title) => words(row).includes(title)))).toEqual([
            "Akkuschrauber",
            "Lastenrad",
            "Beamer",
            "#4",
          ]);
        }
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [wide, phone])
    test(`a calendar shows the filters that leave out appointments, and the way to take them away (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, "/app/grids/werkstatt/termine/view-calendar?variant=filtered");
      try {
        const entries = tab.locator(view === wide ? ".gc-week a[href*='/termine/']" : ".gc-agenda .gc-row");
        await entries.first().waitFor({ state: "visible" });
        expect(await entries.count()).toBe(2);
        const status = tab.locator(".k2-pane .k2-filters");
        await status.getByText("Lindqvist").filter({ visible: true }).first().waitFor();
        // the days order a calendar: its bar offers no sort
        expect(await status.getByText("ID ↓").count()).toBe(0);
        await shoot(tab, `grids-v2-view-calendar-filtered-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        // without it: the same week again, with every appointment
        await tab.getByRole("button", { name: "Filter Kunde entfernen" }).filter({ visible: true }).click();
        await tab.waitForURL((url) => !url.searchParams.has("kunde"));
        const search = new URL(tab.url()).searchParams;
        expect([search.get("view"), search.get("stand"), search.get("woche")]).toEqual(["1", "eigen", "2026-11-30"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a week no appointment of which matches the filters says so; one without filters keeps its quiet head", async () => {
    const none = await open(phone, "/app/grids/werkstatt/termine/view-calendar?variant=nomatch");
    try {
      await none.tab.getByText("Kein Termin dieser Woche passt zu den Filtern.").filter({ visible: true }).waitFor();
      await shoot(none.tab, "grids-v2-view-calendar-nomatch-light-390");
      expect(none.errors).toEqual([]);
    } finally {
      await none.context.close();
    }
    const plain = await open(phone, "/app/grids/werkstatt/termine/view-calendar?variant=empty");
    try {
      await plain.tab.getByText("Keine Termine in dieser Woche.").filter({ visible: true }).waitFor();
      expect(await plain.tab.locator(".k2-fbar").count()).toBe(0);
      expect(plain.errors).toEqual([]);
    } finally {
      await plain.context.close();
    }
  }, 60_000);

  test("the kinds a table cannot show are no links: tiles without a calendar", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles");
    try {
      const kinds = tab.getByRole("navigation", { name: "Art der Ansicht" });
      await kinds.waitFor({ state: "visible" });
      expect(await kinds.getByRole("link").allInnerTexts()).toEqual(["Tabelle", "Kacheln"]);
      expect(await kinds.locator("[aria-disabled]").innerText()).toBe("Kalender");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("“Weitere zeigen” waits while another filter is read, then goes on after its records; the counts are that read's", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles?variant=paged");
    try {
      const asked: { after?: { id: number } }[] = [];
      const held = Promise.withResolvers<void>();
      // other records than the first eight, of a table that has grown to 700 since the page was made
      const rows = PART_ROWS.map((row) => ({ ...row, id: Number(row.id) + 100 }));
      await tab.route("**/api/grids/bases/**", async (route) => {
        asked.push(route.request().postDataJSON());
        if (asked.length === 1) await held.promise;
        return route.fulfill({ json: { rows, total: 700, matching: 700, groups: [], titles: {}, people: {} } });
      });
      const cards = tab.locator("[data-k2-canvas] .gk-grid .gk-card");
      const more = tab.locator(".k2-pane a.k2-btn", { hasText: "Weitere zeigen" });
      expect(await more.getAttribute("href")).toContain("nach=");
      await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).click();
      // the tiles that show still belong to "Regal B": their cursor leads nowhere under the new filter
      await tab.locator(".k2-pane a.k2-btn[aria-disabled=true]", { hasText: "Weitere zeigen" }).waitFor();
      expect(await more.getAttribute("href")).toBeNull();
      await more.click({ force: true });
      held.resolve();
      await tab.waitForFunction(() => document.querySelector(".gk-grid .gk-card")?.getAttribute("href")?.endsWith("/101"));
      expect(asked).toHaveLength(1);
      expect(words(await tab.locator(".gw-count").first().textContent())).toBe("700");
      expect(await tab.locator(".k2-tabs-nav .k2-tab-count:visible").allInnerTexts()).toEqual(["700", "700"]);
      const page = tab.waitForResponse("**/api/grids/bases/**");
      await more.click();
      await page;
      expect(asked[1]!.after?.id).toBe(Number(rows.at(-1)!.id));
      expect(await cards.count()).toBe(8);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a refused move in the calendar puts the entry back where it was, with the rule's words", async () => {
    const asked: string[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/termine/view-calendar", (page) =>
      page.route("**/api/grids/bases/**/records/**", (route) => {
        asked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
        return route.fulfill({ status: 422, json: { message: "Termine liegen nicht am Wochenende", code: "RULE" } });
      }),
    );
    try {
      const entry = tab.locator('[data-calendar-entry="1"] .k2b-calendar-event').first();
      await entry.waitFor();
      const place = () =>
        entry.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return [element.closest<HTMLElement>("[data-calendar-body]")?.dataset.calendarBody, Math.round(box.top), Math.round(box.left)];
        });
      const before = await place();
      await entry.focus();
      await tab.keyboard.press("Alt+ArrowDown");
      await tab.getByText("Termine liegen nicht am Wochenende").first().waitFor();
      expect(asked).toEqual(["PATCH /api/grids/bases/werkstatt/tables/termine/records/1"]);
      await tab.waitForFunction(
        (body) =>
          document.querySelector('[data-calendar-entry="1"]')?.closest("[data-calendar-body]")?.getAttribute("data-calendar-body") === body,
        before[0],
      );
      expect(await place()).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("filters replace the current view entry and traversal restores the rows of each entry", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles");
    try {
      // the records API, as the base answers: the same parts for any query
      const answer = { rows: PART_ROWS, total: 642, matching: PART_ROWS.length, groups: [], titles: {}, people: {} };
      await tab.route("**/api/grids/bases/**", (route) => route.fulfill({ json: answer }));
      const search = () => new URLSearchParams(new URL(tab.url()).search);
      await tab.locator("[data-k2-canvas] .gk-grid .gk-card").first().waitFor();
      // the address that named only the view now holds its state
      expect([search().get("view"), search().get("stand"), search().get("lagerort")]).toEqual(["1", "eigen", "Regal B"]);
      // Enter this view from another selection, then change its filter without adding a third entry.
      const length = await tab.evaluate(() => {
        history.pushState({ selected: true }, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).click();
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("lagerort"));
      expect(await tab.evaluate(() => history.length)).toBe(length);
      expect(await tab.evaluate(() => history.state.selected)).toBe(true);
      expect([search().get("view"), search().get("stand")]).toEqual(["1", "eigen"]);
      await tab.goBack();
      await tab.waitForFunction(() => new URLSearchParams(location.search).get("lagerort") === "Regal B");
      await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).waitFor();
      await tab.goForward();
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("lagerort"));
      expect(search().get("view")).toBe("1");
      // "Zurücksetzen" returns to the view's own filter and keeps naming the view, so a reload opens the same view
      await tab.getByRole("button", { name: "Zurücksetzen" }).click();
      await tab.waitForFunction(() => new URLSearchParams(location.search).get("lagerort") === "Regal B");
      expect([search().get("view"), search().get("stand")]).toEqual(["1", "eigen"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a full-text search in the address filters nothing, as the view shows no search field", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles?variant=search");
    try {
      const asked: unknown[] = [];
      const answer = { rows: PART_ROWS, total: 642, matching: PART_ROWS.length, groups: [], titles: {}, people: {} };
      await tab.route("**/api/grids/bases/**", (route) => {
        asked.push(route.request().postDataJSON());
        return route.fulfill({ json: answer });
      });
      await tab.locator("[data-k2-canvas] .gk-grid .gk-card").first().waitFor();
      // the view's own filter, and no "Zurücksetzen": the address's `q` is no part of the state
      expect(await tab.getByText("Zurücksetzen").count()).toBe(0);
      const read = tab.waitForRequest("**/api/grids/bases/**");
      await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).click();
      await read;
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("lagerort"));
      expect(asked.length).toBe(1);
      expect(asked[0]).not.toHaveProperty("search");
      expect(new URLSearchParams(new URL(tab.url()).search).has("q")).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter whose records could not be read shows the failure and its retry, not the tiles of the filter before; a retry is one read", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles");
    try {
      let down = true;
      let asked = 0;
      // the base's answer to the retry waits until the test lets it go
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const answer = { rows: PART_ROWS.slice(0, 3), total: 642, matching: 642, groups: [], titles: {}, people: {} };
      await tab.route("**/api/grids/bases/**", async (route) => {
        asked += 1;
        if (down) return route.fulfill({ status: 500, json: { message: "down" } });
        await held;
        return route.fulfill({ json: answer });
      });
      const cards = tab.locator("[data-k2-canvas] .gk-grid .gk-card");
      await cards.first().waitFor();
      expect(words(await tab.locator(".gw-count").first().textContent())).toBe("8 von 642");
      // the last filter removed while the base cannot be read: the chip goes, and so do the 8 tiles of "Regal B"
      await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).click();
      const failed = tab.locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      expect(new URL(tab.url()).searchParams.get("lagerort")).toBe("Regal B");
      expect(words(await failed.innerText())).toContain("Die Datensätze ließen sich nicht laden");
      expect(await cards.count()).toBe(0);
      expect(await tab.locator(".gw-count").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Filter Lagerort entfernen" }).count()).toBe(0);
      // the order stays where it was
      expect(await tab.locator(".k2-pane .k2-filters .gw-tool").count()).toBe(1);
      // again, once the base answers: the records of the state that shows, with their count
      down = false;
      const before = asked;
      const retried = tab.waitForRequest("**/api/grids/bases/**");
      await failed.getByRole("button").click();
      await retried;
      // while it reads: placeholders in the failure's place, so there is no second retry to press, and one read runs
      await tab.locator('[data-k2-part="Loading"]').waitFor();
      expect(await failed.count()).toBe(0);
      expect(asked - before).toBe(1);
      release();
      await cards.first().waitFor();
      expect(new URL(tab.url()).searchParams.has("lagerort")).toBe(false);
      expect(await cards.count()).toBe(3);
      expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
      expect(asked - before).toBe(1);
      expect(await failed.count()).toBe(0);
      expect(words(await tab.locator(".gw-count").first().textContent())).toBe("642");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("tiles without a filter keep “+ Filter” in the head's row, with one line under the head", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/werkstatt/ersatzteile/view-tiles?variant=quiet");
    try {
      await tab.locator("[data-k2-canvas] .gk-grid .gk-card").first().waitFor();
      await shoot(tab, "grids-v2-view-tiles-quiet-light-1440");
      // nothing set: the quiet filters stand right above the tiles, not in the head
      expect(await tab.locator('.k2-pane > [data-slot="head"] .k2-fbar').count()).toBe(0);
      expect(await tab.locator(".k2-pane .k2-filters .k2-fbar").count()).toBe(1);
      expect(await tab.locator("[data-k2-canvas] .gk-grid .gk-card").count()).toBe(8);
      // no filter is set: no chip, no way back to the view, and the count is the whole table
      const status = tab.locator(".k2-pane .k2-filters").first();
      expect(await status.getByText("Lagerort").count()).toBe(0);
      expect(await tab.getByText("Zurücksetzen").count()).toBe(0);
      expect(await tab.locator(".gw-count").first().textContent()).toBe("642");
      await expectClean(tab);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
