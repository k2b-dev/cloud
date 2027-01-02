import { describe, expect, test } from "bun:test";
import { codeRunsFixture, codeRunsPage, RUNS_NOW } from "@k2b/cloud/ssr/code-page/v2/runs.fixture";
import type { Locator, Page } from "playwright";
import { hoverInPlace, settled } from "../../../../../../../packages/ui/test/browser";
import { FIXTURE_NOW as APPS_NOW } from "../code-overview.fixture";
import {
  codeFonts,
  expectGustavButton,
  large,
  layoutProblems,
  narrow,
  ORIGIN,
  open,
  phone,
  scrollListToEnd,
  shoot,
  until,
  visibleSearchControls,
  wide,
} from "./AssistantV2.browser.test-fixture";

describe("Assistant on v2", () => {
  // Automationen als Code v5, a-apps: a Code that writes to its own chat names it in its row, inside the row at every
  // width; a missing chat says it needs the person. (Held by the v1 list's surface test until that list went.)
  for (const view of [wide, phone])
    for (const apps of ["chat", "chat-fehlt"] as const)
      for (const theme of ["light", "dark"] as const)
        test(`${view.name} ${theme}: a Code's row names its chat (${apps}) inside the row`, async () => {
          const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, apps, theme });
          try {
            const row = page.locator('a[href="/app/assistant/code/c_brief1"]:visible').first();
            await row.waitFor();
            await settled(page);
            // The link stands over its row (a table row on wide screens, two lines on the phone); the row carries the words.
            const line = await row.evaluate((link) => {
              const element = link.closest("tr, [role=row], li") ?? link.parentElement!;
              const words = [...element.querySelectorAll("*")].find(
                (node) => node.children.length === 0 && /in\u00a0„Morgenbriefing“|Chat fehlt/.test(node.textContent ?? ""),
              );
              const rect = words?.getBoundingClientRect();
              return rect ? { right: rect.right, row: element.getBoundingClientRect().right } : null;
            });
            expect(line).not.toBeNull();
            expect(line!.right).toBeLessThanOrEqual(line!.row + 0.5);
            // The state says it needs the person, visible at every width: the phone's row shows it under the name.
            if (apps === "chat-fehlt") await page.locator(".cp-state:visible", { hasText: "Braucht dich" }).first().waitFor();
            expect(await layoutProblems(page)).toEqual([]);
            await shoot(page, `${view.name}-${theme}-code-list-${apps}`);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);
  // Every cell of the Code list keeps its words in its own column: "Letzter Lauf unbekannt" ran into the runs' bars
  // beside it at 1440 (also on main before #6158); a long cell wraps in its column, as the state's reason does.
  for (const view of [wide, narrow])
    test(`${view.name}: no cell of the Code list reaches into the next column, the worst list included`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, state: "worst" });
      try {
        await page.locator(".cp-clist td", { hasText: "Letzter Lauf unbekannt" }).first().waitFor();
        await settled(page);
        // what a cell shows: its words and marks, each cut where a part inside the cell clips it ("…"), never the
        // words a clipped part hides
        const spills = await page.locator(".cp-clist").evaluate((table) => {
          const shown = (node: Node, cell: HTMLElement, rect: DOMRect) => {
            let right = rect.right;
            let left = rect.left;
            for (let at = node.parentElement; at && at !== cell.parentElement; at = at.parentElement) {
              if (getComputedStyle(at).overflowX === "visible") continue;
              const clip = at.getBoundingClientRect();
              right = Math.min(right, clip.right);
              left = Math.max(left, clip.left);
            }
            return { left, right };
          };
          return [...table.querySelectorAll<HTMLTableCellElement>("tbody td")]
            .filter((cell) => cell.getClientRects().length > 0)
            .flatMap((cell) => {
              const box = cell.getBoundingClientRect();
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
              const out: string[] = [];
              for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const leaf = node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : (node as Element).children.length === 0;
                if (!leaf) continue;
                let rect: DOMRect;
                if (node.nodeType === Node.TEXT_NODE) {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  rect = range.getBoundingClientRect();
                } else rect = (node as Element).getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) continue;
                const { left, right } = shown(node, cell, rect);
                if (right > box.right + 0.5 || left < box.left - 0.5)
                  out.push(
                    `${(node.textContent ?? (node as Element).className).trim().slice(0, 40)}: ${Math.round(left)}–${Math.round(right)} in ${Math.round(box.left)}–${Math.round(box.right)}`,
                  );
              }
              return out;
            });
        });
        expect(spills).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // An automation that needs a chat offers its way out in its row: reachable by keyboard, named by its action and its
  // automation, and inside the row at every width. (Held by the v1 page's surface test until that page went.)
  for (const view of [wide, phone])
    test(`${view.name}: Choose a chat is a keyboard stop named by its automation, inside its row`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?approvals=1", { waiting: true });
      try {
        const choose = page.getByRole("link", { name: "Chat wählen … Wochenbericht Vertrieb" });
        await choose.waitFor();
        await choose.focus();
        expect(await choose.evaluate((element) => document.activeElement === element)).toBe(true);
        await settled(page);
        const fits = await choose.evaluate((link) => {
          const row = link.closest('[data-k2-part="Row"]')!.getBoundingClientRect();
          const own = link.getBoundingClientRect();
          return own.left >= row.left - 0.5 && own.right <= row.right + 0.5 && own.top >= row.top - 0.5 && own.bottom <= row.bottom + 0.5;
        });
        expect(fits).toBe(true);
        // An archived chat is restored right in its row; choosing another is the row's own link to the Code.
        const restore = page.getByRole("button", { name: "Chat wiederherstellen Mahnungen vorbereiten" });
        await restore.waitFor();
        expect(await page.locator('a[href="/app/assistant/code/c_mahn01"]').count()).toBeGreaterThan(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  for (const view of [phone, wide])
    test(`${view.name}: Code loads its further pages at the list's end in a Code's row shape, and a failed page says so there with its retry`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", {
        open: false,
        now: APPS_NOW,
        apps: "schlimm",
        codeMoreFails: true,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        const table = pane.locator("table.cp-clist");
        // The worst list has a further page of own Code: the list asks for it by itself, and the failure stands at its end.
        const failed = table.locator('[data-k2-part="Failed"]');
        await failed.waitFor();
        expect(await table.getAttribute("aria-rowcount")).toBe("-1");
        expect(await pane.getByRole("button", { name: "Mehr laden" }).count()).toBe(0);
        // The Code of places follows once all own Code stands, so no page ever comes above the rows a person reads.
        expect(await table.locator("tr.cp-grp").count()).toBe(1);
        // While a further page of own Code is to come, its group counts with "+", as the head does.
        expect(await table.locator("tr.cp-grp").textContent()).toMatch(/^Dein Code \d+\+$/);

        // The retry: while the page loads, three rows in a Code's shape stand where the Code will come.
        let release = () => {};
        const gate = new Promise<void>((done) => {
          release = done;
        });
        await page.route("**/api/capabilities/v1/queries/core/code.list", async (route) => {
          await gate;
          if (!page.isClosed()) await route.fulfill({ json: { data: { items: [], nextCursor: null } } });
        });
        await failed.getByRole("button").click();
        const loading = table.locator("tr.cp-loading");
        await loading.first().waitFor();
        const heights = await table.evaluate((element) => ({
          // a Code of two lines; on the phone a long name wraps and its row grows, the loading rows keep two lines
          code: Math.min(
            ...[...element.querySelectorAll("tr[data-virtual-index]:not(.cp-grp)")].map((row) => row.getBoundingClientRect().height),
          ),
          loading: [...element.querySelectorAll("tr.cp-loading")].map((row) => row.getBoundingClientRect().height),
        }));
        // the last of them is the table's last row, without the line under it, as a last Code row would be: Chromium
        // takes that half line off the row, WebKit keeps the row's height
        expect(heights.loading.slice(0, 2)).toEqual([heights.code, heights.code]);
        expect(heights.code - heights.loading[2]!).toBeGreaterThanOrEqual(0);
        expect(heights.code - heights.loading[2]!).toBeLessThanOrEqual(0.5);
        release();
        // The last page came: the places' Code follows the own Code, and nothing more is asked for.
        await table.locator("tr.cp-grp").nth(1).waitFor();
        expect(await table.locator("tr.cp-grp").first().textContent()).toMatch(/^Dein Code \d+$/);
        expect(await table.locator("tr.cp-loading").count()).toBe(0);
        expect(await failed.count()).toBe(0);
        expect(await table.getAttribute("aria-rowcount")).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, narrow, wide, large])
    test(`${view.name}: Code lists the person's Code projects with state, last run and pages, each opening its project`, async () => {
      const { context, page, errors, unanswered, created } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW });
      try {
        // Ported from mockup code-ueberall v4 `gustavList`: the count and "Anlegen" in one bar, then one table.
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        await pane.locator('a[href^="/app/assistant/code/c_"]:visible').first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-list`);
        expect((await pane.locator(".cp-stmt").textContent())?.trim()).toBe("Code 7");
        // One row per Code, in the server's order, each a link to its project (the phone's rows of two lines too).
        const rows = await pane.evaluate((root) =>
          [...root.querySelectorAll<HTMLAnchorElement>('a[href^="/app/assistant/code/c_"]')]
            .filter((link) => link.getClientRects().length > 0)
            .map((link) => link.textContent?.trim() ?? ""),
        );
        const titles = ["Wochenbericht Vertrieb", "Rückfragen sammeln", "Stoffpreise prüfen", "Angebote nachfassen"];
        expect(rows).toHaveLength(titles.length);
        for (const [index, title] of titles.entries()) expect(rows[index]).toContain(title);
        // State in words: a dot alone when all is well, colour only for what needs the person.
        expect(await pane.locator('.cp-state[data-tone="bad"]:visible').count()).toBeGreaterThan(0);
        // v4: Code of places the person manages is its own group, each row opening its place's Code page where it has one.
        expect(await pane.locator(".cp-grp:visible").allTextContents()).toEqual(["Dein Code 4", "Weiterer Code, den du verwaltest 3"]);
        expect(
          await pane.locator('a.cp-ttl[href$="/code"]:visible').evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
        ).toEqual(["/app/grids/b_werk01/code", "/app/mail/mb_kont1/code"]);
        await pane.locator(".cp-ttl:visible", { hasText: "Code von Messe Frühjahr" }).waitFor();
        const waiting = pane.locator(view === phone ? ".cp-ph .cp-state" : "td.cp-hp > .cp-state").filter({
          hasText: "Version 4 wartet auf Freigabe",
        });
        await waiting.waitFor();
        expect(await waiting.getAttribute("data-tone")).toBe("warn");
        expect(await pane.locator(".cp-l2.cp-desk").allTextContents()).not.toContain("Version 4 wartet auf Freigabe");
        const orders = pane.getByRole("link", { name: "Bestellungen", exact: true });
        expect(await orders.getAttribute("href")).toBe("/code/c_werk01/orders");
        if (view === wide) {
          const title = pane.locator("a.cp-ttl:visible").first();
          await hoverInPlace(title);
          await settled(page);
          expect(await title.evaluate((node) => getComputedStyle(node).textDecorationLine)).toBe("underline");
          expect(
            await title.evaluate((node) => {
              const lead = node.closest(".cp-lead")!;
              const delta = Array.from(lead.children, (child) => {
                const box = child.getBoundingClientRect();
                return box.y + box.height / 2;
              });
              return Math.max(...delta) - Math.min(...delta);
            }),
          ).toBeLessThanOrEqual(1);
          const pages = pane.locator(".cp-pages:visible").first();
          expect((await pages.textContent())?.trim()).toBe("Bestellungen, Archiv");
          await settled(page);
          expect(await pages.locator("a").evaluateAll((links) => new Set(links.map((link) => link.getBoundingClientRect().top)).size)).toBe(
            1,
          );
        }
        if (view === phone) {
          // On the phone the shell's bar holds the one search; "Anlegen" is the list's one main action.
          expect(await page.locator(".k2-fab:visible").count()).toBe(0);
          await settled(page);
          expect(await visibleSearchControls(page)).toHaveLength(1);
          await pane.locator(".cp-why:visible", { hasText: "Mail hat das Senden abgelehnt" }).waitFor();
          await pane.getByRole("button", { name: "Anlegen" }).waitFor();
          expect(await pane.locator(".cp-spark:visible").count()).toBe(0);
        } else {
          expect(await pane.locator("th:visible").allTextContents()).toEqual([
            "Info",
            "Zustand",
            "Letzter Lauf",
            "Läufe, 30 Tage",
            "Seiten",
          ]);
          // Runs of 30 days per Code, named for a screen reader; a place's failure says why beside its state.
          expect(await pane.locator(".cp-spark:visible").count()).toBeGreaterThan(0);
          await pane.locator(".cp-why:visible", { hasText: "Mail hat das Senden abgelehnt" }).waitFor();
        }
        expect(await layoutProblems(page)).toEqual([]);
        // HEAD RULE: no head row; "Anlegen" stands in the list's own bar, in Gustav's colour.
        expect(await page.locator('.k2-ws-main > [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
        const create = pane.getByRole("button", { name: "Anlegen", exact: true });
        await settled(page);
        await expectGustavButton(create);
        await create.click();
        await until(() => created() === 1);
        await pane.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: without Code, two example sentences start a chat with Gustav`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/code", { open: false, now: APPS_NOW, state: "empty" });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
        await pane.getByText("Sag Gustav, was regelmäßig für dich passieren soll").waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-empty`);
        await pane.getByRole("button", { name: /Fasse mir jeden Montag/ }).click();
        await pane.waitFor({ state: "detached" });
        await until(() => true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("390: a chosen run is the phone's second step, with a way back to the runs", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant/code/c_woche1?tab=runs&run=00000000-0000-4000-8000-000000000001", {
      open: false,
    });
    try {
      const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
      await pane.getByRole("link", { name: "Läufe" }).first().waitFor();
      await settled(page);
      await shoot(page, "390-code-run");
      await pane.locator(".cp-head").waitFor({ state: "hidden" });
      await pane.locator(".cp-rlist").waitFor({ state: "hidden" });
      // The run's own screen: its automation as the heading; its one way back, to the runs, in the shell's bar.
      await pane.locator(".cp-rdet h2").waitFor();
      await page.locator('[data-k2-part="Back"]').getByText("Läufe").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Mockup code-ueberall v4 `runs()`: the month of `runs.fixture.ts` at the mockup's clock (Sa 05.12.2026, 10:30).
  const runsPane = (page: Page) => page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
  /** Each run row's link, top and height, as drawn. */
  const runRows = (pane: Locator) =>
    pane.locator(".cp-rr").evaluateAll((rows) =>
      rows.map((row) => {
        const box = row.getBoundingClientRect();
        return { href: row.getAttribute("href") ?? "", top: Math.round(box.top), height: Math.round(box.height) };
      }),
    );
  /** The runs list's own scroller: the list on wide screens, the page on the phone. */
  const runsScroller = (pane: Locator) =>
    pane.locator(".cp-rtable").evaluateHandle((table) => {
      let at = table.parentElement;
      while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
      return at ?? document.scrollingElement ?? document.documentElement;
    });
  /** The first run row whose top stands in the runs scroller's view: its link. */
  const firstRunInView = () => {
    const table = document.querySelector('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"] .cp-rtable');
    let at = table?.parentElement ?? null;
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
    const top = at ? at.getBoundingClientRect().top : 0;
    const row = [...(table?.querySelectorAll<HTMLAnchorElement>(".cp-rr") ?? [])].find((link) => link.getBoundingClientRect().top >= top);
    return row?.getAttribute("href") ?? null;
  };
  /** How far below the top of the runs scroller's view the row of the link `place` stands, in px. */
  const fromTop = (place: string | null) => {
    const table = document.querySelector('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"] .cp-rtable');
    let at = table?.parentElement ?? null;
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
    const top = at ? at.getBoundingClientRect().top : 0;
    const row = [...(table?.querySelectorAll(".cp-rr") ?? [])].find((link) => link.getAttribute("href") === place);
    return row ? row.getBoundingClientRect().top - top : null;
  };
  /**
   * Logs, from the next document on, every scrollTop write to the runs scroller: when, the offset asked for, the offset
   * it took and the scroll height then. Only the test reads the log (`__runsScrollWrites`); the page stays as it was.
   */
  const logRunsScrollWrites = (page: Page) =>
    page.addInitScript(() => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      if (!own?.get || !own.set) return;
      const { get, set } = own;
      const writes: { ms: number; asked: number; took: number; height: number }[] = [];
      Reflect.set(window, "__runsScrollWrites", writes);
      Object.defineProperty(Element.prototype, "scrollTop", {
        configurable: true,
        get(this: Element) {
          return get.call(this);
        },
        set(this: Element, value: number) {
          set.call(this, value);
          if (this.querySelector(".cp-rtable"))
            writes.push({
              ms: Math.round(performance.now()),
              asked: Math.round(value),
              took: Math.round(get.call(this)),
              height: this.scrollHeight,
            });
        },
      });
    });
  /** Where the runs list stands and what its restore did, for a failure message. */
  const runsRestoreEvidence = () => {
    const table = document.querySelector('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"] .cp-rtable');
    let at = table?.parentElement ?? null;
    while (at && !(/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) at = at.parentElement;
    const places = Object.keys(sessionStorage)
      .filter((key) => key.startsWith("k2-virtual:code-runs:"))
      .map((key) => ({ key, value: sessionStorage.getItem(key) }));
    const logged: unknown = Reflect.get(window, "__runsScrollWrites");
    const writes = (Array.isArray(logged) ? logged : []).filter(
      (write): write is { ms: number; asked: number; took: number; height: number } =>
        typeof write === "object" && write !== null && "height" in write && typeof write.height === "number",
    );
    // The restore takes its last step once the end stood at one height for two frames, so its last three writes share
    // that height (see `settle` in @k2b/ui's virtual behavior); a restore given up or still under way ends otherwise.
    const last = writes.slice(-3);
    return {
      places,
      scroller: at ? `${at.tagName.toLowerCase()}.${[...at.classList].join(".")}` : null,
      scrollTop: at?.scrollTop,
      scrollHeight: at?.scrollHeight,
      clientHeight: at?.clientHeight,
      windowScrollY: window.scrollY,
      restoreReachedLastStep: last.length === 3 && last.every((write) => write.height === last[0]?.height),
      writes: writes.slice(-40).map((write) => `${write.ms} ms: ${write.asked} → ${write.took} of ${write.height}`),
    };
  };
  /**
   * Waits until the list's first row in view is `place`, as far below the top of the view as it stood (`spot`, less than
   * a px off for the rounding of scroll offsets). The row alone is not enough: a list still on its way back, waiting for
   * its last rows, already shows it first a few px lower, and a click then meets a moving list, which the click's retry
   * scrolls. When the list never gets there, the failure names the row it stands at, the stored place, the scroller's
   * offsets, the window's and the restore's scroll writes (see #6010).
   */
  const standsAt = async (page: Page, place: string | null, spot: number) => {
    const href = JSON.stringify(place);
    await page.waitForFunction(`(${firstRunInView})() === ${href} && Math.abs((${fromTop})(${href}) - ${spot}) < 1`).catch(() => undefined);
    const first = await page.evaluate(firstRunInView);
    const now = await page.evaluate(fromTop, place);
    const there = first === place && now !== null && Math.abs(now - spot) < 1;
    const evidence = there ? undefined : { firstRunInView: first, spot, now, ...(await page.evaluate(runsRestoreEvidence)) };
    expect(evidence, `the runs list stands elsewhere:\n${JSON.stringify(evidence, null, 2)}`).toBeUndefined();
  };
  /** Resolves once the page has asked Core for `count` pages of runs; the test's deadline bounds it. */
  const runPagesReach = (page: Page, calls: string[], count: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (calls.filter((call) => call.includes("/queries/core/code.run.list")).length < count) return;
        page.off("requestfinished", check);
        resolve();
      };
      page.on("requestfinished", check);
      check();
    });
  /** Plays one Code run hint through the page's live handlers, as Core's stream would send it. */
  const runHint = (page: Page, data: { runId: string; state: string; at: string }) =>
    page.evaluate(async (event) => {
      const handlers = (window as unknown as { __codeLive?: { apply: (events: { data: unknown }[]) => Promise<void> }[] }).__codeLive ?? [];
      for (const handler of handlers) await handler.apply([{ data: event }]);
    }, data);

  for (const view of [phone, wide])
    test(`${view.name}: the runs tab lists the month by day in 32 px rows, the failed run with its reason (mockup v4)`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=usual", {
        open: false,
        now: RUNS_NOW,
      });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-runs-v4`);
        const rows = await runRows(pane);
        // A run without a reason is 32 px (36 px on the phone, as in the mockup); the failed one carries its reason below.
        const plain = rows.filter((row) => row.height < 40);
        expect(plain.length).toBeGreaterThan(5);
        expect(new Set(plain.map((row) => row.height))).toEqual(new Set([view === phone ? 36 : 32]));
        expect(await pane.locator(".cp-dh").first().textContent()).toMatch(/^Heute\d+$/);
        expect(await pane.locator(".cp-why").first().textContent()).toBe("Ein Aufruf wurde abgelehnt.");
        expect((await pane.locator(".cp-seg a").allTextContents()).map((text) => text.replace(/\d+/g, ""))).toEqual(["Alle", "Fehler"]);
        expect(await layoutProblems(page)).toEqual([]);
        if (view === wide) {
          // The chosen run beside the list: its automation, then what happened, its calls and its log.
          await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
          expect(await pane.locator(".cp-rdet h3").allTextContents()).toEqual(["Was passiert ist", "Aufrufe2", "Log"]);
        } else {
          await pane.locator(".cp-rdet").waitFor({ state: "hidden" });
          // Today's failed run opened by its address: the phone's second screen (mockup v4 after a tap on the row).
          await page.goto(`${ORIGIN}/app/assistant/code/c_woche1?tab=runs&runs=usual&pick=failed&run=today`);
          await page.waitForSelector('body[data-ready="true"]');
          await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
          await settled(page);
          await shoot(page, "390-code-runs-v4-run");
          expect(await pane.locator(".cp-call").count()).toBe(2);
          // One way back, "‹ Läufe", where the bar's title was (v4): no "‹ Code" row above it, no row of the view's own.
          const back = page.locator('[data-k2-part="Back"]');
          expect(await back.count()).toBe(1);
          expect((await back.textContent())?.trim()).toBe("Läufe");
          expect(await back.getByRole("link").getAttribute("href")).toBe("/app/assistant/code/c_woche1?tab=runs");
          const bar = await page.locator(".layout-header").boundingBox();
          const way = await back.boundingBox();
          expect(bar !== null && way !== null && Math.abs(way.y - bar.y) <= 1).toBe(true);
          await page.locator(".layout-header-title").waitFor({ state: "hidden" });
          // The run's screen is a page of its own (a detail): Gustav's action for a failed run stands in it.
          expect(await layoutProblems(page)).toEqual([]);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [narrow, wide])
    test(`${view.name}: a run opened by its address stands beside the list, and the sidebar and pane keep their places`, async () => {
      const address = "/app/assistant/code/c_woche1?tab=runs&runs=usual&pick=failed";
      const { context, page, errors, unanswered } = await open(view, address, { open: false, now: RUNS_NOW });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        const boxes = () =>
          Promise.all([page.locator('[data-k2-part="Nav"]').boundingBox(), pane.boundingBox(), pane.locator(".cp-rlist").boundingBox()]);
        const before = await boxes();
        await page.goto(`${ORIGIN}${address}&run=today`);
        await page.waitForSelector('body[data-ready="true"]');
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        expect(await boxes()).toEqual(before);
        await pane.getByRole("heading", { level: 2, name: "Offene Angebote prüfen" }).waitFor();
        await pane.locator(".cp-head").waitFor();
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("390: a run opened from the list is its own screen, and the way back returns to the list", async () => {
    const { context, page, errors } = await open(phone, "/app/assistant/code/c_woche1?tab=runs&runs=usual", { open: false, now: RUNS_NOW });
    try {
      const pane = runsPane(page);
      await pane.locator(".cp-rr").first().click();
      await page.waitForURL(/[?&]run=/);
      await pane.locator(".cp-rdet h2").waitFor();
      await pane.locator(".cp-rlist").waitFor({ state: "hidden" });
      await page.locator('[data-k2-part="Back"]').getByRole("link", { name: "Läufe" }).click();
      await page.waitForURL((url) => !url.searchParams.has("run"));
      await pane.locator(".cp-rr").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1440: a history of 1,170 runs keeps only the rows in view and loads Core's next 50 as the end comes near", async () => {
    const { context, page, errors, unanswered, calls } = await open(wide, "/app/assistant/code/c_woche1?tab=runs&runs=huge", {
      open: false,
      now: RUNS_NOW,
    });
    try {
      const pane = runsPane(page);
      await pane.locator(".cp-rr").first().waitFor();
      await settled(page);
      expect(await pane.locator(".cp-rtable").getAttribute("aria-rowcount")).toBe("-1");
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list"));
      expect(pages()).toEqual([]);
      for (let round = 1; round <= 3; round++) {
        const loaded = page.waitForResponse((response) => response.url().endsWith("/queries/core/code.run.list"));
        await pane.locator(".cp-rscroll").evaluate((scroller) => scroller.scrollTo({ top: scroller.scrollHeight }));
        await loaded;
        await settled(page);
        expect(pages()).toHaveLength(round);
      }
      // 200 runs loaded, a window of them drawn.
      expect(await pane.locator(".cp-rr").count()).toBeLessThanOrEqual(60);
      expect(await pane.locator(".cp-rr").count()).toBeGreaterThan(10);
      expect(await layoutProblems(page)).toEqual([]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: Fehler with no failure among the newest 50 runs loads on to the first one, on the second page`, async () => {
      // The month's facts: the server's page holds no failure, Core's second page the refused run.
      const failure = (run: { state: string }) => run.state === "failed" || run.state === "cancelled";
      const quiet = codeRunsFixture("quiet");
      expect(quiet.state.kind === "ready" && quiet.state.runs?.items.some(failure)).toBe(false);
      expect(codeRunsPage("quiet:50").items.some((run) => run.firstRefusedCallOrdinal)).toBe(true);
      // The list loads on while pages add nothing and gives up after ten such pages in a row.
      let expected = 0;
      for (let cursor: string | null = "quiet:50", match = 0; cursor; ) {
        const next = codeRunsPage(cursor);
        expected++;
        if (next.items.some(failure)) match = expected;
        if (expected - match >= 10) break;
        cursor = next.nextCursor;
      }
      expect(expected).toBeLessThan(23);
      const { context, page, errors, unanswered, calls } = await open(
        view,
        "/app/assistant/code/c_woche1?tab=runs&runs=quiet&filter=failed",
        {
          open: false,
          now: RUNS_NOW,
        },
      );
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list")).length;
      try {
        const pane = runsPane(page);
        const first = pane.locator(".cp-rr").first();
        await first.waitFor();
        expect(await first.locator(".cp-why").textContent()).toBe("Ein Aufruf wurde abgelehnt.");
        // It loads on while it finds nothing, and gives up by itself before the whole history (24 pages).
        await runPagesReach(page, calls, expected);
        await settled(page);
        const seen = pages();
        expect(seen).toBe(expected);
        const older = pane.getByRole("button", { name: "Ältere Läufe laden" });
        await older.waitFor();
        // The person can still go on.
        const loaded = page.waitForResponse((response) => response.url().endsWith("/queries/core/code.run.list"));
        await older.click();
        await loaded;
        expect(pages()).toBe(seen + 1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: after three pages, a reload and the way back from an older run return to the same row`, async () => {
      const { context, page, errors, unanswered, calls } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=huge", {
        open: false,
        now: RUNS_NOW,
      });
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.run.list")).length;
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-rr").first().waitFor();
        await settled(page);
        const scroller = await runsScroller(pane);
        // Scrolled a view at a time, as a person does, until the end of the loaded runs brings the third page.
        while (pages() < 3) {
          await scroller.evaluate((element) => element.scrollBy(0, Math.round(element.clientHeight * 0.9)));
          await settled(page);
        }
        await runPagesReach(page, calls, 3);
        await settled(page);
        expect(pages()).toBeGreaterThanOrEqual(3);
        const before = pages();
        // A place among the third page's runs, well before the end.
        await scroller.evaluate((element) => element.scrollTo({ top: Math.round(element.scrollHeight * 0.7) }));
        await settled(page);
        const place = await page.evaluate(firstRunInView);
        expect(place).toMatch(/[?&]run=/);
        const spot = await page.evaluate(fromTop, place);
        if (spot === null) throw new Error("the run in view has no row");
        await logRunsScrollWrites(page);
        await page.reload();
        await page.waitForSelector('body[data-ready="true"]');
        // The three pages load again, then the list stands at its place.
        await standsAt(page, place, spot);
        expect(pages()).toBeGreaterThanOrEqual(2 * before);
        // An older run's detail, then Back: the list stands where it stood.
        await pane.locator(`.cp-rr[href="${place}"]`).click();
        await page.waitForURL(/[?&]run=/);
        await pane.locator(".cp-rdet h2").waitFor();
        await page.goBack();
        await page.waitForURL((url) => !url.searchParams.has("run"));
        await standsAt(page, place, spot);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [phone, wide])
    test(`${view.name}: a live run that ends or starts moves no row and changes no row's height`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=runs&runs=live&pick=failed", {
        open: false,
        now: RUNS_NOW,
      });
      try {
        const pane = runsPane(page);
        await pane.locator(".cp-d[data-tone=run]").first().waitFor();
        await settled(page);
        const before = await runRows(pane);
        // The page's running run ends: "läuft" gives way in its own place.
        await runHint(page, { runId: "00000000-0000-4000-8003-000000000001", state: "succeeded", at: "2026-12-05T09:29:02.000Z" });
        await pane.locator(".cp-d[data-tone=run]").waitFor({ state: "detached" });
        expect(await runRows(pane)).toEqual(before);
        // A run starts: it comes first, every other row keeps its height and moves by the same amount, if at all.
        await runHint(page, { runId: "00000000-0000-4000-8003-000000000002", state: "running", at: "2026-12-05T09:29:40.000Z" });
        await pane.locator(".cp-d[data-tone=run]").first().waitFor();
        const moved = (await runRows(pane)).flatMap((row) => {
          const old = before.find((item) => item.href === row.href);
          return old ? [{ height: row.height - old.height, top: row.top - old.top }] : [];
        });
        expect(moved.length).toBeGreaterThan(5);
        expect(moved.every((row) => row.height === 0)).toBe(true);
        expect(new Set(moved.map((row) => row.top)).size).toBe(1);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: a long version history scrolls to its oldest version, Versions is not cut off like Files`, async () => {
      // The phone shows the list as its first step; the wide view the list beside the chosen version.
      const state = "versions-long";
      const { context, page, errors, unanswered } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&versions=40`,
        {
          open: false,
        },
      );
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator(".cp").waitFor();
        await settled(page);
        // Its own layout, not the Files tab's, whose page does not scroll.
        expect(await pane.locator(".cp").getAttribute("data-tab")).toBe("versions");
        const oldest = pane.getByRole("link", { name: /Version 1\b/ }).last();
        // the list draws only the rows in view: it scrolls to its end until the oldest version is drawn there
        for (let step = 0; step < 10 && (await oldest.count()) === 0; step++) {
          await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().evaluate(scrollListToEnd);
          await settled(page);
        }
        await oldest.scrollIntoViewIfNeeded();
        const reachable = await oldest.evaluate((row) => {
          const box = row.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return box.bottom <= window.innerHeight && box.top >= 0 && Boolean(hit && row.contains(hit));
        });
        expect(reachable).toBe(true);
        await shoot(page, `${view.name}-code-versions-long`);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the versions switcher heads only its list and the detail head and divider meet the tabs`, async () => {
      const state = view === phone ? "versions-list" : "versions-long";
      const { context, page, errors, unanswered } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&versions=40`,
        { open: false },
      );
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().waitFor();
        await settled(page);
        await shoot(page, `${view.name}-code-versions-head`);
        const boxes = await pane.locator(".cp").evaluate((cp) => {
          const box = (element: Element | Range | null | undefined) => {
            if (!element) return null;
            const { top, right, bottom, left, height } = element.getBoundingClientRect();
            return { top, right, bottom, left, height };
          };
          const list = cp.querySelector('.cp-vers [data-k2-part="Pane"][aria-label="Alle Versionen"]');
          const detail = cp.querySelector('.cp-vers [data-k2-part="Pane"][data-detail]');
          const select = list?.querySelector('[data-slot="head"] button');
          const scroll = box(list?.querySelector(".cp-rscroll"));
          const foot = list?.querySelector(':scope > .k2-scroll > [data-slot="foot"]');
          const footer = box(foot);
          const note = foot?.querySelector('[data-k2-part="Text"]');
          const noteRange = document.createRange();
          if (note) noteRange.selectNodeContents(note);
          return {
            tabs: box(cp.querySelector(".cp-tabs")),
            list: box(list),
            select: box(select),
            rows: box(list?.querySelector('[data-k2-part="Canvas"]')),
            scroll,
            footer,
            footerLine: foot ? getComputedStyle(foot).borderTopWidth : null,
            footerText: note ? box(noteRange) : null,
            // Virtual rows outside the scroller are clipped; only their visible rect can cover the foot.
            overlappingRows: [...(list?.querySelectorAll('.cp-vlist [data-k2-part="Digest.Entry"]') ?? [])].filter((row) => {
              const rect = row.getBoundingClientRect();
              return scroll && footer && Math.min(rect.bottom, scroll.bottom, footer.bottom) > Math.max(rect.top, scroll.top, footer.top);
            }).length,
            divider: box(list?.nextElementSibling),
            detail: box(detail),
            head: box(detail?.querySelector(':scope > [data-slot="head"] > [data-k2-part="Bar"]')),
          };
        });
        const { tabs, list, select, rows, scroll, footer, footerLine, footerText, overlappingRows, divider, detail, head } = boxes;
        expect(list && select && rows).toBeTruthy();
        expect(select!.left).toBeGreaterThanOrEqual(list!.left);
        expect(select!.right).toBeLessThanOrEqual(list!.right);
        expect(select!.top).toBeGreaterThanOrEqual(list!.top);
        expect(select!.bottom).toBeLessThanOrEqual(rows!.top);
        expect(scroll && footer).toBeTruthy();
        expect(footer!.height).toBeGreaterThan(0);
        expect(footer!.top).toBeGreaterThanOrEqual(scroll!.bottom);
        expect(footerLine).toBe("1px");
        expect(footerText).not.toBeNull();
        expect(footerText!.top).toBeGreaterThanOrEqual(footer!.top);
        expect(footerText!.bottom).toBeLessThanOrEqual(footer!.bottom);
        expect(footerText!.right).toBeLessThanOrEqual(footer!.right);
        expect(overlappingRows).toBe(0);
        if (view === wide) {
          expect(tabs && divider && detail && head).toBeTruthy();
          // Both edges belong to the same horizontal line; a negative gap must fail too.
          expect(Math.abs(divider!.top - tabs!.bottom)).toBeLessThanOrEqual(1);
          expect(divider!.height).toBeGreaterThan(0);
          expect(Math.abs(divider!.right - detail!.left)).toBeLessThanOrEqual(1);
          expect(head!.top).toBe(detail!.top);
          expect(head!.top).toBe(divider!.top);
        } else {
          expect(select!.height).toBeGreaterThan(0);
          expect(rows!.height).toBeGreaterThan(0);
          expect(detail!.height).toBe(0);
        }
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: a history of 100 versions draws only the rows in view and loads older ones before its end; a failed page tries again`, async () => {
      const state = view === phone ? "versions-list" : "versions-long";
      const { context, page, errors, unanswered, calls } = await open(
        view,
        `/app/assistant/code/c_woche1?tab=versions&state=${state}&history=95&failolder`,
        { open: false },
      );
      const pages = () => calls.filter((call) => call.includes("/queries/core/code.version.list"));
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        const rows = pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]');
        await rows.first().waitFor();
        await settled(page);
        // each row fills its slot of the list exactly, so a place restored by its offset finds the same row
        const heights = await rows.evaluateAll((events) =>
          events.map((event) => [event.getBoundingClientRect().height, event.parentElement?.getBoundingClientRect().height]),
        );
        expect(heights.every(([own, slot]) => own === 53 && slot === 53)).toBe(true);
        // the list's scroller: the nearest that scrolls, the page itself on the phone
        const toEnd = () => rows.first().evaluate(scrollListToEnd);
        // the first page of older versions fails: the list's end says so with its retry, the versions above stay
        await toEnd();
        const retry = pane.locator(".k2-virtual-end").getByRole("button");
        await retry.waitFor();
        expect(pages()).toHaveLength(1);
        expect(await pane.getByRole("link", { name: /Version 96\b/ }).count()).toBe(1);
        await shoot(page, `${view.name}-code-versions-older-failed`);
        await retry.click();
        await settled(page);
        // scrolling on loads Core's pages of 20 until version 1, each page once after the failed one
        for (let step = 0; step < 30 && (await pane.getByRole("link", { name: /Version 1\b/ }).count()) === 0; step++) {
          await toEnd();
          await settled(page);
        }
        await pane.getByRole("link", { name: /Version 1\b/ }).waitFor();
        expect(pages()).toHaveLength(6);
        expect(await pane.locator(".k2-virtual-end").count()).toBe(0);
        // 100 versions loaded, a window of them drawn
        expect(await rows.count()).toBeLessThan(50);
        await shoot(page, `${view.name}-code-versions-oldest`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: the files' version switcher names each version with when it ran, and the chosen one's files stand under it`, async () => {
      // Mockup code-ueberall v4, Gustav › Dateien › Versionen: version 3 is chosen while 4 runs and 5 waits, still off.
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?tab=code&state=code-version", {
        open: false,
      });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
        await pane.locator('[data-code-source-region="code-tab"]').waitFor();
        await settled(page);
        // The code and the file's name stand in the mono face down to each line and token (global.css's `*` rule
        // named every element sans), as in the mockup.
        const fonts = await codeFonts(pane);
        // WebKit writes the family without quotes
        expect(fonts.mono).toMatch(/^"?Geist Mono"?, /);
        expect(fonts).toEqual({ mono: fonts.mono, pre: fonts.mono, line: fonts.mono, token: fonts.mono, name: fonts.mono });
        const bar = pane.locator(".cp-fileview > .cp-fbar");
        const switcher = bar.getByRole("button", { name: "Version 3", exact: true });
        // Earlier than the running version: the bar compares it with that one, off until pressed.
        expect(await bar.getByRole("button", { name: "Mit der aktiven Version vergleichen" }).getAttribute("aria-pressed")).toBe("false");
        // Before the file the folder `cld code pull` writes this Code into, and on a computer the files as a ZIP.
        const zip = bar.getByRole("button", { name: "Als ZIP" });
        if (view.width >= 1024) {
          expect(await bar.locator(".cp-path").textContent()).toBe("me/c_3mfa / code.ts");
          await zip.waitFor({ state: "visible" });
        } else await zip.waitFor({ state: "hidden" });
        const place = async () => ({
          bar: await bar.boundingBox(),
          switcher: await switcher.boundingBox(),
          code: await pane.locator('[data-code-source-region="code-tab"]').boundingBox(),
        });
        const closed = await place();
        await switcher.click();
        await page.getByRole("menuitemradio").first().waitFor();
        await settled(page);
        // Newest first: the one that waits, the running one with since when and who switched it on, earlier ones with
        // when they ran; a version that never ran says its state. Below each name what that version changes, the running
        // one who switched it on, and one from before Core kept a summary who made it. The way to all versions stays.
        const entries = await page.getByRole("menuitemradio").evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.querySelector(".k2-mi-label")?.textContent,
            dot: node.querySelector(".k2-mi-lead")?.getAttribute("data-status") ?? null,
            chosen: node.getAttribute("aria-checked"),
            line: node.querySelector(".k2-mi-desc")?.textContent ?? null,
          })),
        );
        expect(entries.map(({ line, ...entry }) => entry)).toEqual([
          { name: "Version 5 · Bereit, noch aus", dot: "warn", chosen: "false" },
          { name: "Version 4 · aktiv seit 28.10.", dot: "ok", chosen: "false" },
          { name: "Version 3 · 21.10. bis 28.10.", dot: "neutral", chosen: "true" },
          { name: "Version 2 · Abgelehnt", dot: "neutral", chosen: "false" },
          { name: "Version 1 · 14.10. bis 21.10.", dot: "neutral", chosen: "false" },
        ]);
        expect(entries.slice(0, 4).map((entry) => entry.line)).toEqual([
          "Frist von 14 auf 10 Tage",
          "eingeschaltet von Ben Schulz",
          "CSV-Download dazu",
          "Störungen von status.example dazu",
        ]);
        expect(entries[4]?.line).toMatch(/^von Lea Muster · /);
        expect(await page.getByRole("menuitem", { name: "Alle Versionen" }).getAttribute("href")).toBe(
          "/app/assistant/code/c_woche1?tab=versions",
        );
        // The menu stands inside the screen, and opening it moves nothing on the page.
        const menu = await page
          .getByRole("menuitemradio")
          .first()
          .evaluate((node) => node.closest('[role="menu"], [role="dialog"]')!.getBoundingClientRect().toJSON());
        expect(menu.left >= 0 && menu.right <= view.width && menu.bottom <= view.height).toBe(true);
        expect(await place()).toEqual(closed);
        await shoot(page, `${view.name}-code-version-switcher`);
        await page.keyboard.press("Escape");
        await page.getByRole("menuitemradio").first().waitFor({ state: "hidden" });
        expect(await place()).toEqual(closed);
        // The bar and the code it controls belong together: no line or shadow between them.
        expect(await bar.evaluate((node) => [getComputedStyle(node).borderBottomWidth, getComputedStyle(node).boxShadow])).toEqual([
          "0px",
          "none",
        ]);
        await shoot(page, `${view.name}-code-files`);
        if (view.width >= 1024) {
          // The chosen version's files as one archive, read from Core in the page's bounded chunks.
          const [download] = await Promise.all([page.waitForEvent("download"), zip.click()]);
          expect(download.suggestedFilename()).toBe("c_3mfa-v3.zip");
          // A stream, not `path()`: WebKit runs in a remote browser here.
          const bytes: Buffer[] = [];
          for await (const chunk of await download.createReadStream()) bytes.push(Buffer.from(chunk));
          expect(Buffer.concat(bytes).subarray(0, 2).toString("latin1")).toBe("PK");
          await settled(page);
          expect(await zip.getAttribute("aria-busy")).toBeNull();
        }
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, wide])
    test(`${view.name}: an automation's trigger stands on one line beside its name, cut with its full words when too long`, async () => {
      // A Code with ten automations whose triggers are long sentences ("Wenn im Space Logistik eine Aufgabe fällig wird").
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/code/c_woche1?state=long", { open: false });
      try {
        const table = page.locator("table.cp-ta");
        await table.waitFor();
        await settled(page);
        const automations = await table.evaluate((node) => ({
          columns: [...node.querySelectorAll("thead th")].map((head) => Math.round(head.getBoundingClientRect().width)),
          triggers: [...node.querySelectorAll<HTMLElement>("tbody td.cp-trig")]
            .filter((cell) => cell.getClientRects().length > 0)
            .map((cell) => {
              const range = document.createRange();
              range.selectNodeContents(cell);
              const tops = [...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top));
              return { text: cell.textContent?.trim(), lines: new Set(tops).size, title: cell.title || null };
            }),
        }));
        await shoot(page, `${view.name}-code-automations`);
        if (view.width >= 1440) {
          // One line each, the full words as the cut text's title; the name keeps the widest column.
          expect(automations.triggers.length).toBeGreaterThan(0);
          for (const trigger of automations.triggers) expect(trigger).toEqual({ text: trigger.text, lines: 1, title: trigger.text });
          expect(automations.columns[0]).toBe(Math.max(...automations.columns));
        } else expect(automations.triggers).toEqual([]);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [phone, narrow, wide, large])
    for (const tab of ["overview", "runs", "code", "versions", "routes"] as const)
      test(`${view.name}: a personal Code opens as a project with its head, facts and the ${tab} view`, async () => {
        // The overview shows a Code with a page, two automations and a database, so pages, last runs and quota all stand.
        const address = tab === "overview" ? "/app/assistant/code/c_woche1?state=with-pages" : `/app/assistant/code/c_woche1?tab=${tab}`;
        const { context, page, errors, unanswered } = await open(view, address, { open: false });
        try {
          // Ported from mockup code-projekte v21 `#detail`, `#runs`, `#files` (head from code-ueberall v4): the tinted head, its facts and the tabs.
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
          await pane.locator(".cp").waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-${tab}`);
          if (view === phone) {
            // One bar, as the real shell draws it (global.css, the phone bar): the way back stands where the bar's
            // title was, in the bar's row, and the page starts below it. The harness keeps Layout's chain for this.
            await page.locator(".layout-header-title").waitFor({ state: "hidden" });
            const bar = await page.locator(".layout-header").boundingBox();
            const back = await page.locator('[data-k2-part="Back"]').boundingBox();
            expect(back && bar && Math.abs(back.y - bar.y) <= 1 && back.y + back.height <= bar.y + bar.height + 1).toBe(true);
          }
          const head = pane.locator(".cp-head");
          if (!(tab === "runs" && view === phone)) {
            await head.getByRole("heading", { level: 1, name: "Wochenbericht Vertrieb" }).waitFor();
            // Mockup code-ueberall v4: the fourth fact (failures, 7 days) shows once its count is known.
            expect((await head.locator(".cp-facts dt").allTextContents()).slice(0, 3)).toEqual(["Automationen", "Version", "Läuft als"]);
            const tabs = head.getByRole("navigation", { name: "Bereiche des Codes" });
            const label = (text: string | null) => (text ?? "").replace(/\s*\d+$/, "");
            expect((await tabs.locator("a").allTextContents()).map(label)).toEqual(["Übersicht", "Läufe", "Routen", "Dateien", "Rechte"]);
            expect(label(await tabs.locator('a[aria-current="page"]').textContent())).toBe(
              { overview: "Übersicht", runs: "Läufe", code: "Dateien", versions: "Dateien", routes: "Routen" }[tab],
            );
            // Gustav's action uses the same tint in every app.
            const edit = head.getByRole("button", { name: "Bearbeiten mit Gustav", exact: true });
            if (view !== phone) await expectGustavButton(edit);
          }
          if (tab === "overview") {
            await pane.getByRole("heading", { level: 2, name: /Letzte Läufe/ }).waitFor();
            expect(await pane.locator(".cp-cmd").textContent()).toContain("cld code pull");
            // Each last run's day and time stand whole in their column, apart from its name (no "07:00Zeitplan").
            const crowded = await pane.locator(".cp-orr").evaluateAll((rows) =>
              rows.flatMap((row) => {
                const time = row.querySelector<HTMLElement>(".cp-ot")!;
                const name = row.querySelector<HTMLElement>(".cp-on")!;
                const gap = name.getBoundingClientRect().left - time.getBoundingClientRect().right;
                return time.scrollWidth > time.clientWidth || gap < 8 ? [`${time.textContent}|${name.textContent}`] : [];
              }),
            );
            expect(crowded).toEqual([]);
            // "Alle … ›" ends on the section's content edge, as the mockup's `.more` does (no style of another part on it).
            const offEdge = await pane.locator(".cp-sec h2 .cp-all").evaluateAll((links) =>
              links.flatMap((link) => {
                const section = link.closest<HTMLElement>(".cp-sec")!;
                const edge = section.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(section).paddingRight);
                return Math.abs(link.getBoundingClientRect().right - edge) > 1 ? [link.textContent ?? ""] : [];
              }),
            );
            expect(offEdge).toEqual([]);
            // ... and on the baseline of its section's title, also where the description's source needs a line of its own.
            const offBaseline = await pane.locator(".cp-sec h2 .cp-all").evaluateAll((links) =>
              links.flatMap((link) => {
                // An empty inline block sits with its bottom on the baseline of the line it stands in.
                const probe = () => Object.assign(document.createElement("span"), { style: "display:inline-block;width:0;height:0" });
                const title = link.closest("h2")!.insertBefore(probe(), link.closest("h2")!.firstChild);
                const own = link.appendChild(probe());
                const apart = Math.abs(title.getBoundingClientRect().top - own.getBoundingClientRect().top);
                title.remove();
                own.remove();
                return apart > 1 ? [`${link.textContent}: ${apart}px`] : [];
              }),
            );
            expect(offBaseline).toEqual([]);
            // The tables stay in the main column: inside their section, and never under the side column beside it.
            const overflowing = await pane.locator(".cp-main .cp-tb").evaluateAll((tables) =>
              tables.flatMap((table) => {
                const section = table.closest<HTMLElement>(".cp-sec")!;
                const box = table.getBoundingClientRect();
                const edge = section.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(section).paddingRight);
                // The side column stands beside the main one on wider panes and below it on the phone.
                const side = table.closest(".cp-cols")?.querySelector<HTMLElement>(".cp-ctx")?.getBoundingClientRect();
                const beside = side !== undefined && side.left >= section.getBoundingClientRect().right - 1;
                return box.right > edge + 1 || (beside && box.right > side.left) ? [section.querySelector("h2")?.textContent ?? ""] : [];
              }),
            );
            expect(overflowing).toEqual([]);
          }
          if (tab === "runs") {
            // The list and the chosen run each scroll in themselves; the page itself does not scroll.
            const scrolls = await pane.locator(".cp").evaluate((root) => root.scrollHeight <= root.clientHeight + 1);
            expect(scrolls).toBe(true);
            expect(await pane.locator(".cp-rr:visible").count()).toBeGreaterThan(0);
            // The chart above the list: one bar per day of the last 30 days; a day says its numbers on keyboard focus.
            expect(await pane.locator(".cp-day").count()).toBe(30);
            await pane.locator(".cp-day").last().focus();
            await pane.locator(".cp-day").last().locator(".cp-ctip").waitFor({ state: "visible" });
            expect(await pane.locator(".cp-day").last().getAttribute("aria-label")).toBe("heute: 2 erfolgreich, 0 fehlgeschlagen");
          }
          if (tab === "routes") {
            // Mockup code-ueberall v4 `routes()`: one table, a group row per kind, the public webhook marked.
            expect(await pane.locator(".cp-routes-grp").allTextContents()).toEqual([
              "Seiten und Downloads3Öffnet man im Browser.",
              "Formulare und API2Rufen die Seiten des Codes auf.",
              "Webhooks1Rufen andere Dienste von außen auf.",
            ]);
            expect(await pane.locator("tr:has([data-public]) .cp-routes-path").allTextContents()).toEqual(["/zahlung"]);
            // Nothing runs out sideways inside the page, which scrolls only down (a borrowed nowrap once clipped the lead at 390).
            expect(await pane.locator(".cp").evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
            // Worst case: the longest path the checker allows (200 characters) and a long title still stay inside.
            const worst = await pane.locator(".cp").evaluate((root) => {
              const row = root.querySelector('tr[data-entrypoint="route:POST:/rechnung/:id/ausstellen"]')!;
              const path = `/${Array.from({ length: 20 }, (_, index) => `abschnitt-${index}`).join("/")}`.slice(0, 200);
              row.querySelector(".cp-routes-path")!.innerHTML = (path.match(/[^/]*\/|[^/]+$/g) ?? [path]).join("<wbr>");
              row.querySelectorAll("td")[1]!.textContent = "Rechnung mit allen Positionen, Rabatten und Zahlungsbedingungen ausstellen";
              return root.scrollWidth <= root.clientWidth;
            });
            expect(worst).toBe(true);
            const row = await pane.locator('tr[data-entrypoint="route:GET:/rechnung"] td').first().boundingBox();
            // 40 px rows as in v4 (the collapsed border may add its pixel).
            if (view === wide || view === large) expect([40, 41]).toContain(Math.round(row!.height));
          }
          if (tab === "code") {
            await pane.locator('[data-code-source-region="code-tab"]').waitFor();
            expect(await pane.locator(".cp-code > div").count()).toBeGreaterThan(0);
            const fonts = await codeFonts(pane);
            expect(fonts).toEqual({ mono: fonts.mono, pre: fonts.mono, line: fonts.mono, token: fonts.mono, name: fonts.mono });
          }
          if (tab === "versions") {
            // All versions live in the frame of Runs, their switcher the head of their column: a timeline and the chosen
            // version (the waiting one until the address names another), each scrolling in itself; no v1 islands, no
            // approval box.
            await pane.locator(".cp-versions [aria-label='Alle Versionen'] > [data-slot='head']").getByText("Alle Versionen").waitFor();
            expect(await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').count()).toBeGreaterThan(0);
            expect(await pane.locator(".cp").evaluate((root) => root.scrollHeight <= root.clientHeight + 1)).toBe(true);
            expect(await pane.locator(".cp-vers .cloud-code__island").count()).toBe(0);
            expect(await pane.locator(".cp-vers .cloud-approval-slot").count()).toBe(0);
            if (view === phone) {
              // The phone shows the list alone; a tapped version is its own page with "‹ Alle Versionen" in the bar.
              await pane.locator(".cp-vers [data-detail]").waitFor({ state: "hidden" });
              // The detail is not shown, so the head keeps its "Review approval".
              await pane.locator('.cp-head [data-k2b-primary="blue"] a').waitFor();
              expect(await layoutProblems(page)).toEqual([]);
              const chosen = await pane.locator('.cp-vlist [data-k2-part="Digest.Entry"]').first().getByRole("link").getAttribute("href");
              await page.goto(`${ORIGIN}${chosen}`);
              await page.waitForSelector('body[data-ready="true"]');
              await settled(page);
              await shoot(page, "390-code-versions-version");
              const back = page.locator('[data-k2-part="Back"]');
              expect(await back.count()).toBe(1);
              expect((await back.textContent())?.trim()).toBe("Alle Versionen");
              expect(await back.getByRole("link").getAttribute("href")).toBe("/app/assistant/code/c_woche1?tab=versions");
              await pane.locator(".cp-head").waitFor({ state: "hidden" });
              await pane.locator('.cp-vers [data-k2-part="Pane"][aria-label="Alle Versionen"]').waitFor({ state: "hidden" });
            }
            await pane.locator('.cp-vers [data-detail] > [data-slot="head"]').getByText("Version 5", { exact: true }).waitFor();
            // The waiting version decides flat under its head: one visible blue primary on the page.
            await pane.locator(".cp-vapp").getByRole("button", { name: "Version 5 einschalten" }).waitFor();
            const blue = await pane
              .locator('[data-k2b-primary="blue"] :is(a, button)')
              .evaluateAll((nodes) => nodes.filter((node) => (node as HTMLElement).offsetParent !== null).length);
            expect(blue).toBe(1);
          }
          expect(await layoutProblems(page)).toEqual([]);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  for (const view of [phone, wide])
    for (const state of ["refused", "approval", "waiting"] as const)
      test(`${view.name}: Rights shows what the Code runs as and may do, ${state === "refused" ? "a refused right" : state === "approval" ? "the approval" : "a version to switch on"}, who sees it and secrets`, async () => {
        const { context, page, errors, unanswered } = await open(view, `/app/assistant/code/c_woche1?tab=rights&state=${state}`, {
          open: false,
        });
        try {
          // Ported from mockup code-ueberall v4 `rights()`: titled sections, rights grouped, the state on the right.
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Wochenbericht Vertrieb"]');
          await pane.locator(".cp-rx").waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-rights-${state}`);
          const titles = await pane.locator(".cp-sx h2").allTextContents();
          expect(titles).toEqual([
            ...(state === "refused" ? [] : ["Freigabe"]),
            "Läuft als",
            "Was der Code darf",
            "Wer den Code sieht",
            "Secrets",
          ]);
          const rights = pane.getByRole("navigation", { name: "Bereiche des Codes" }).locator('a[href$="?tab=rights"]');
          expect(await rights.locator(".cp-dot").getAttribute("data-tone")).toBe(state === "refused" ? "bad" : "warn");
          if (state === "refused") expect(await pane.locator('.cp-grant[data-refused=""]').textContent()).toContain("Zugriff fehlt");
          // The head's "Freigabe ansehen" is the page's blue primary beside Gustav's action, also in the assistant.
          if (state === "approval") {
            const fill = (name: string) =>
              pane
                .getByRole("link", { name })
                .or(pane.getByRole("button", { name }))
                .first()
                .evaluate((node) => getComputedStyle(node).backgroundColor);
            expect(await fill("Freigabe ansehen")).not.toBe(await fill("Bearbeiten mit Gustav"));
          }
          if (state === "waiting")
            expect(await pane.locator(".cp-deeds > *").allTextContents()).toEqual(["Version 5 einschalten", "Änderungen ansehen"]);
          expect(await layoutProblems(page)).toEqual([]);
          // Outside Rights the head offers "Freigabe ansehen" as the page's one blue primary (v4), on Overview too.
          if (state === "waiting") {
            await page.goto(new URL("/app/assistant/code/c_woche1?state=waiting", page.url()).href);
            await pane.locator(".cp-tabs").waitFor();
            await settled(page);
            expect(await pane.locator('a[href$="?tab=rights"][data-variant="primary"]').count()).toBe(1);
            expect(await layoutProblems(page)).toEqual([]);
          }
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});
