import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import { expiredFixture, manyExpiredFixture } from "../_fixtures/expired";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// The trash's tab "Frist erreicht" (mockup cloud-dev/grids-frist-pruefen v1) in a real browser inside the Cloud shell:
// the drafts of Werkstatt past their period, chosen up to 20 and destroyed after a question, with each row's outcome.
// The test stands in for /api/grids/bases/:id/retention and checks what the screen sends.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const REVIEW = `/app/grids/${WERKSTATT_BASE.id}/-/papierkorb/frist`;
const SETTINGS = `/app/grids/${WERKSTATT_BASE.id}/einstellungen`;
const DESTROY = `/api/grids/bases/${WERKSTATT_BASE.id}/retention/destroy`;

type Sent = { generation: number; items: { table: string; tableId: string; recordId: string; revision: number; deletionId: string }[] };
type Result = { ok: true } | { ok: false; error: { code: string; message: string; status: number } };

/** Answers the destroy route with one result per item, by record id, and records what was sent. */
const destroyRoute = async (tab: Page, results: (recordId: string, round: number) => Result) => {
  const sent: Sent[] = [];
  await tab.route(`${origin}/api/grids/bases/**`, (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname !== DESTROY) return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "" } });
    const body = request.postDataJSON() as Sent;
    sent.push(body);
    return route.fulfill({ json: { entries: body.items.map((item) => ({ ...item, result: results(item.recordId, sent.length) })) } });
  });
  return sent;
};
const refused = (code: string, status: number): Result => ({ ok: false, error: { code, message: code, status } });
/** Chooses a draft as a person does: the box shows under the pointer, over the row's mark. */
const pick = async (tab: Page, title: string) => {
  await tab.getByText(title, { exact: true }).hover();
  await tab.getByRole("checkbox", { name: title }).click();
};

describe("Grids v2 › Frist erreicht", () => {
  test("an empty later page keeps the way back to the first", async () => {
    for (const [view, size] of [
      [wide, "1440"],
      [phone, "390"],
    ] as const) {
      const { context, tab, errors } = await openV2(view, `${REVIEW}?empty&after=b3BhcXVl`);
      try {
        await tab.getByText("Auf dieser Seite ist nichts mehr.", { exact: true }).waitFor();
        expect(await tab.getByRole("link", { name: "Erste Seite" }).getAttribute("href")).toBe(REVIEW);
        await shoot(tab, `frist-07-leere-seite-${size}`);
        await expectClean(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("keeps the v2 rules and axe at 1440 and 390 px, reader and empty review included", async () => {
    for (const [width, size] of [
      [wide, "1440"],
      [phone, "390"],
    ] as const) {
      for (const query of ["", "?as=read", "?empty"]) {
        const { context, tab, errors } = await openV2(width, `${REVIEW}${query}`);
        try {
          await settled(tab);
          await expectClean(tab);
          expect(await axeViolations(tab)).toEqual([]);
          await shoot(tab, `frist-${query === "?as=read" ? "06-lesen" : query === "?empty" ? "05-leer" : "01-liste"}-${size}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 120_000);

  test("the trash names the tab between its drafts and its deleted bases, with the review's count", async () => {
    const { context, tab, errors } = await openV2(wide, REVIEW);
    try {
      const tabs = tab.getByRole("navigation", { name: "Papierkorb", exact: true });
      const words = await tabs.getByRole("link").allInnerTexts();
      expect(words.map((word) => word.replace(/\s+/g, " ").trim())).toEqual(["Entwürfe", "Frist erreicht 10", "Gelöschte Bases"]);
      expect(await tab.getByText("10 Entwürfe · 2 gesperrt").count()).toBe(1);
      // a held draft stands in the list, but its box says why it cannot be chosen
      const held = tab.getByRole("checkbox", { name: "Seilerei Hagen" });
      expect(await held.getAttribute("aria-disabled")).toBe("true");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("chosen drafts are destroyed after the question; each row says what became of it, and the stopped ones go again", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, REVIEW);
      try {
        const page = expiredFixture();
        const id = (title: string) => page.entries.find((entry) => entry.title === title)!.recordId;
        const sent = await destroyRoute(tab, (recordId, round) =>
          round === 2 || recordId === id("Angebot · Küche Lindqvist") || recordId === id("Entwurf · Haus Bergmann")
            ? { ok: true }
            : recordId === id("Nachtrag · Campus-Café Nord")
              ? refused("PURGE_HELD", 409)
              : recordId === id("Montage Regalwand")
                ? refused("RECORD_CHANGED", 409)
                : refused("PURGE_GUARD_UNAVAILABLE", 503),
        );
        if (view === wide) {
          for (const title of ["Angebot · Küche Lindqvist", "Entwurf · Haus Bergmann", "Nachtrag · Campus-Café Nord", "Montage Regalwand"])
            await pick(tab, title);
          await pick(tab, "Auftrag 1042");
          await pick(tab, "Wartung · Kühlhaus Auental");
        } else {
          // a touch screen shows the boxes once a choice is under way: all at once, then two let go
          await tab.getByRole("checkbox", { name: "Erste 8 auswählen" }).click();
          await tab.getByRole("checkbox", { name: "Material · Druckerei Falk" }).click();
          await tab.getByRole("checkbox", { name: "Holzregal · Bauhof Nordtal" }).click();
        }
        const bar = tab.getByRole("toolbar", { name: "Auswahl" });
        await bar.getByText("6 ausgewählt").waitFor();
        await tab.mouse.move(0, 0);
        await shoot(tab, `frist-02-auswahl-${view.name}`);
        await bar.getByRole("button", { name: "Vernichten" }).click();
        const question = tab.getByRole("alertdialog", { name: "6 Entwürfe vernichten?" });
        await question.getByRole("button", { name: "Abbrechen" }).click();
        await question.waitFor({ state: "detached" });
        expect(sent).toEqual([]);
        await bar.getByRole("button", { name: "Vernichten" }).click();
        await question.getByRole("button", { name: "Vernichten" }).click();
        const notice = tab.getByText("2 vernichtet, 2 nicht vernichtet, 2 abgebrochen");
        await notice.waitFor();
        expect(sent).toHaveLength(1);
        expect(sent[0]!.generation).toBe(4);
        expect(sent[0]!.items.map((item) => item.recordId).sort()).toEqual(
          [
            "Angebot · Küche Lindqvist",
            "Entwurf · Haus Bergmann",
            "Nachtrag · Campus-Café Nord",
            "Montage Regalwand",
            "Auftrag 1042",
            "Wartung · Kühlhaus Auental",
          ]
            .map(id)
            .sort(),
        );
        expect(sent[0]!.items[0]).toEqual({
          table: page.entries[0]!.table,
          tableId: page.entries[0]!.tableId,
          recordId: page.entries[0]!.recordId,
          revision: 1,
          deletionId: page.entries[0]!.deletionId,
        });
        const list = tab.locator('[data-k2-part="List"][aria-label="Frist erreicht"]');
        // destroyed: struck through, its line says so; refused and stopped: a chip each
        expect(await list.locator("s").allInnerTexts()).toEqual(["Angebot · Küche Lindqvist", "Entwurf · Haus Bergmann"]);
        // they step back: muted and in the row's weight, unlike a draft that stays
        const ink = (text: string) =>
          list.getByText(text, { exact: true }).evaluate((node) => {
            const style = getComputedStyle(node);
            return { color: style.color, weight: style.fontWeight };
          });
        const gone = await ink("Angebot · Küche Lindqvist");
        const stays = await ink("Seilerei Hagen");
        expect(Number(gone.weight)).toBeLessThan(600);
        expect(Number(stays.weight)).toBe(600);
        expect(gone.color).not.toBe(stays.color);
        await list.getByText("Rechnungen · vernichtet").first().waitFor();
        // the chips are v2 Chips with their word alone at every width; the same words name why their boxes wait,
        // and the row's line says what comes next
        const chips = list.locator('[data-k2-part="Chip"]');
        expect((await chips.allInnerTexts()).map((text) => text.trim())).toEqual([
          "Gesperrt",
          "Geändert",
          "Abgebrochen",
          "Gesperrt",
          "Gesperrt",
          "Abgebrochen",
        ]);
        expect(await list.getByText("Rechnungen · bleibt gesperrt").count()).toBe(1);
        expect(await list.getByText("Aufträge · neu prüfen").count()).toBe(1);
        await bar.waitFor({ state: "hidden" });
        await tab.mouse.move(0, 0);
        await shoot(tab, `frist-04-ergebnis-${view.name}`);
        await expectClean(tab);

        // the stopped ones go again with the same review, without a second question
        await tab.getByRole("button", { name: "2 erneut versuchen" }).click();
        await tab.getByText("4 vernichtet, 2 nicht vernichtet").waitFor();
        expect(sent).toHaveLength(2);
        expect(sent[1]!.generation).toBe(4);
        expect(sent[1]!.items.map((item) => item.recordId).sort()).toEqual([id("Auftrag 1042"), id("Wartung · Kühlhaus Auental")].sort());
        expect(await tab.getByRole("button", { name: /erneut versuchen/ }).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("at most 20 at a time: the first 20 are chosen at once, and the next box says why it waits", async () => {
    const { context, tab, errors } = await openV2(wide, `${REVIEW}?viele`);
    try {
      await tab.getByRole("checkbox", { name: "Erste 20 auswählen" }).click();
      await tab.getByRole("toolbar", { name: "Auswahl" }).getByText("20 ausgewählt").waitFor();
      const next = tab.getByRole("checkbox", { name: "Entwurf 21" });
      expect(await next.getAttribute("aria-disabled")).toBe("true");
      // a page further on keeps the base's review: the next page's address
      expect(await tab.getByRole("link", { name: "Nächste Seite" }).getAttribute("href")).toBe(`${REVIEW}?after=bmV4dA`);
      expect(await tab.getByText("64 Entwürfe").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a retry sends at most 20 stopped drafts, the first in the list; the rest stay stopped for the next one", async () => {
    const { context, tab, errors } = await openV2(wide, `${REVIEW}?viele`);
    try {
      const sent = await destroyRoute(tab, (_recordId, round) => (round <= 2 ? refused("PURGE_GUARD_UNAVAILABLE", 503) : { ok: true }));
      const bar = tab.getByRole("toolbar", { name: "Auswahl" });
      const destroy = async () => {
        await bar.getByRole("button", { name: "Vernichten" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Vernichten" }).click();
      };
      // 21 stopped: the first 20, then one more
      await tab.getByRole("checkbox", { name: "Erste 20 auswählen" }).click();
      await destroy();
      await tab.getByText("20 abgebrochen", { exact: true }).waitFor();
      await pick(tab, "Entwurf 21");
      await destroy();
      await tab.getByText("21 abgebrochen", { exact: true }).waitFor();
      await tab.getByRole("button", { name: "20 erneut versuchen" }).click();
      await tab.getByText("20 vernichtet, 1 abgebrochen").waitFor();
      expect(sent.map((round) => round.items.length)).toEqual([20, 1, 20]);
      const page = manyExpiredFixture();
      expect(sent[2]!.items.map((item) => item.recordId)).toEqual(page.entries.slice(0, 20).map((entry) => entry.recordId));
      await tab.getByRole("button", { name: "1 erneut versuchen" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reload that fails keeps the outcomes and says so; once it reads, the list starts afresh", async () => {
    const { context, tab, errors } = await openV2(wide, REVIEW);
    try {
      let reads = 0;
      await tab.route(`${origin}/api/grids/bases/**`, (route) => {
        const request = route.request();
        if (new URL(request.url()).pathname === DESTROY) {
          const body = request.postDataJSON() as Sent;
          return route.fulfill({ json: { entries: body.items.map((item) => ({ ...item, result: { ok: true } })) } });
        }
        reads += 1;
        return reads === 1
          ? route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "Try again." } })
          : route.fulfill({ json: expiredFixture() });
      });
      await pick(tab, "Angebot · Küche Lindqvist");
      await tab.getByRole("toolbar", { name: "Auswahl" }).getByRole("button", { name: "Vernichten" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Vernichten" }).click();
      await tab.getByText("1 vernichtet", { exact: true }).waitFor();
      await tab.getByRole("button", { name: "Liste neu laden" }).click();
      await tab.getByText("Die Liste ließ sich nicht neu laden. Was sie zeigt, kann veraltet sein.").waitFor();
      // the destroyed draft stays struck through and cannot be chosen again
      const list = tab.locator('[data-k2-part="List"][aria-label="Frist erreicht"]');
      expect(await list.locator("s").allInnerTexts()).toEqual(["Angebot · Küche Lindqvist"]);
      expect(await tab.getByRole("checkbox", { name: "Angebot · Küche Lindqvist" }).getAttribute("aria-disabled")).toBe("true");
      await tab.getByRole("button", { name: "Erneut laden" }).click();
      await tab.getByText("Die Liste ließ sich nicht neu laden.", { exact: false }).waitFor({ state: "detached" });
      await tab.getByText("1 vernichtet", { exact: true }).waitFor({ state: "detached" });
      expect(await list.locator("s").count()).toBe(0);
      expect(reads).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a removal that another change stopped says so, and not that the base has changed", async () => {
    for (const [retryable, says] of [
      [true, "Es wurde nichts geändert, weil eine andere Änderung dazwischenkam: Versuche es noch einmal."],
      [false, "Die Base hat sich seit der Prüfung geändert."],
    ] as const) {
      const { context, tab, errors } = await openV2(wide, REVIEW);
      try {
        await tab.route(`${origin}${DESTROY}`, (route) =>
          route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Internal diagnostic", retryable } }),
        );
        await pick(tab, "Angebot · Küche Lindqvist");
        await tab.getByRole("toolbar", { name: "Auswahl" }).getByRole("button", { name: "Vernichten" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Vernichten" }).click();
        await tab.locator(".k2-toast").getByText(says, { exact: true }).waitFor();
        expect(errors.filter((error) => !error.includes("409"))).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a later page whose review changed while it was open offers only the first page, also after a reload", async () => {
    const { context, tab, errors } = await openV2(wide, `${REVIEW}?after=bmV4dA`);
    try {
      let reads = 0;
      await tab.route(`${origin}/api/grids/bases/**`, (route) => {
        const request = route.request();
        if (new URL(request.url()).pathname === DESTROY) {
          const body = request.postDataJSON() as Sent;
          return route.fulfill({ json: { entries: body.items.map((item) => ({ ...item, result: { ok: true } })) } });
        }
        reads += 1;
        // the base changed since this page's cursor
        return route.fulfill({ status: 409, json: { code: "CONFLICT", message: "The base changed. Start the review again." } });
      });
      await pick(tab, "Angebot · Küche Lindqvist");
      await tab.getByRole("toolbar", { name: "Auswahl" }).getByRole("button", { name: "Vernichten" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Vernichten" }).click();
      await tab.getByText("1 vernichtet", { exact: true }).waitFor();
      await tab.getByRole("button", { name: "Liste neu laden" }).click();
      await tab.getByText("Diese Seite gehört zu einer früheren Prüfung der Base.").waitFor();
      // the rows it kept are gone, and nothing reads the old cursor again
      expect(await tab.getByRole("link", { name: "Von vorn" }).getAttribute("href")).toBe(REVIEW);
      expect(await tab.getByRole("button", { name: "Erneut laden" }).count()).toBe(0);
      expect(await tab.getByText("Angebot · Küche Lindqvist").count()).toBe(0);
      expect(await tab.getByRole("toolbar", { name: "Auswahl" }).count()).toBe(0);
      expect(reads).toBe(1);
      await expectClean(tab);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader sees the drafts without boxes or a way to destroy them", async () => {
    const { context, tab, errors } = await openV2(wide, `${REVIEW}?as=read`);
    try {
      await tab.getByText("Angebot · Küche Lindqvist").waitFor();
      expect(await tab.getByRole("checkbox").count()).toBe(0);
      expect(await tab.getByRole("button", { name: "Vernichten" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the settings name the drafts past their period and lead to the review; a reader reads the count only", async () => {
    for (const as of ["", "?as=read"]) {
      const { context, tab, errors } = await openV2(wide, `${SETTINGS}${as}`);
      try {
        const row = tab.locator(".bs-row").filter({ hasText: "Frist erreicht" });
        await row.getByText("10 Entwürfe · 2 davon gesperrt").waitFor();
        const review = row.getByRole("link", { name: "Prüfen und vernichten" });
        if (as) expect(await review.count()).toBe(0);
        else expect(await review.getAttribute("href")).toBe(REVIEW);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});
