import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// The action works and only the reload of the view after it fails: the notice says that, never that the action failed,
// and its "Erneut versuchen" reloads the view without repeating the action.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

let server: Awaited<ReturnType<typeof startMailV2Server>>;
let browser: Browser;
beforeAll(async () => {
  server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW) });
  browser = await launchBrowser();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

/** Every write succeeds and every reload of the view fails; the counts say what the page asked for. */
const open = async (query: string) => {
  const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  const asked = { writes: 0, reloads: 0 };
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await waitForMailV2(page);
  await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (/\/workspace-(route|list|detail)/.test(path)) {
      asked.reloads += 1;
      return route.fulfill({ status: 503, json: { message: "Unavailable" } });
    }
    const json = /\/conversations\/assign$/.test(path)
      ? { results: [{ conversationId: "Demo02", status: "ok" }] }
      : /\/conversations\/completion$/.test(path)
        ? { results: [{ conversationId: "Demo01", status: "ok", workStatus: "done", revision: 2 }] }
        : /\/collaboration$/.test(path)
          ? { snoozedUntil: "2026-12-10T08:00:00.000Z", revision: 2 }
          : /\/merge$/.test(path)
            ? {}
            : /\/split$/.test(path)
              ? { created: { id: "DemoNew" } }
              : /\/actions$/.test(path)
                ? { commands: [] }
                : null;
    if (request.method() === "GET" || !json) return route.fallback();
    asked.writes += 1;
    return route.fulfill({ json });
  });
  return { page, errors, asked };
};

// a closing notice is still in the DOM while it fades
const toasts = (page: Page) => page.locator("[data-k2b-toast-container] .k2b-toast:not([data-closing])");
const rowMenu = async (page: Page, sender: string, item: string) => {
  await page.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]', { hasText: sender }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
};
const readerMenu = async (page: Page, item: string) => {
  await page.locator('[data-k2-part="Pane"][data-detail]').getByRole("button", { name: "Weitere Aktionen" }).first().click();
  await page.getByRole("menuitem", { name: "Unterhaltung" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

const stale = "Das Postfach konnte noch nicht aktualisiert werden.";
const cases: { action: string; query: string; title: string; said: string; run: (page: Page) => Promise<void> }[] = [
  {
    action: "Done",
    query: "?folder=Inbox1",
    title: "Postfach nicht aktualisiert",
    said: stale,
    run: (page) => rowMenu(page, "Holzwerk Brandt", "Als erledigt markieren"),
  },
  {
    action: "Assign to me",
    query: "?folder=Inbox1&team=1",
    title: "Zuweisung gespeichert, Aktualisierung fehlgeschlagen",
    said: stale,
    run: (page) => rowMenu(page, "Jonas Hartwig", "Mir zuweisen"),
  },
  {
    action: "Later from the selection",
    query: "?folder=Inbox1",
    title: "Postfach nicht aktualisiert",
    said: stale,
    run: async (page) => {
      await page.locator('[data-k2-part="Row"] a', { hasText: "Holzwerk Brandt" }).first().focus();
      await page.keyboard.press(" ");
      await page
        .locator('[data-k2-part="StatusRow"]')
        .getByRole("button", { name: /^Später: Morgen/ })
        .click();
    },
  },
  {
    action: "Merge",
    query: "?conversation=Demo01",
    title: "Unterhaltungen zusammengeführt, Aktualisierung fehlgeschlagen",
    said: "Die zusammengeführte Unterhaltung konnte noch nicht geöffnet werden.",
    run: async (page) => {
      await readerMenu(page, "Mit einer anderen Unterhaltung zusammenführen");
      await page.getByRole("option").first().click();
      await page.getByRole("button", { name: "Unterhaltungen zusammenführen", exact: true }).click();
    },
  },
  {
    action: "Split",
    query: "?conversation=Demo01",
    title: "Unterhaltung erstellt, Aktualisierung fehlgeschlagen",
    said: "Die neue Unterhaltung konnte noch nicht geöffnet werden.",
    run: async (page) => {
      await readerMenu(page, "Neueste Nachricht abtrennen");
      await page.getByRole("button", { name: "Unterhaltung erstellen", exact: true }).click();
    },
  },
];

describe("Mail v2 when only the reload after an action fails", () => {
  for (const { action, query, title, said, run } of cases)
    test(`${action} says that the view was not refreshed and reloads only the view`, async () => {
      const { page, errors, asked } = await open(query);
      try {
        await run(page);
        const notice = toasts(page).filter({ hasText: title });
        await notice.waitFor();
        expect(await notice.textContent()).toContain(said);
        expect(
          await toasts(page)
            .filter({ hasText: /konnten? nicht (zugewiesen|geändert|verschoben)/ })
            .count(),
        ).toBe(0);
        const before = { ...asked };
        expect(before.writes).toBe(1);
        const reload = page.waitForResponse((response) => /\/workspace-/.test(response.url()));
        await notice.getByRole("button", { name: "Erneut versuchen" }).click();
        await reload;
        await notice.waitFor();
        expect(asked.writes).toBe(1);
        expect(asked.reloads).toBeGreaterThan(before.reloads);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  // These go through the action queue, whose notice names no failure of the action and offers nothing to repeat.
  for (const item of ["Archivieren", "In Papierkorb verschieben", "Als ungelesen markieren"])
    test(`${item} says that the mailbox was not refreshed`, async () => {
      const { page, errors, asked } = await open("?folder=Inbox1");
      try {
        await rowMenu(page, "Holzwerk Brandt", item);
        const notice = toasts(page).filter({ hasText: "Das Postfach konnte noch nicht aktualisiert werden." });
        await notice.first().waitFor();
        expect(await notice.first().getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
        expect(
          await toasts(page)
            .filter({ hasText: /konnten? nicht (zugewiesen|geändert|verschoben)/ })
            .count(),
        ).toBe(0);
        expect(asked.writes).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
});
