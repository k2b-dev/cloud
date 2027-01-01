import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import { largeTrashFixture, rawTrashFixture, trashFixture } from "../_fixtures/trash";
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
import type { TrashView } from "./model";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const HOME = `/app/grids/${WERKSTATT_BASE.id}`;
const RECORDS = `${HOME}/-/papierkorb`;
const BASES = "/app/grids/papierkorb";
type Call = { method: string; path: string; query: string; body: unknown };
const serve = async (tab: Page, initial: TrashView, answer?: (call: Call) => { status: number; json: unknown } | undefined) => {
  let page = initial;
  const calls: Call[] = [];
  await tab.route(`${origin}/api/grids/trash/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const call = {
      method: request.method(),
      path: url.pathname,
      query: url.search,
      body: request.postData() ? (request.postDataJSON() as unknown) : null,
    };
    calls.push(call);
    const response = answer?.(call);
    if (response) return route.fulfill(response);
    if (call.method === "GET") return route.fulfill({ json: rawTrashFixture(page) });
    const id = call.path.split("/").at(-1) === "restore" ? call.path.split("/").at(-2) : call.path.split("/").at(-1);
    page = {
      ...page,
      total: page.total === undefined || page.totalCapped ? page.total : page.total - 1,
      entries: page.entries.filter((entry) => entry.id !== id),
    };
    return route.fulfill({ json: null });
  });
  return calls;
};
const row = (tab: Page, name: string) => tab.locator(".k2-row").filter({ has: tab.getByText(name, { exact: true }) });
const purge = async (tab: Page, name: string, base = false) => {
  await tab.getByRole("button", { name: `Weitere Aktionen: ${name}`, exact: true }).click();
  await tab.getByRole("menuitem", { name: base ? "Endgültig löschen" : "Aus Papierkorb entfernen", exact: true }).click();
  return tab.getByRole("alertdialog");
};

describe("Grids v2 trash", () => {
  test("the draft count comes from the server total, never the number of loaded rows", async () => {
    const { context, tab } = await openV2(wide, RECORDS, async (tab) => {
      await serve(tab, { ...trashFixture(), total: 1000, totalCapped: true });
    });
    try {
      await tab.getByText("12 Entwürfe", { exact: true }).waitFor();
      await row(tab, trashFixture().entries[0]!.name)
        .getByRole("button", { name: /^Wiederherstellen:/ })
        .click();
      await tab.getByText("Mehr als 1.000 Entwürfe", { exact: true }).waitFor();
    } finally {
      await context.close();
    }
  }, 60_000);

  test("initial data, long names, missing people and both trash lists fit the shell at 1440, 1024 and 390", async () => {
    for (const view of [wide, { ...wide, width: 1024, name: "1024" }, phone]) {
      for (const [address, motif] of [
        [RECORDS, "trash-records"],
        [BASES, "trash-bases"],
        [`${RECORDS}?worst`, "trash-worst"],
      ] as const) {
        const page = trashFixture(address === BASES, "admin", address.includes("worst"));
        let calls: Call[] = [];
        const { context, tab, errors } = await openV2(view, address, async (tab) => {
          calls = await serve(tab, page);
        });
        try {
          expect(await tab.getByText(page.entries[0]!.name, { exact: true }).count()).toBe(1);
          expect(calls).toEqual([]);
          if (motif === "trash-records") {
            const selector = await tab.getByRole("button", { name: "Rechnungen", exact: true }).boundingBox();
            const count = await tab.getByText("12 Entwürfe", { exact: true }).boundingBox();
            expect(selector).not.toBeNull();
            expect(count).not.toBeNull();
            expect(count!.x - selector!.x - selector!.width).toBeGreaterThanOrEqual(0);
            expect(count!.x - selector!.x - selector!.width).toBeLessThanOrEqual(24);
            expect(Math.abs(count!.y + count!.height / 2 - selector!.y - selector!.height / 2)).toBeLessThan(3);
          }
          expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
          expect(await tab.getByRole("button", { name: "Aktualisieren", exact: true }).count()).toBe(0);
          expect(
            await tab
              .getByRole("navigation", { name: "Papierkorb", exact: true })
              .getByRole("link", { name: "Entwürfe", exact: true })
              .count(),
          ).toBe(1);
          expect(
            await tab
              .getByRole("navigation", { name: "Papierkorb", exact: true })
              .getByRole("link", { name: "Gelöschte Bases", exact: true })
              .count(),
          ).toBe(1);
          expect(
            await tab
              .locator(".k2-list > .k2-row")
              .last()
              .evaluate((element) => getComputedStyle(element).borderBottomWidth),
          ).toBe("0px");
          const gap = await tab.locator(".k2-prose .k2-text").evaluate((element) => {
            const pane = element.closest(".k2-pane");
            const toolbar = pane?.querySelector('[data-slot="status"]') ?? pane?.querySelector('[data-slot="head"]');
            if (!toolbar) throw new Error("Trash toolbar missing");
            return element.getBoundingClientRect().top - toolbar.getBoundingClientRect().bottom;
          });
          expect(gap).toBeGreaterThanOrEqual(16);
          if (view.touch) {
            const restore = row(tab, page.entries[0]!.name).getByRole("button", { name: /^Wiederherstellen:/ });
            expect(await restore.innerText()).toBe("");
            expect((await restore.boundingBox())?.width).toBeLessThanOrEqual(48);
            expect((await row(tab, page.entries[0]!.name).locator(".k2-row-l1").boundingBox())?.width).toBeGreaterThan(200);
          }
          await expectClean(tab);
          expect(await axeViolations(tab, "#root")).toEqual([]);
          await shoot(tab, `${motif}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);

  test("trash tabs keep the base and table selection in the address", async () => {
    const { context, tab, errors } = await openV2(phone, RECORDS);
    try {
      await tab.getByRole("button", { name: "Rechnungen", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Kunden", exact: true }).click();
      await tab.waitForURL(`${origin}${RECORDS}?table=kunden`);
      await tab
        .getByRole("navigation", { name: "Papierkorb", exact: true })
        .getByRole("link", { name: "Gelöschte Bases", exact: true })
        .click();
      await tab.waitForURL(`${origin}${BASES}?base=${WERKSTATT_BASE.id}&table=kunden`);
      await tab.getByRole("navigation", { name: "Papierkorb", exact: true }).getByRole("link", { name: "Entwürfe", exact: true }).click();
      await tab.waitForURL(`${origin}${RECORDS}?table=kunden`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a thousand deleted drafts keep the initial payload and DOM at one hundred rows", async () => {
    let calls: Call[] = [];
    const { context, tab, errors } = await openV2(phone, `${RECORDS}?huge`, async (tab) => {
      calls = await serve(tab, largeTrashFixture());
      await tab.addInitScript(() => {
        const observer = new MutationObserver(() => {
          // all-forms: Readiness includes every DOM row, including those below the viewport.
          if (document.querySelectorAll(".k2-row").length !== 100) return;
          performance.mark("trash-ready");
          observer.disconnect();
        });
        observer.observe(document, { childList: true, subtree: true });
      });
    });
    try {
      // all-forms: This asserts the DOM bound, including rows below the viewport.
      expect(await tab.locator(".k2-row").count()).toBe(100);
      expect(await tab.locator(".k2-row-l1").allTextContents()).toEqual(largeTrashFixture().entries.map((entry) => entry.name));
      expect(await tab.getByText("1.000 Entwürfe", { exact: true }).count()).toBe(1);
      expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
      expect(await tab.getByRole("link", { name: "Nächste Seite", exact: true }).getAttribute("href")).toContain("after=100");
      const timing = await tab.evaluate(() => ({
        ready: performance.getEntriesByName("trash-ready")[0]?.startTime,
        start: performance.getEntriesByName("grids-render-start")[0]?.startTime,
        end: performance.getEntriesByName("grids-render-end")[0]?.startTime,
        // The global sheet already carries v2; a second copy adds redundant selector work. Counted by a token v2 declares
        // once, so a palette change does not blind the check.
        foundations: [...document.querySelectorAll("style")].flatMap((sheet) => [
          ...(sheet.textContent ?? "").matchAll(/--k2-side-ground\s*:/g),
        ]).length,
      }));
      console.info("Trash full-page timing", timing);
      expect(timing.foundations).toBe(1);
      // Navigation timing includes the intercepted shell response, styles and harness module loading.
      // Keep it diagnostic: the contract is one complete page with no confirming or scroll-triggered read,
      // not a deadline derived from a sample maximum on a shared runner (#5796).
      await expectClean(tab);
      await tab.locator(".k2-row").last().scrollIntoViewIfNeeded();
      await tab.locator(".k2-row").last().waitFor({ state: "visible" });
      expect(calls).toEqual([]);
      expect(errors).toEqual([]);
      console.info("Trash full-page payload bytes", new TextEncoder().encode(JSON.stringify(largeTrashFixture())).byteLength);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("restoring sends the displayed revision once and reconciles the authorized list", async () => {
    for (const view of [wide, phone]) {
      const page = trashFixture();
      let calls: Call[] = [];
      const { context, tab, errors } = await openV2(view, RECORDS, async (tab) => {
        calls = await serve(tab, page);
      });
      try {
        const entry = page.entries[0]!;
        await row(tab, entry.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .click();
        await tab.getByText(`„${entry.name}“ wurde wiederhergestellt.`, { exact: true }).waitFor();
        await row(tab, entry.name).waitFor({ state: "detached" });
        expect(calls.filter((call) => call.method === "POST")).toEqual([
          {
            method: "POST",
            path: `/api/grids/trash/bases/${WERKSTATT_BASE.id}/tables/rechnungen/records/1/restore`,
            query: "",
            body: { revision: 3 },
          },
        ]);
        expect(calls.filter((call) => call.method === "GET")).toHaveLength(1);
        expect(await tab.getByRole("link", { name: "Öffnen", exact: true }).getAttribute("href")).toBe(`${HOME}/rechnungen/1`);
        await expectClean(tab);
        await shoot(tab, `trash-restored-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("removal confirms the consequence without technical details or progress on the restore control", async () => {
    for (const view of [wide, phone]) {
      const page = trashFixture();
      let calls: Call[] = [];
      let deny = true;
      const { context, tab, errors } = await openV2(view, RECORDS, async (tab) => {
        calls = await serve(tab, page, (call) =>
          call.method === "DELETE" && deny ? { status: 503, json: { code: "PURGE_GUARD_UNAVAILABLE", message: "Unavailable" } } : undefined,
        );
      });
      try {
        const entry = page.entries[0]!;
        let dialog = await purge(tab, entry.name);
        expect(await dialog.innerText()).toContain(`„${entry.name}“ lässt sich danach nicht mehr wiederherstellen.`);
        expect(await dialog.innerText()).not.toMatch(/Audit|Sicherungen|Sperren|Admin/);
        expect(
          await row(tab, entry.name)
            .getByRole("button", { name: /^Wiederherstellen:/ })
            .getAttribute("aria-busy"),
        ).toBeNull();
        expect(await dialog.innerText()).not.toContain("endgültig");
        expect(await dialog.getByRole("heading").innerText()).toBe("Entwurf aus Papierkorb entfernen?");
        expect(await dialog.innerText()).toContain(entry.name);
        await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
        expect(calls).toEqual([]);
        dialog = await purge(tab, entry.name);
        await shoot(tab, `trash-confirm-light-${view.name}`);
        await dialog.getByRole("button", { name: "Aus Papierkorb entfernen", exact: true }).click();
        await tab.getByText("Das Entfernen ist derzeit nicht verfügbar.", { exact: false }).waitFor();
        await row(tab, entry.name).waitFor();
        await shoot(tab, `trash-error-light-${view.name}`);
        deny = false;
        await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
        await row(tab, entry.name).waitFor({ state: "detached" });
        await tab.getByText(`„${entry.name}“ wurde aus dem Papierkorb entfernt.`, { exact: true }).waitFor();
        const writes = calls.filter((call) => call.method === "DELETE");
        expect(writes).toHaveLength(2);
        expect(writes[0]).toEqual(writes[1]);
        expect(writes[0]?.query).toBe("?revision=3");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("restore rule refusals keep the server message, explain table settings and offer no retry", async () => {
    const ruleMessage = "Jede Rechnung braucht eine Bestellnummer.";
    const fallback = "Eine Tabellenregel verhindert die Wiederherstellung.";
    for (const [view, code, message, details, expected] of [
      [wide, "CHECK", ruleMessage, { rule: "bestellnummer", fields: ["bestellnummer"] }, ruleMessage],
      [phone, "CHECK", ruleMessage, { rule: "bestellnummer", fields: ["bestellnummer"] }, ruleMessage],
      [phone, "REQUIRED", "grids:required:field_bestellnummer", { field: "bestellnummer" }, fallback],
      [phone, "UNIQUE", "UNIQUE constraint failed: rechnungen.bestellnummer", undefined, fallback],
      [phone, "CHECK", "grids:check:rule_bestellnummer:fields_bestellnummer", { rule: "bestellnummer" }, fallback],
      [phone, "REQUIRED", "REQUIRED", { field: "bestellnummer" }, fallback],
      [phone, "CHECK", "", undefined, fallback],
    ] as const) {
      const page = trashFixture();
      let calls: Call[] = [];
      const { context, tab, errors } = await openV2(view, RECORDS, async (tab) => {
        calls = await serve(tab, page, (call) =>
          call.method === "POST" ? { status: 400, json: { code, message, ...(details ? { details } : {}) } } : undefined,
        );
      });
      try {
        const entry = page.entries[0]!;
        const before = await row(tab, entry.name).boundingBox();
        await row(tab, entry.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .click();
        const toast = tab.locator(".k2-toast").filter({ hasText: expected });
        await toast.waitFor();
        const text = await toast.locator(".k2-toast-text").innerText();
        expect(text).toBe(expected);
        expect(text).not.toMatch(/REQUIRED|CHECK|UNIQUE|grids:/);
        expect(await toast.getByRole("link", { name: "Tabellenregeln anpassen", exact: true }).getAttribute("href")).toBe(
          `/app/grids/${WERKSTATT_BASE.id}/rechnungen/konfiguration/regeln`,
        );
        expect(await toast.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        expect(await toast.getByRole("button", { name: "Aktualisieren", exact: true }).count()).toBe(0);
        expect(await tab.locator(".k2-notice").count()).toBe(0);
        expect((await row(tab, entry.name).boundingBox())?.y).toBe(before?.y);
        expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
        await expectClean(tab);
        if (expected === ruleMessage) await shoot(tab, `trash-rule-message-light-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("conflicts are localized and unknown refusals use a neutral fallback with refresh", async () => {
    for (const [status, code, expected, retryable] of [
      [403, "FORBIDDEN", "Dein Zugriff erlaubt diese Aktion nicht mehr."],
      [404, "NOT_FOUND", "Dieser Eintrag wurde geändert."],
      [409, "RECORD_CHANGED", "Dieser Eintrag wurde geändert."],
      [409, "CONFLICT", "Dieser Eintrag wurde geändert."],
      [409, "CONFLICT", "Es wurde nichts geändert, weil eine andere Änderung dazwischenkam: Versuche es noch einmal.", true],
      [409, "BASE_PURGING", "Das Entfernen wurde bereits begonnen. Aktualisiere den Papierkorb, um es fortzusetzen."],
      [409, "RECORD_PURGING", "Das Entfernen wurde bereits begonnen. Aktualisiere den Papierkorb, um es fortzusetzen."],
      [409, "FUTURE_REFUSAL", "Das Ergebnis konnte nicht bestätigt werden."],
    ] as const) {
      const page = trashFixture();
      const { context, tab, errors } = await openV2(phone, RECORDS, async (tab) => {
        await serve(tab, page, (call) =>
          call.method === "POST" ? { status, json: { code, message: "Internal English diagnostic", retryable } } : undefined,
        );
      });
      try {
        await row(tab, page.entries[0]!.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .click();
        const toast = tab.locator(".k2-toast");
        await toast.waitFor();
        expect(await toast.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(retryable ? 1 : 0);
        expect(await toast.getByRole("button", { name: "Aktualisieren", exact: true }).count()).toBe(retryable ? 0 : 1);
        expect(await toast.locator(".k2-toast-text").innerText()).toBe(expected);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("retention refusals explain why a draft stays in trash without offering a pointless retry", async () => {
    for (const [code, expected] of [
      ["PURGE_HELD", "Eine Aufbewahrungssperre schützt diesen Entwurf. Er lässt sich nicht aus dem Papierkorb entfernen."],
      [
        "RETENTION_POLICY_REQUIRED",
        "Für diese Tabelle muss eine Aufbewahrungsfrist festgelegt sein, bevor Entwürfe aus dem Papierkorb entfernt werden können.",
      ],
      ["RETENTION_PENDING", "Die Aufbewahrungsfrist für diesen Entwurf ist noch nicht abgelaufen. Er bleibt im Papierkorb."],
    ] as const) {
      const page = trashFixture();
      const { context, tab, errors } = await openV2(phone, RECORDS, async (tab) => {
        await serve(tab, page, (call) =>
          call.method === "DELETE" ? { status: 409, json: { code, message: "Internal English diagnostic" } } : undefined,
        );
      });
      try {
        const dialog = await purge(tab, page.entries[0]!.name);
        await dialog.getByRole("button", { name: "Aus Papierkorb entfernen", exact: true }).click();
        const toast = tab.locator(".k2-toast");
        await toast.waitFor();
        expect(await toast.locator(".k2-toast-text").innerText()).toBe(expected);
        expect(await toast.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        await toast.getByRole("button", { name: "Aktualisieren", exact: true }).waitFor();
        expect(await row(tab, page.entries[0]!.name).count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("retention refusals of a base purge speak of the base, not of a draft", async () => {
    for (const [code, expected] of [
      ["PURGE_HELD", "Eine Aufbewahrungssperre schützt diese Base. Sie lässt sich nicht endgültig löschen."],
      [
        "RETENTION_POLICY_REQUIRED",
        "Eine Tabelle dieser Base bewahrt ihre Einträge ohne Frist auf. Stelle die Base wieder her, um die Aufbewahrung zu ändern.",
      ],
      ["RETENTION_PENDING", "Eine Aufbewahrungsfrist einer Tabelle dieser Base ist noch nicht abgelaufen. Die Base bleibt im Papierkorb."],
    ] as const) {
      const page = trashFixture(true);
      const { context, tab, errors } = await openV2(phone, BASES, async (tab) => {
        await serve(tab, page, (call) =>
          call.method === "DELETE" ? { status: 409, json: { code, message: "Internal English diagnostic" } } : undefined,
        );
      });
      try {
        const dialog = await purge(tab, page.entries[0]!.name, true);
        await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).click();
        const toast = tab.locator(".k2-toast");
        await toast.waitFor();
        expect(await toast.locator(".k2-toast-text").innerText()).toBe(expected);
        expect(await toast.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        expect(await row(tab, page.entries[0]!.name).count()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);

  test("a hanging draft removal hides restore, shows its state and offers continuation", async () => {
    const page = trashFixture();
    let attempts = 0;
    const { context, tab, errors } = await openV2(phone, RECORDS, async (tab) => {
      await serve(tab, page, (call) => {
        if (call.method !== "DELETE" || ++attempts > 1) return;
        page.entries = page.entries.map((entry, index) => (index ? entry : { ...entry, purgeStarted: true, restore: false }));
        return { status: 503, json: { code: "UNAVAILABLE", message: "Storage offline" } };
      });
    });
    try {
      const entry = page.entries[0]!;
      const dialog = await purge(tab, entry.name);
      await dialog.getByRole("button", { name: "Aus Papierkorb entfernen", exact: true }).click();
      const continuation = row(tab, entry.name).getByRole("button", { name: `Entfernen fortsetzen: ${entry.name}`, exact: true });
      await continuation.waitFor();
      expect(
        await row(tab, entry.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .count(),
      ).toBe(0);
      expect(await row(tab, entry.name).innerText()).toContain("Das Löschen wurde begonnen");
      await expectClean(tab);
      await shoot(tab, "trash-pending-light-390");
      await continuation.click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Aus Papierkorb entfernen", exact: true }).click();
      await row(tab, entry.name).waitFor({ state: "detached" });
      expect(attempts).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("removed rows pass focus to the same action on the next, previous or empty list", async () => {
    for (const view of [wide, phone])
      for (const operation of ["restore", "purge"] as const) {
        const page = { ...trashFixture(), entries: trashFixture().entries.slice(0, 3) };
        const { context, tab, errors } = await openV2(view, RECORDS, async (tab) => {
          await serve(tab, page);
        });
        try {
          for (const [index, next] of [
            [1, 2],
            [2, 0],
            [0, null],
          ] as const) {
            const entry = page.entries[index]!;
            if (operation === "restore")
              await row(tab, entry.name)
                .getByRole("button", { name: /^Wiederherstellen:/ })
                .click();
            else {
              const dialog = await purge(tab, entry.name);
              await dialog.getByRole("button", { name: "Aus Papierkorb entfernen", exact: true }).click();
            }
            await row(tab, entry.name).waitFor({ state: "detached" });
            const focused =
              next === null
                ? tab.getByRole("list", { name: "Gelöschte Entwürfe", exact: true })
                : row(tab, page.entries[next]!.name).getByRole("button", {
                    name: operation === "restore" ? /^Wiederherstellen:/ : /^Weitere Aktionen:/,
                  });
            expect(await focused.evaluate((element) => element === document.activeElement)).toBe(true);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 120_000);

  test("network and storage failures offer retry without moving the list", async () => {
    for (const network of [false, true]) {
      const page = trashFixture();
      const { context, tab, errors } = await openV2(phone, RECORDS, async (tab) => {
        await serve(tab, page, (call) =>
          call.method === "POST" ? { status: 503, json: { code: "UNAVAILABLE", message: "Speicher nicht erreichbar." } } : undefined,
        );
        if (network) await tab.route(`${origin}/api/grids/trash/**/restore`, (route) => route.abort("failed"));
      });
      try {
        const entry = page.entries[0]!;
        const before = await row(tab, entry.name).boundingBox();
        // A failed write reads the list again, and its answer draws the rows anew: between the two there is no box.
        const reread = tab.waitForResponse(
          (response) => response.request().method() === "GET" && response.url().includes("/api/grids/trash/"),
        );
        await row(tab, entry.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .click();
        await tab.locator(".k2-toast").getByRole("button", { name: "Erneut versuchen", exact: true }).waitFor();
        await (await reread).finished();
        await settled(tab);
        expect((await row(tab, entry.name).boundingBox())?.y).toBe(before?.y);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("deleted bases hide the drafts tab when no active base remains", async () => {
    const { context, tab, errors } = await openV2(phone, `${BASES}?no-active&base=${WERKSTATT_BASE.id}`);
    try {
      const tabs = tab.getByRole("navigation", { name: "Papierkorb", exact: true });
      expect(await tabs.getByRole("link", { name: "Entwürfe", exact: true }).count()).toBe(0);
      await tabs.getByRole("link", { name: "Gelöschte Bases", exact: true }).waitFor();
      await shoot(tab, "trash-no-active-light-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an empty later page says so and leads back to the first, for drafts and for bases", async () => {
    for (const [address, first] of [
      [`${RECORDS}?empty&after=b3BhcXVl&table=kunden`, `${RECORDS}?table=kunden`],
      [`${BASES}?empty&after=b3BhcXVl`, BASES],
    ] as const) {
      const { context, tab, errors } = await openV2(phone, address);
      try {
        await tab.getByText("Auf dieser Seite ist nichts mehr.", { exact: true }).waitFor();
        const back = await tab.getByRole("link", { name: "Erste Seite" }).getAttribute("href");
        expect(back?.startsWith(first)).toBe(true);
        expect(back).not.toContain("after");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    const bases = await openV2(phone, `${BASES}?empty`);
    try {
      await bases.tab.getByText("Im Papierkorb liegt keine Base.", { exact: true }).waitFor();
    } finally {
      await bases.context.close();
    }
  }, 60_000);

  test("empty and failed reads have explicit states and recovery; readers get no mutation controls", async () => {
    const reader = await openV2(phone, `${RECORDS}?as=read`);
    try {
      expect(await reader.tab.getByRole("button", { name: /^Wiederherstellen:/ }).count()).toBe(0);
      expect(await reader.tab.getByRole("button", { name: /Weitere Aktionen:/ }).count()).toBe(0);
      await expectClean(reader.tab);
    } finally {
      await reader.context.close();
    }
    for (const state of ["empty", "failed"]) {
      let calls: Call[] = [];
      const opened = await openV2(wide, `${RECORDS}?${state}`, async (tab) => {
        calls = await serve(tab, trashFixture());
      });
      try {
        if (state === "empty") {
          // the trash of this table: other tables may still have drafts there
          await opened.tab.getByText("Im Papierkorb liegt kein Entwurf dieser Tabelle.", { exact: true }).waitFor();
        } else {
          const message = opened.tab.getByRole("alert").filter({ hasText: "Der Papierkorb konnte nicht geladen werden." });
          await message.waitFor();
          expect((await message.innerText()).replace(/\s+/g, " ").trim()).toBe(
            "Der Papierkorb konnte nicht geladen werden. Erneut versuchen",
          );
          expect(await message.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
        }
        expect(calls).toEqual([]);
        await shoot(opened.tab, `trash-${state}-light-1440`);
        if (state === "failed") {
          await opened.tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
          await opened.tab.getByText(trashFixture().entries[0]!.name, { exact: true }).waitFor();
          expect(calls).toHaveLength(1);
        }
        expect(opened.errors).toEqual([]);
      } finally {
        await opened.context.close();
      }
    }
  }, 120_000);

  test("deleted bases use their deletion stamp and restoration opens the base", async () => {
    const page = trashFixture(true);
    let calls: Call[] = [];
    const { context, tab, errors } = await openV2(wide, BASES, async (tab) => {
      calls = await serve(tab, page);
    });
    try {
      const entry = page.entries[0]!;
      await row(tab, entry.name)
        .getByRole("button", { name: /^Wiederherstellen:/ })
        .click();
      await row(tab, entry.name).waitFor({ state: "detached" });
      expect(calls.find((call) => call.method === "POST")?.body).toEqual(entry.version);
      expect(await tab.getByRole("link", { name: "Öffnen", exact: true }).getAttribute("href")).toBe(`/app/grids/${entry.id}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the question before a base goes for good says that its service accounts end", async () => {
    for (const view of [wide, phone])
      for (const [language, more, item, says] of [
        [
          "de",
          "Weitere Aktionen",
          "Endgültig löschen",
          "Ihre Dienstkonten enden mit ihr, deshalb gelten deren API-Schlüssel nirgends mehr.",
        ],
        ["en", "More actions", "Delete permanently", "Its service accounts end with it, so their API keys stop working everywhere."],
      ] as const) {
        const { context, tab, errors } = await openV2(view, `${BASES}?lang=${language}`, async (tab) => {
          await serve(tab, trashFixture(true));
        });
        try {
          await tab.getByRole("button", { name: `${more}: ${trashFixture(true).entries[0]!.name}`, exact: true }).click();
          await tab.getByRole("menuitem", { name: item, exact: true }).click();
          const question = tab.getByRole("alertdialog");
          expect(await question.innerText()).toContain(says);
          await shoot(tab, `trash-purge-accounts-${language}-${view.name}`);
          expect(await axeViolations(tab, '[role="alertdialog"]')).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  }, 60_000);

  test("a started base purge is visible, cannot be restored and continues with the same deletion stamp", async () => {
    const page = trashFixture(true);
    const entry = page.entries[0]!;
    let first = true;
    let calls: Call[] = [];
    const { context, tab, errors } = await openV2(wide, BASES, async (tab) => {
      calls = await serve(tab, page, (call) => {
        if (call.method !== "DELETE" || !first) return;
        first = false;
        page.entries[0] = { ...entry, purgeStarted: true, restore: false };
        return { status: 409, json: { code: "PURGE_PENDING", message: "Continue purge" } };
      });
    });
    try {
      const dialog = await purge(tab, entry.name, true);
      expect(await dialog.innerText()).toContain("alle ihre Datensätze, Sicherungen und Generationen");
      await dialog.getByRole("button", { name: "Endgültig löschen", exact: true }).click();
      await row(tab, entry.name).getByText("Das Löschen wurde begonnen", { exact: false }).waitFor();
      expect(
        await row(tab, entry.name)
          .getByRole("button", { name: /^Wiederherstellen:/ })
          .count(),
      ).toBe(0);
      await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      await row(tab, entry.name).waitFor({ state: "detached" });
      const writes = calls.filter((call) => call.method === "DELETE");
      expect(writes).toHaveLength(2);
      expect(writes[0]).toEqual(writes[1]);
      expect(writes[0]?.query).toBe(`?deletionId=${"deletionId" in entry.version ? entry.version.deletionId : ""}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a cursor remains in the URL and read retry shows a bounded loading state until the page arrives", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let query = "";
    const { context, tab, errors } = await openV2(phone, `${RECORDS}?failed&table=kunden&after=opaque`, async (tab) => {
      await tab.route(`${origin}/api/grids/trash/**`, async (route) => {
        query = new URL(route.request().url()).search;
        await gate;
        await route.fulfill({ json: rawTrashFixture(trashFixture()) });
      });
    });
    try {
      await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      await tab.locator('[data-k2-part="Loading"]').waitFor();
      expect(new URL(tab.url()).searchParams.get("after")).toBe("opaque");
      release?.();
      await tab.getByText(trashFixture().entries[0]!.name, { exact: true }).waitFor();
      expect(new URLSearchParams(query).get("after")).toBe("opaque");
      expect(new URLSearchParams(query).get("limit")).toBe("100");
      expect(await tab.getByRole("link", { name: "Erste Seite", exact: true }).getAttribute("href")).toBe(`${RECORDS}?table=kunden`);
      expect(errors).toEqual([]);
    } finally {
      release?.();
      await context.close();
    }
  }, 60_000);
});
