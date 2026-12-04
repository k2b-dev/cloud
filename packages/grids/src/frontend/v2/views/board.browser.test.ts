import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../ui/test/browser";
import { boardEngine, changeElsewhere, serveBoard, WON_NEEDS_A_DAY } from "../_fixtures/board-engine";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide } from "../_harness/lane-b.browser-page";

// The board (slice 11, mockup `cloud/grids-v2-templates-board` v5, parts 3 and 4): a view of tiles grouped by a choice,
// read from a real engine in process as the server reads it, and every move a change of the record through the records
// API, where the table's rules and a newer revision refuse it.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each board
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const words = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
const column = (tab: Page, label: string) => tab.locator(`.gb-col[aria-label="${label}"]`);
const titles = async (tab: Page, label: string) => (await column(tab, label).locator(".gb-kt").allInnerTexts()).map((text) => words(text));
/** The words of a flex row, each part once: "In Arbeit 5". */
const parts = (element: Element) =>
  [...element.children]
    .map((child) => child.textContent?.trim() ?? "")
    .filter(Boolean)
    .join(" ");
const head = async (tab: Page, label: string) => words(await column(tab, label).locator(".gb-colh").evaluate(parts));

/** Drags a card by the pointer onto a column, over a few steps, as a person does; `during` runs while it hovers there. */
const drag = async (tab: Page, title: string, to: string, during?: () => Promise<void>) => {
  const card = tab.locator(".gb-card", { has: tab.getByRole("link", { name: title, exact: true }) });
  const from = await card.boundingBox();
  const target = await column(tab, to).boundingBox();
  if (!from || !target) throw new Error("no card or column");
  await tab.mouse.move(from.x + from.width / 2, from.y + 20);
  await tab.mouse.down();
  await tab.mouse.move(from.x + from.width / 2 + 10, from.y + 24, { steps: 3 });
  await tab.mouse.move(target.x + target.width / 2, target.y + 90, { steps: 8 });
  await during?.();
  await tab.mouse.up();
};

describe("a board of tiles", () => {
  for (const view of [wide, phone])
    test(`stands in columns of the choice, in the order of its options, with counts (${view.name})`, async () => {
      const engine = await boardEngine("aufgaben");
      const { context, tab, errors } = await open(view, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
        serveBoard(tab, engine, "aufgaben"),
      );
      try {
        await tab.locator(".gb-card").first().waitFor();
        expect(await tab.locator(".gb-col").evaluateAll((cols) => cols.map((col) => col.getAttribute("aria-label")))).toEqual([
          "Offen",
          "In Arbeit",
          "Prüfung",
          "Erledigt",
          "Blockiert",
        ]);
        expect(await head(tab, "In Arbeit")).toBe("In Arbeit 5");
        // the column's first cards in the view's order (Fällig ↑), the date, the project, the person or nobody
        expect((await titles(tab, "Prüfung")).slice(0, 3)).toEqual([
          "Impressum und Datenschutz übernehmen",
          "Ladezeit der Startseite unter 2 s",
          "Barrierefreiheit der Startseite prüfen",
        ]);
        const first = column(tab, "Offen").locator(".gb-card").first();
        expect(words(await first.locator(".gb-km").evaluate(parts))).toBe("12.12. Kundenportal AK");
        expect(await column(tab, "Offen").locator(".gb-card").nth(1).locator(".gb-nobody").getAttribute("aria-label")).toBe("Niemand");
        // 20 cards of a column at first, the others behind "N weitere"; an empty column stays, as a place to drop
        expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(20);
        expect(words(await column(tab, "Erledigt").locator(".gb-more").innerText())).toBe("4 weitere");
        expect(words(await column(tab, "Blockiert").locator(".gb-empty").innerText())).toBe("Kein Eintrag");
        // "+" in a column makes a record with that status
        expect(await column(tab, "Prüfung").getByRole("link", { name: "Neuer Eintrag in Prüfung" }).getAttribute("href")).toBe(
          "/app/grids/v2/projekte/aufgaben/neu?status=Pr%C3%BCfung",
        );
        if (view === wide) {
          expect(words(await tab.getByRole("button", { name: /Spalten: Status/ }).innerText())).toContain("Spalten: Status");
          // the columns are the board's grouping: the order stands alone, without a grouping menu of its own
          expect(await tab.getByRole("button", { name: /Nach |Keine Gruppen/ }).count()).toBe(0);
          // a card is 248 px wide, its title two lines high, so every card is as high as the others
          const sizes = await tab
            .locator(".gb-card")
            .evaluateAll((cards) => cards.slice(0, 6).map((card) => [card.clientWidth + 2, card.clientHeight + 2]));
          expect(new Set(sizes.map(([width]) => width))).toEqual(new Set([248]));
          expect(new Set(sizes.map(([, height]) => height)).size).toBe(1);
        } else {
          // the phone: the columns as chips with their counts, one column over the width
          expect(await tab.locator(".gb-strip [role=tab]").allInnerTexts()).toHaveLength(5);
          expect(await tab.locator(".gb-strip [aria-selected=true]").evaluate(parts)).toBe("Offen 12");
          expect(await column(tab, "Offen").evaluate((col) => col.clientWidth)).toBe(314);
        }
        await shoot(tab, `grids-v2-board-aufgaben-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test("a dragged card changes its record at the revision it was read with, and stands in its new column", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    // the revision the board reads, which the change is sent at
    const read = Number((await engine.get("aufgaben", 5))?.revision);
    const { context, tab, errors } = await open(wide, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", calls),
    );
    try {
      await tab.locator(".gb-card").first().waitFor();
      await drag(tab, "Navigation umbauen", "Prüfung", async () => {
        // lifted: its place pale, a gap where it would stand in the order of Fällig (09.12. after 08.12.)
        await column(tab, "Prüfung").locator(".gb-slot").waitFor();
        expect(await column(tab, "Prüfung").locator(":scope > .gb-slot + *").count()).toBe(0);
        expect(await tab.locator('body > .gb-card.gb-lift[aria-hidden="true"]').count()).toBe(1);
        // the lifted card is whole, nothing of the cards under it shows through
        expect(await tab.locator("body > .gb-card.gb-lift").evaluate((card) => getComputedStyle(card).opacity)).toBe("1");
        await shoot(tab, "grids-v2-board-aufgaben-drag-light-1440");
      });
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Prüfung"] .gb-colh em')?.textContent === "4");
      expect(calls).toEqual([
        { path: "/api/grids/v2/bases/projekte/tables/aufgaben/records/5", body: { revision: read, values: { status: "Prüfung" } } },
      ]);
      expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
      expect(await head(tab, "In Arbeit")).toBe("In Arbeit 4");
      expect((await engine.get("aufgaben", 5))?.status).toBe("Prüfung");
      // the drag's click opened nothing: the address is still the table's (the view writes its state there on load)
      expect(new URL(tab.url()).pathname).toBe("/app/grids/v2/projekte/aufgaben");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("the keys move a card: Space lifts it, an arrow chooses the next column, Enter puts it down; Enter alone opens it", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", calls),
    );
    try {
      const link = tab.getByRole("link", { name: "Ladezeit der Startseite unter 2 s", exact: true });
      await link.focus();
      expect(await link.getAttribute("aria-describedby")).toBe("gb-card-help");
      await tab.keyboard.press("Space");
      await tab.keyboard.press("ArrowRight");
      await tab.keyboard.press("Enter");
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-colh em')?.textContent === "25");
      expect(calls.map((call) => call.body)).toEqual([
        { revision: Number((await engine.get("aufgaben", 11))?.revision) - 1, values: { status: "Erledigt" } },
      ]);
      // a card past the cards a column shows waits among those it has not shown yet: only the count moved
      expect(await titles(tab, "Erledigt")).not.toContain("Ladezeit der Startseite unter 2 s");
      await tab.getByRole("link", { name: "Navigation umbauen", exact: true }).focus();
      await tab.keyboard.press("Enter");
      await tab.waitForURL("**/aufgaben/5");
      expect(calls).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a move a rule refuses springs back, stays marked and names the record and the rule, with the way to it", async () => {
    const engine = await boardEngine("deals");
    const { context, tab, errors } = await open(wide, "/app/grids/v2/vertrieb/deals/view-board", (tab) => serveBoard(tab, engine, "deals"));
    try {
      await tab.locator(".gb-card").first().waitFor();
      // the column's sum over all its records, its long name cut with its whole name as the hint, the board scrolls on
      expect(await head(tab, "Neu")).toBe("Neu 8 33.100 €");
      const long = column(tab, "Angebot verschickt, wartet auf Rückmeldung des Einkaufs").locator(".gb-cn");
      expect(await long.getAttribute("title")).toBe("Angebot verschickt, wartet auf Rückmeldung des Einkaufs");
      expect(await long.evaluate((name) => name.scrollWidth > name.clientWidth)).toBe(true);
      expect(await tab.locator(".gb-board").evaluate((board) => board.scrollWidth > board.clientWidth)).toBe(true);
      expect(await tab.locator(".gb-board").getAttribute("data-fade")).toBe("");
      const before = await head(tab, "Verhandlung");
      await drag(tab, "Umbau Filiale Süd", "Gewonnen");
      const toast = tab.getByText(`„Umbau Filiale Süd“ bleibt in Verhandlung: ${WON_NEEDS_A_DAY}`);
      await toast.waitFor();
      expect(await tab.getByRole("link", { name: "Öffnen" }).getAttribute("href")).toBe("/app/grids/v2/vertrieb/deals/5");
      expect(await titles(tab, "Verhandlung")).toContain("Umbau Filiale Süd");
      expect(await head(tab, "Verhandlung")).toBe(before);
      expect(await column(tab, "Verhandlung").locator(".gb-card.gb-pick .gb-kt").innerText()).toBe("Umbau Filiale Süd");
      expect((await engine.get("deals", 5))?.phase).toBe("Verhandlung");
      await shoot(tab, "grids-v2-board-deals-refused-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a record someone else changed meanwhile is not overwritten: the board says so and reads again", async () => {
    const engine = await boardEngine("aufgaben");
    const { context, tab, errors } = await open(wide, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", [], () =>
        changeElsewhere(engine, "aufgaben", 5, { status: "Erledigt", titel: "Navigation neu gebaut" }),
      ),
    );
    try {
      await tab.locator(".gb-card").first().waitFor();
      await drag(tab, "Navigation umbauen", "Prüfung");
      await tab.getByText("„Navigation umbauen“ hat inzwischen jemand anderes geändert, das Board zeigt den neuen Stand.").waitFor();
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="In Arbeit"] .gb-colh em')?.textContent === "4");
      expect(await head(tab, "Prüfung")).toBe("Prüfung 3");
      expect(await head(tab, "Erledigt")).toBe("Erledigt 25");
      expect((await engine.get("aufgaben", 5))?.status).toBe("Erledigt");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("“N weitere” reads the next cards of its column only, after the last it shows", async () => {
    const engine = await boardEngine("aufgaben");
    let reads: { perGroup?: number; after?: { group?: unknown } }[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/v2/projekte/aufgaben/view-board", async (tab) => {
      reads = (await serveBoard(tab, engine, "aufgaben")).reads;
    });
    try {
      await column(tab, "Erledigt").locator(".gb-more").click();
      await tab.waitForFunction(() => document.querySelectorAll('.gb-col[aria-label="Erledigt"] .gb-card').length === 24);
      expect(reads.map((read) => [read.perGroup, read.after?.group])).toEqual([[20, "Erledigt"]]);
      expect(await column(tab, "Erledigt").locator(".gb-more").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("on the phone the card's menu changes the status, as on a wide screen its right-click", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(phone, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", calls),
    );
    try {
      // a chip leads to its column
      await tab.locator(".gb-strip [role=tab]", { hasText: "In Arbeit" }).click();
      await tab.waitForFunction(() => document.querySelector(".gb-strip [aria-selected=true]")?.textContent?.includes("In Arbeit"));
      // the column comes to rest at the board's gutter, as the snap puts it
      await tab.waitForFunction(() => {
        const board = document.querySelector(".gb-board")?.getBoundingClientRect();
        const column = document.querySelector('.gb-col[aria-label="In Arbeit"]')?.getBoundingClientRect();
        return board && column && Math.abs(column.left - board.left - 16) < 1;
      });
      const link = tab.getByRole("link", { name: "Navigation umbauen", exact: true });
      await link.focus();
      await tab.keyboard.press("Shift+F10");
      await tab.getByRole("menuitemradio", { name: /Prüfung/ }).waitFor();
      expect(words(await tab.getByRole("menu").innerText())).toContain("Status ändern");
      await shoot(tab, "grids-v2-board-aufgaben-menu-light-390");
      await tab.getByRole("menuitemradio", { name: /Prüfung/ }).click();
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Prüfung"] .gb-colh em')?.textContent === "4");
      expect(calls.map((call) => call.body)).toEqual([
        { revision: Number((await engine.get("aufgaben", 5))?.revision) - 1, values: { status: "Prüfung" } },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("“Keine Spalten” shows the tiles as a grid again, and the address keeps it", async () => {
    const engine = await boardEngine("aufgaben");
    const { context, tab, errors } = await open(wide, "/app/grids/v2/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben"),
    );
    try {
      await tab.getByRole("button", { name: /Spalten: Status/ }).click();
      await tab.getByRole("menuitemradio", { name: "Keine Spalten" }).click();
      await tab.locator(".gk-grid .gk-card").first().waitFor();
      expect(await tab.locator(".gb-board").count()).toBe(0);
      expect(new URL(tab.url()).searchParams.has("group")).toBe(false);
      await tab.goBack();
      await tab.locator(".gb-board").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});
