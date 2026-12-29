import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page, WebSocketRoute } from "playwright";
import { browserName, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import type { PageQuery } from "../../../engine/page";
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

/** The live client's socket, from the base's side: it answers the page's subscription and sends a change of a record. */
const liveSocket = () => {
  const ready = Promise.withResolvers<void>();
  let socket: WebSocketRoute | undefined;
  let id = "";
  let cursor = 1;
  return {
    ready: ready.promise,
    install: (tab: Page) =>
      tab.routeWebSocket("**/api/grids/live", (route) => {
        socket = route;
        route.onMessage((raw) => {
          const message = JSON.parse(String(raw));
          if (message.t !== "sub") return;
          id = message.id;
          route.send(JSON.stringify({ t: "ready", id, cursor: String(cursor) }));
          ready.resolve();
        });
      }),
    record: (table: string, record: number) =>
      socket?.send(
        JSON.stringify({ t: "event", id, cursor: String(++cursor), data: { type: "record.saved", table, record, revision: 1 } }),
      ),
  };
};

/** Holds one kind of read until the test lets it go: the first that `which` picks; `asked` once the page sent it. */
const holdOne = (which: (query: PageQuery) => boolean) => {
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let held = false;
  return {
    asked: asked.promise,
    release: () => release.resolve(),
    hold: (query: PageQuery) => {
      if (held || !which(query)) return undefined;
      held = true;
      asked.resolve();
      return release.promise;
    },
  };
};
/** Holds every read that `which` picks, each until the test lets it go: `next()` waits for the next one and is its release. */
const holdEach = (which: (query: PageQuery) => boolean) => {
  const waiting: (() => void)[] = [];
  let arrived = () => {};
  return {
    hold: (query: PageQuery) =>
      which(query)
        ? new Promise<void>((resolve) => {
            waiting.push(resolve);
            arrived();
          })
        : undefined,
    next: async () => {
      while (!waiting.length) await new Promise<void>((resolve) => (arrived = resolve));
      return waiting.shift()!;
    },
  };
};
/** The board's first page (a read of the whole board), and a column's next cards ("N weitere"). */
const firstPage = (query: PageQuery) => query.after === undefined && query.inGroup === undefined;
const nextCards = (query: PageQuery) => query.after !== undefined && query.limit === 20;
const shape = (reads: PageQuery[]) => reads.map((read) => [read.perGroup, read.limit, read.after === undefined]);
/** Waits in the test until the page sent `count` reads (they are counted where the test answers them). */
const sent = async (tab: Page, reads: unknown[], count: number) => {
  for (let waited = 0; reads.length < count && waited < 5000; waited += 50) await tab.waitForTimeout(50);
  expect(reads.length).toBeGreaterThanOrEqual(count);
};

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
      const { context, tab, errors } = await open(view, "/app/grids/projekte/aufgaben/view-board", (tab) =>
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
          "/app/grids/projekte/aufgaben/neu?status=Pr%C3%BCfung",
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

  // the option's own colour (the field's `colors`, light) in the column's head, the phone's strip and the card's menu;
  // an option without one is grey: open plain, in work blue, in review amber, done emerald, blocked red
  const DOTS = {
    Offen: "rgb(107, 110, 119)",
    "In Arbeit": "rgb(37, 99, 235)",
    Prüfung: "rgb(180, 83, 9)",
    Erledigt: "rgb(4, 120, 87)",
    Blockiert: "rgb(220, 38, 38)",
  };

  test("each column's dot is its option's own colour, in the head, the phone's strip and the card's menu", async () => {
    const engine = await boardEngine("aufgaben");
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await open(view, "/app/grids/projekte/aufgaben/view-board", (tab) =>
        serveBoard(tab, engine, "aufgaben"),
      );
      try {
        await tab.locator(".gb-card").first().waitFor();
        await settled(tab);
        const heads = await tab
          .locator(".gb-col")
          .evaluateAll((all) =>
            all.map((col) => [col.getAttribute("aria-label"), getComputedStyle(col.querySelector(".gb-colh .gb-dot")!).backgroundColor]),
          );
        expect(Object.fromEntries(heads)).toEqual(DOTS);
        if (view === phone) {
          const strip = await tab
            .locator(".gb-strip [role=tab]")
            .evaluateAll((all) =>
              all.map((chip) => [chip.getAttribute("title"), getComputedStyle(chip.querySelector(".gb-dot")!).backgroundColor]),
            );
          expect(Object.fromEntries(strip)).toEqual(DOTS);
        } else {
          const link = tab.getByRole("link", { name: "Navigation umbauen", exact: true });
          if (browserName === "webkit") await link.click({ button: "right" });
          else {
            await link.focus();
            await tab.keyboard.press("Shift+F10");
          }
          await tab.getByRole("menuitemradio", { name: /Prüfung/ }).waitFor();
          await settled(tab);
          const items = await tab
            .getByRole("menuitemradio")
            .evaluateAll((all) =>
              all.map((item) => [
                item.querySelector(".k2-mi-label, [data-part=label]")?.textContent?.trim() ?? item.textContent?.replace(/\d+/g, "").trim(),
                item.querySelector(".k2-mi-dot") ? getComputedStyle(item.querySelector(".k2-mi-dot")!).backgroundColor : null,
              ]),
            );
          expect(Object.fromEntries(items)).toEqual(DOTS);
          await tab.keyboard.press("Escape");
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a dragged card changes its record at the revision it was read with, and stands in its new column", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    // the revision the board reads, which the change is sent at
    const read = Number((await engine.get("aufgaben", 5))?.revision);
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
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
        { path: "/api/grids/bases/projekte/tables/aufgaben/records/5", body: { revision: read, values: { status: "Prüfung" } } },
      ]);
      expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
      expect(await head(tab, "In Arbeit")).toBe("In Arbeit 4");
      expect((await engine.get("aufgaben", 5))?.status).toBe("Prüfung");
      // the drag's click opened nothing: the address is still the table's (the view writes its state there on load)
      expect(new URL(tab.url()).pathname).toBe("/app/grids/projekte/aufgaben");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a card moves once at a time: while its change runs it waits busy where it went, and neither lifts nor opens its menu", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", calls, async () => {
        asked.resolve();
        await answer.promise;
      }),
    );
    try {
      await tab.locator(".gb-card").first().waitFor();
      await drag(tab, "Navigation umbauen", "Prüfung");
      await asked.promise;
      const card = tab.locator(".gb-card", { has: tab.getByRole("link", { name: "Navigation umbauen", exact: true }) });
      expect(await card.getAttribute("aria-busy")).toBe("true");
      await settled(tab);
      expect(await card.evaluate((element) => getComputedStyle(element).cursor)).toBe("progress");
      expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
      // a second drag lifts nothing, the keys lift nothing, and its menu stays shut
      await settled(tab);
      await drag(tab, "Navigation umbauen", "Erledigt", async () => {
        expect(await tab.locator("body > .gb-card.gb-lift").count()).toBe(0);
      });
      const link = card.getByRole("link");
      expect(await link.getAttribute("aria-describedby")).toBeNull();
      await link.focus();
      await tab.keyboard.press("Space");
      await tab.keyboard.press("ArrowRight");
      await tab.keyboard.press("Escape");
      await card.click({ button: "right" });
      expect(await tab.getByRole("menu").count()).toBe(0);
      await settled(tab);
      expect(calls).toHaveLength(1);
      answer.resolve();
      await tab.waitForFunction(() => !document.querySelector(".gb-card[aria-busy]"));
      expect(calls).toHaveLength(1);
      expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
      expect(await titles(tab, "Erledigt")).not.toContain("Navigation umbauen");
      expect((await engine.get("aufgaben", 5))?.status).toBe("Prüfung");
      // answered, it moves again
      expect(await card.getAttribute("data-movable")).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("the keys move a card: Space lifts it, an arrow chooses the next column, Enter puts it down; Enter alone opens it", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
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
    const { context, tab, errors } = await open(wide, "/app/grids/vertrieb/deals/view-board", (tab) => serveBoard(tab, engine, "deals"));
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
      const toast = tab.locator('[data-k2-part="Toast"]').getByText(`„Umbau Filiale Süd“ bleibt in Verhandlung: ${WON_NEEDS_A_DAY}`);
      await toast.waitFor();
      expect(await tab.getByRole("link", { name: "Öffnen" }).getAttribute("href")).toBe("/app/grids/vertrieb/deals/5");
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

  describe("refused moves that overlap, with no read again to settle them", () => {
    // a rule refuses a won deal without a closing day and the board is not read again: what shows is the undo alone
    const overlapping = async () => {
      const engine = await boardEngine("deals");
      const calls: { path: string; body: unknown }[] = [];
      const gates = new Map<string, { asked: PromiseWithResolvers<void>; answer: PromiseWithResolvers<void> }>();
      const gate = (title: string) => {
        const entry = { asked: Promise.withResolvers<void>(), answer: Promise.withResolvers<void>() };
        gates.set(title, entry);
        return entry;
      };
      const ids = new Map<string, string>();
      const page = await open(wide, "/app/grids/vertrieb/deals/view-board", (tab) =>
        serveBoard(tab, engine, "deals", calls, async () => {
          const id = calls.at(-1)?.path.split("/").at(-1) ?? "";
          const held = [...ids].find(([, record]) => record === id);
          const entry = held && gates.get(held[0]);
          if (!entry) return;
          entry.asked.resolve();
          await entry.answer.promise;
        }),
      );
      await page.tab.locator(".gb-card").first().waitFor();
      const shown = await titles(page.tab, "Verhandlung");
      for (const title of shown) {
        const href = await column(page.tab, "Verhandlung").getByRole("link", { name: title, exact: true }).getAttribute("href");
        ids.set(title, href?.split("/").at(-1) ?? "");
      }
      return { ...page, shown, gate, calls };
    };
    const idle = (tab: Page) => tab.waitForFunction(() => document.querySelector(".gb-card[aria-busy]") === null);

    test("one refused while the card above it moved away for good: it stands where the order puts it now", async () => {
      const { context, tab, errors, shown, gate } = await overlapping();
      try {
        expect(shown).toHaveLength(3);
        const [a, b, c] = shown as [string, string, string];
        const held = gate(b);
        await drag(tab, b, "Gewonnen");
        await held.asked.promise;
        await settled(tab);
        await drag(tab, a, "Neu");
        // its own change answered: it stands in Neu and is no longer busy
        await tab.waitForFunction((a) => {
          const title = [...document.querySelectorAll('.gb-col[aria-label="Neu"] .gb-kt')].find((each) => each.textContent?.trim() === a);
          return title?.closest(".gb-card")?.getAttribute("aria-busy") === null;
        }, a);
        held.answer.resolve();
        await tab.locator('[data-k2-part="Toast"]').getByText(`„${b}“ bleibt in Verhandlung: ${WON_NEEDS_A_DAY}`).waitFor();
        await idle(tab);
        await settled(tab);
        expect(await titles(tab, "Verhandlung")).toEqual([b, c]);
        expect(await head(tab, "Verhandlung")).toMatch(/^Verhandlung 2\b/);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

    for (const order of ["the order they moved in", "the other order"])
      test(`two refused at once, answered in ${order}: the column is as it was`, async () => {
        const { context, tab, errors, shown, gate } = await overlapping();
        try {
          const [a, b] = shown as [string, string, string];
          const before = await head(tab, "Verhandlung");
          const first = gate(a);
          const second = gate(b);
          await drag(tab, a, "Gewonnen");
          await first.asked.promise;
          await settled(tab);
          await drag(tab, b, "Gewonnen");
          await second.asked.promise;
          const answers =
            order === "the other order"
              ? ([
                  [second, b],
                  [first, a],
                ] as const)
              : ([
                  [first, a],
                  [second, b],
                ] as const);
          for (const [held, title] of answers) {
            held.answer.resolve();
            await tab.locator('[data-k2-part="Toast"]').getByText(`„${title}“ bleibt in Verhandlung: ${WON_NEEDS_A_DAY}`).waitFor();
          }
          await idle(tab);
          await settled(tab);
          expect(await titles(tab, "Verhandlung")).toEqual(shown);
          expect(await head(tab, "Verhandlung")).toBe(before);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 90_000);
  });

  test("a record someone else changed meanwhile is not overwritten: the board says so and reads again", async () => {
    const engine = await boardEngine("aufgaben");
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", [], () =>
        changeElsewhere(engine, "aufgaben", 5, { status: "Erledigt", titel: "Navigation neu gebaut" }),
      ),
    );
    try {
      await tab.locator(".gb-card").first().waitFor();
      await drag(tab, "Navigation umbauen", "Prüfung");
      await tab
        .locator('[data-k2-part="Toast"]')
        .getByText("„Navigation umbauen“ hat inzwischen jemand anderes geändert, das Board zeigt den neuen Stand.")
        .waitFor();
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
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", async (tab) => {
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

  test("a live change reads the board again and keeps the cards “N weitere” loaded", async () => {
    const engine = await boardEngine("aufgaben");
    const live = liveSocket();
    let reads: { perGroup?: number; limit?: number; after?: unknown }[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board?live=1", async (tab) => {
      await live.install(tab);
      reads = (await serveBoard(tab, engine, "aufgaben")).reads;
    });
    try {
      await live.ready;
      await column(tab, "Erledigt").locator(".gb-more").click();
      await tab.waitForFunction(() => document.querySelectorAll('.gb-col[aria-label="Erledigt"] .gb-card').length === 24);
      await changeElsewhere(engine, "aufgaben", 1, { titel: "Lastenheft abgestimmt" });
      live.record("aufgaben", 1);
      await tab.getByRole("link", { name: "Lastenheft abgestimmt", exact: true }).waitFor();
      // the board's first page again, then the column goes on after its 20th card for the 4 it showed beyond them
      expect(reads.map((read) => [read.perGroup, read.limit, read.after === undefined])).toEqual([
        [20, 20, false],
        [20, 1000, true],
        [4, 4, false],
      ]);
      expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(24);
      expect(await column(tab, "Offen").locator(".gb-card").count()).toBe(12);
      expect(await column(tab, "Erledigt").locator(".gb-more").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  describe("a change of the board while a live change reads it again", () => {
    // the read again is older than the change: it waits for what runs, reads once more from the board as it is then, and
    // the change stays; both orders, for next cards and for a move
    const opened = async (hold: (query: PageQuery) => Promise<void> | undefined, before?: () => Promise<void>) => {
      const engine = await boardEngine("aufgaben");
      const live = liveSocket();
      const calls: { path: string; body: unknown }[] = [];
      let reads: PageQuery[] = [];
      const page = await open(wide, "/app/grids/projekte/aufgaben/view-board?live=1", async (tab) => {
        await live.install(tab);
        reads = (await serveBoard(tab, engine, "aufgaben", calls, before, hold)).reads;
      });
      await live.ready;
      const elsewhere = async () => {
        await changeElsewhere(engine, "aufgaben", 1, { titel: "Lastenheft abgestimmt" });
        live.record("aufgaben", 1);
      };
      return { ...page, engine, calls, reads: () => reads, elsewhere };
    };
    const erledigt = (tab: Page, count: number) =>
      tab.waitForFunction((count) => document.querySelectorAll('.gb-col[aria-label="Erledigt"] .gb-card').length === count, count);
    const seen = (tab: Page) => tab.getByRole("link", { name: "Lastenheft abgestimmt", exact: true }).waitFor();

    test("next cards that came while it read stay", async () => {
      const refresh = holdOne(firstPage);
      const { context, tab, errors, reads, elsewhere } = await opened(refresh.hold);
      try {
        await elsewhere();
        await refresh.asked;
        await column(tab, "Erledigt").locator(".gb-more").click();
        await erledigt(tab, 24);
        refresh.release();
        await seen(tab);
        await settled(tab);
        expect(shape(reads())).toEqual([
          [20, 1000, true],
          [20, 20, false],
          [20, 1000, true],
          [4, 4, false],
        ]);
        expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(24);
        expect(await column(tab, "Erledigt").locator(".gb-more").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

    test("next cards that still come when it answers stay", async () => {
      const more = holdOne(nextCards);
      const { context, tab, errors, reads, elsewhere } = await opened(more.hold);
      try {
        await column(tab, "Erledigt").locator(".gb-more").click();
        await more.asked;
        await elsewhere();
        await sent(tab, reads(), 2);
        await settled(tab);
        // its answer waits: the 20 cards and the running "N weitere" still show
        expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(20);
        more.release();
        await seen(tab);
        await settled(tab);
        expect(shape(reads())).toEqual([
          [20, 20, false],
          [20, 1000, true],
          [20, 1000, true],
          [4, 4, false],
        ]);
        expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(24);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

    test("a move answered while it read stays where it went, at its new revision", async () => {
      const refresh = holdOne(firstPage);
      const { context, tab, errors, reads, elsewhere, engine, calls } = await opened(refresh.hold);
      try {
        await elsewhere();
        await refresh.asked;
        await drag(tab, "Navigation umbauen", "Prüfung");
        await tab.waitForFunction(() => document.querySelector(".gb-card[aria-busy]") === null && document.querySelector(".gb-col"));
        await sent(tab, calls, 1);
        const revision = Number((await engine.get("aufgaben", 5))?.revision);
        refresh.release();
        await seen(tab);
        await settled(tab);
        expect(shape(reads())).toEqual([
          [20, 1000, true],
          [20, 1000, true],
        ]);
        expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
        expect(await head(tab, "In Arbeit")).toBe("In Arbeit 4");
        // the card the board shows has the move's revision: the next move is no change by someone else
        await drag(tab, "Navigation umbauen", "Erledigt");
        await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-colh em')?.textContent === "25");
        await sent(tab, calls, 2);
        expect((calls[1]?.body as { revision: number }).revision).toBe(revision);
        await tab.waitForFunction(() => document.querySelector(".gb-card[aria-busy]") === null);
        expect((await engine.get("aufgaben", 5))?.status).toBe("Erledigt");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

    test("a move still running when it answers stays where it went", async () => {
      const asked = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      const { context, tab, errors, reads, elsewhere, engine } = await opened(
        () => undefined,
        async () => {
          asked.resolve();
          await answer.promise;
        },
      );
      try {
        await drag(tab, "Navigation umbauen", "Prüfung");
        await asked.promise;
        await elsewhere();
        await sent(tab, reads(), 1);
        await settled(tab);
        // its answer waits for the move: the card stays where it went, and the change elsewhere does not show yet
        expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
        expect(await tab.getByRole("link", { name: "Lastenheft abgestimmt", exact: true }).count()).toBe(0);
        answer.resolve();
        await seen(tab);
        await settled(tab);
        expect(shape(reads())).toEqual([
          [20, 1000, true],
          [20, 1000, true],
        ]);
        expect((await titles(tab, "Prüfung")).at(-1)).toBe("Navigation umbauen");
        expect(await head(tab, "In Arbeit")).toBe("In Arbeit 4");
        expect((await engine.get("aufgaben", 5))?.status).toBe("Prüfung");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);
  });

  test("a move someone else changed meanwhile goes back at once, also when the board read again gives up", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const refresh = holdEach(firstPage);
    let reads: PageQuery[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", async (tab) => {
      reads = (
        await serveBoard(
          tab,
          engine,
          "aufgaben",
          calls,
          async () => {
            if (calls.at(-1)?.path.endsWith("/records/5")) await changeElsewhere(engine, "aufgaben", 5, { projekt: "Kundenportal" });
          },
          refresh.hold,
        )
      ).reads;
    });
    const idle = () => tab.waitForFunction(() => document.querySelector(".gb-card[aria-busy]") === null);
    try {
      await tab.locator(".gb-card").first().waitFor();
      await drag(tab, "Navigation umbauen", "Prüfung");
      await tab
        .locator('[data-k2-part="Toast"]')
        .getByText("„Navigation umbauen“ hat inzwischen jemand anderes geändert, das Board zeigt den neuen Stand.")
        .waitFor();
      // back at once, before the board read again answers
      const first = await refresh.next();
      await settled(tab);
      expect(await titles(tab, "In Arbeit")).toContain("Navigation umbauen");
      expect(await titles(tab, "Prüfung")).not.toContain("Navigation umbauen");
      // a move during each read again makes both older than the board: the second leaves the board as it is
      await drag(tab, "Hosting-Angebote vergleichen", "In Arbeit");
      await sent(tab, calls, 2);
      await idle();
      first();
      const second = await refresh.next();
      await settled(tab);
      await drag(tab, "Hosting-Angebote vergleichen", "Offen");
      await sent(tab, calls, 3);
      await idle();
      second();
      await settled(tab);
      expect(reads.filter(firstPage)).toHaveLength(2);
      expect(await titles(tab, "In Arbeit")).toContain("Navigation umbauen");
      expect([await head(tab, "Offen"), await head(tab, "In Arbeit"), await head(tab, "Prüfung")]).toEqual([
        "Offen 12",
        "In Arbeit 5",
        "Prüfung 3",
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a read again that waits for a move ends with the state it read: the live changes after it go on", async () => {
    const engine = await boardEngine("aufgaben");
    const live = liveSocket();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const calls: { path: string; body: unknown }[] = [];
    let reads: PageQuery[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board?live=1", async (tab) => {
      await live.install(tab);
      reads = (
        await serveBoard(tab, engine, "aufgaben", calls, async () => {
          asked.resolve();
          await answer.promise;
        })
      ).reads;
    });
    try {
      await live.ready;
      await drag(tab, "Navigation umbauen", "Prüfung");
      await asked.promise;
      // a live change while the move runs: its read again answers and waits for the move
      await changeElsewhere(engine, "aufgaben", 1, { titel: "Lastenheft abgestimmt" });
      live.record("aufgaben", 1);
      await sent(tab, reads, 1);
      await settled(tab);
      // another order is another state: its read stops the one that waits
      await tab.evaluate(() => {
        history.pushState(null, "", `${location.pathname}?group=status&sort=titel.asc`);
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await sent(tab, reads, 2);
      await settled(tab);
      const read = reads.length;
      // the live client goes on with the next change while the move still runs
      await changeElsewhere(engine, "aufgaben", 2, { titel: "Hosting gewählt" });
      live.record("aufgaben", 2);
      await sent(tab, reads, read + 1);
      expect(calls).toHaveLength(1);
      answer.resolve();
      await tab.getByRole("link", { name: "Hosting gewählt", exact: true }).waitFor();
      await settled(tab);
      expect((await titles(tab, "Prüfung")).filter((title) => title === "Navigation umbauen")).toHaveLength(1);
      expect((await engine.get("aufgaben", 5))?.status).toBe("Prüfung");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("next cards that come back after the order changed add nothing to the new board", async () => {
    const engine = await boardEngine("aufgaben");
    const late = Promise.withResolvers<void>();
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben", [], undefined, (query) => (query.after ? late.promise : undefined)),
    );
    try {
      await column(tab, "Erledigt").locator(".gb-more").click();
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-more')?.hasAttribute("disabled"));
      // Back to an address in another order: the board reads its new state, the next cards of the old one still run
      await tab.evaluate(() => {
        history.pushState(null, "", `${location.pathname}?group=status&sort=titel.asc&stand=eigen`);
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await tab.waitForFunction(
        () => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-kt')?.textContent?.trim() === "Altes Formular 1 entfernen",
      );
      late.resolve();
      await settled(tab);
      expect(await column(tab, "Erledigt").locator(".gb-card").count()).toBe(20);
      expect(words(await column(tab, "Erledigt").locator(".gb-more").innerText())).toBe("4 weitere");
      expect(await column(tab, "Erledigt").locator(".gb-more").isEnabled()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("“N weitere” waits while the board is read in another order: its place belongs to the order before", async () => {
    const engine = await boardEngine("aufgaben");
    const late = Promise.withResolvers<void>();
    let reads: PageQuery[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", async (tab) => {
      reads = (await serveBoard(tab, engine, "aufgaben", [], undefined, (query) => (firstPage(query) ? late.promise : undefined))).reads;
    });
    try {
      const more = column(tab, "Erledigt").locator(".gb-more");
      await more.waitFor();
      await tab.evaluate(() => {
        history.pushState(null, "", `${location.pathname}?group=status&sort=titel.asc&stand=eigen`);
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await tab.waitForFunction(() => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-more')?.hasAttribute("disabled"));
      await more.click({ force: true });
      late.resolve();
      await tab.waitForFunction(
        () => document.querySelector('.gb-col[aria-label="Erledigt"] .gb-kt')?.textContent?.trim() === "Altes Formular 1 entfernen",
      );
      expect(reads).toHaveLength(1);
      expect(await more.isEnabled()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("a live change while a move runs waits for its answer: the refused card is back once, in its column", async () => {
    const engine = await boardEngine("deals");
    const live = liveSocket();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    let reads: unknown[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/vertrieb/deals/view-board?live=1", async (tab) => {
      await live.install(tab);
      reads = (
        await serveBoard(tab, engine, "deals", [], async () => {
          asked.resolve();
          await answer.promise;
        })
      ).reads;
    });
    try {
      await live.ready;
      const verhandlung = await head(tab, "Verhandlung");
      const gewonnen = await head(tab, "Gewonnen");
      await drag(tab, "Umbau Filiale Süd", "Gewonnen");
      await asked.promise;
      // while the change runs, a change elsewhere reads the board again; that read is older than the move's answer and
      // waits for it: the card stays where it went
      live.record("deals", 2);
      for (let waited = 0; reads.length < 1 && waited < 5000; waited += 50) await tab.waitForTimeout(50);
      await settled(tab);
      expect(reads).toHaveLength(1);
      expect(await titles(tab, "Gewonnen")).toContain("Umbau Filiale Süd");
      answer.resolve();
      await tab.locator('[data-k2-part="Toast"]').getByText(`„Umbau Filiale Süd“ bleibt in Verhandlung: ${WON_NEEDS_A_DAY}`).waitFor();
      // the undo stands, marked; then the board is read once more from it
      await tab.waitForFunction(() => document.querySelector(".gb-card.gb-pick") !== null);
      for (let waited = 0; reads.length < 2 && waited < 5000; waited += 50) await tab.waitForTimeout(50);
      expect(reads).toHaveLength(2);
      await settled(tab);
      expect((await titles(tab, "Verhandlung")).filter((title) => title === "Umbau Filiale Süd")).toHaveLength(1);
      expect(await titles(tab, "Gewonnen")).not.toContain("Umbau Filiale Süd");
      expect([await head(tab, "Verhandlung"), await head(tab, "Gewonnen")]).toEqual([verhandlung, gewonnen]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("who may only read sees the board, opens its cards, and moves nothing", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board?readonly=1", (tab) =>
      serveBoard(tab, engine, "aufgaben", calls),
    );
    try {
      await tab.locator(".gb-card").first().waitFor();
      expect(await tab.locator(".gb-add").count()).toBe(0);
      // no card offers itself to be lifted: no hand, no way of the keys
      expect(await tab.locator(".gb-card[data-movable]").count()).toBe(0);
      await settled(tab);
      const hand = await tab
        .locator(".gb-card")
        .first()
        .evaluate((card) => getComputedStyle(card).cursor);
      expect(hand).not.toBe("grab");
      expect(await tab.locator("[aria-describedby='gb-card-help']").count()).toBe(0);
      const link = tab.getByRole("link", { name: "Navigation umbauen", exact: true });
      await link.focus();
      await tab.keyboard.press("Shift+F10");
      await tab.keyboard.press("Space");
      await settled(tab);
      expect(await tab.getByRole("menu").count()).toBe(0);
      expect(await tab.locator("body > .gb-card.gb-lift").count()).toBe(0);
      await drag(tab, "Navigation umbauen", "Prüfung");
      await settled(tab);
      expect(await titles(tab, "Prüfung")).not.toContain("Navigation umbauen");
      expect(calls).toEqual([]);
      expect(await link.getAttribute("href")).toBe("/app/grids/projekte/aufgaben/5");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);

  test("on the phone the card's menu changes the status, as on a wide screen its right-click", async () => {
    const engine = await boardEngine("aufgaben");
    const calls: { path: string; body: unknown }[] = [];
    const { context, tab, errors } = await open(phone, "/app/grids/projekte/aufgaben/view-board", (tab) =>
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
      // a finger held on the card, as core's long press reads it (Playwright drives touch in WebKit only as a tap)
      const card = tab.locator(".gb-card", { has: tab.getByRole("link", { name: "Navigation umbauen", exact: true }) });
      const at = await card.boundingBox();
      if (!at) throw new Error("no card");
      const finger = (type: string) =>
        card.evaluate(
          (element, { type, x, y }) =>
            element.dispatchEvent(
              new PointerEvent(type, {
                pointerId: 7,
                pointerType: "touch",
                isPrimary: true,
                button: 0,
                bubbles: true,
                cancelable: true,
                clientX: x,
                clientY: y,
              }),
            ),
          { type, x: at.x + at.width / 2, y: at.y + 20 },
        );
      await finger("pointerdown");
      await tab.getByRole("menuitemradio", { name: /Prüfung/ }).waitFor();
      await finger("pointerup");
      await settled(tab);
      // a sheet from the bottom, headed by what it does and the card, as the mockup's long press shows it
      const sheet = tab.getByRole("menu");
      expect(await sheet.getAttribute("data-presentation")).toBe("sheet");
      expect(await sheet.getAttribute("aria-label")).toBe("Status ändern: Navigation umbauen");
      expect(await sheet.locator(".k2-mhead > *").allInnerTexts()).toEqual(["Status ändern", "Navigation umbauen"]);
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
    const { context, tab, errors } = await open(wide, "/app/grids/projekte/aufgaben/view-board", (tab) =>
      serveBoard(tab, engine, "aufgaben"),
    );
    try {
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: /Spalten: Status/ }).click();
      await tab.getByRole("menuitemradio", { name: "Keine Spalten" }).click();
      await tab.locator(".gk-grid .gk-card").first().waitFor();
      expect(await tab.locator(".gb-board").count()).toBe(0);
      expect(new URL(tab.url()).searchParams.has("group")).toBe(false);
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.locator(".gb-board").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});
