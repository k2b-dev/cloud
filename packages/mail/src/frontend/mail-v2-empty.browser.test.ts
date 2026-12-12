import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// Mail's empty list in the browser: the list column holds one spot illustration of the place at 160 × 120, never
// stretched, with its title and sentence; on the phone the new message stays the floating button's alone (one main
// action per screen). The fixture's `?inbox=empty` empties the list of any folder, search or failure.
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

const open = async (query: string, viewport: { width: number; height: number }) => {
  const page = await mailV2Page(browser, server, { viewport });
  const errors = pageErrors(page);
  await page.goto(`${server.url}${MAIL_V2_PATH}${query}`);
  await waitForMailV2(page);
  await settled(page);
  return { page, errors };
};
/** The empty state of the list column: its picture's motif and box, the title, and the box of the list column. */
const state = (page: Page) =>
  page.evaluate(() => {
    const ill = document.querySelector<SVGSVGElement>('[data-k2-part="Pane"] [data-k2-part="Illustration"]');
    const pane = ill?.closest<HTMLElement>('[data-k2-part="Pane"]');
    const box = ill?.getBoundingClientRect();
    const column = pane?.getBoundingClientRect();
    const way = ill?.parentElement?.querySelector<HTMLElement>(".k2-state-ways .k2-btn");
    return {
      motif: ill?.dataset.name ?? null,
      size: box ? [Math.round(box.width), Math.round(box.height)] : null,
      // centred across the column
      centred: box && column ? Math.abs(box.left + box.width / 2 - (column.left + column.width / 2)) <= 1 : false,
      title: ill?.parentElement?.querySelector("h2, .k2-state-text")?.textContent ?? null,
      way: way && getComputedStyle(way).display !== "none" ? way.textContent : null,
      fab: [...document.querySelectorAll<HTMLElement>(".k2-fab")].some((fab) => fab.getBoundingClientRect().width > 0),
    };
  });

describe("Mail's empty list", () => {
  test("an inbox emptied today says all is done, once, with the inbox picture at 1:1 and the new message, which on the phone floats alone", async () => {
    const desktop = await open("?folder=Inbox1&inbox=empty", { width: 1440, height: 900 });
    try {
      expect(await state(desktop.page)).toEqual({
        motif: "inbox",
        size: [160, 120],
        centred: true,
        title: "Alles erledigt",
        way: "Neue Nachricht",
        fab: false,
      });
      // mail v3, V7: said once, in its place; no figure over the list and no reader place beside it
      expect(await desktop.page.getByText("Heute 12 erledigt, 5 davon automatisch.").count()).toBe(1);
      expect(await desktop.page.locator(".mhero").count()).toBe(0);
      expect(await desktop.page.getByText("Nichts ausgewählt").count()).toBe(0);
      expect(desktop.errors).toEqual([]);
    } finally {
      await desktop.page.close();
    }
    const phone = await open("?folder=Inbox1&inbox=empty", { width: 390, height: 844 });
    try {
      expect(await state(phone.page)).toEqual({
        motif: "inbox",
        size: [160, 120],
        centred: true,
        title: "Alles erledigt",
        way: null,
        fab: true,
      });
      expect(phone.errors).toEqual([]);
    } finally {
      await phone.page.close();
    }
  }, 60_000);

  test("a folder, a search and a failed load each show their own picture", async () => {
    for (const [query, motif, title] of [
      // without a folder the list is all mail of the mailbox, not its inbox
      ["?inbox=empty", "inbox", "Alles erledigt"],
      ["?folder=Sent1&inbox=empty", "folder", "Dieser Ordner ist leer"],
      ["?q=Angebot%202027&inbox=empty", "search", "Nichts gefunden für „Angebot 2027“"],
      ["?listError=load_failed&inbox=empty", "error", "Konnte nicht geladen werden"],
    ] as const) {
      const { page, errors } = await open(query, { width: 1440, height: 900 });
      try {
        const shown = await state(page);
        expect({ motif: shown.motif, size: shown.size, title: shown.title }).toEqual({ motif, size: [160, 120], title });
        if (motif === "folder" || motif === "search")
          expect(await page.locator(`[data-k2-part="Empty"]:has([data-name="${motif}"])`).textContent()).toBe(title);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);
});
