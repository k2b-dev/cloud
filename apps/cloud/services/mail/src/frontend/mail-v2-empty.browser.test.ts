import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// Mail's empty list in the browser: the list column holds one spot illustration of the place at 160 × 120, never
// stretched, with its one sentence and no title; on the phone the new message stays the floating button's alone (one main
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
/** The empty state of the list column: its picture's motif and box, its sentence, and the box of the list column. */
const state = (page: Page) =>
  page.evaluate(() => {
    const ill = document.querySelector<SVGSVGElement>('[data-k2-part="Pane"] [data-k2-part="Illustration"]');
    const pane = ill?.closest<HTMLElement>('[data-k2-part="Pane"]');
    const box = ill?.getBoundingClientRect();
    const column = pane?.getBoundingClientRect();
    const way = ill?.parentElement?.querySelector<HTMLAnchorElement>("a[href]");
    return {
      motif: ill?.dataset.name ?? null,
      size: box ? [Math.round(box.width), Math.round(box.height)] : null,
      // centred across the column
      centred: box && column ? Math.abs(box.left + box.width / 2 - (column.left + column.width / 2)) <= 1 : false,
      sentence: ill?.parentElement?.querySelector(".k2-state-text")?.textContent ?? null,
      titles: ill?.parentElement?.querySelectorAll("h1, h2, h3, h4").length ?? null,
      way: way?.getBoundingClientRect().width ? way.textContent : null,
      fab: [...document.querySelectorAll<HTMLElement>(".k2-fab")].some((fab) => fab.getBoundingClientRect().width > 0),
    };
  });

describe("Mail's empty list", () => {
  test("an inbox emptied today shows its progress once and leaves the compose action to the floating button on phones", async () => {
    const desktop = await open("?folder=Inbox1&inbox=empty", { width: 1440, height: 900 });
    try {
      expect(await state(desktop.page)).toEqual({
        motif: "done",
        size: [160, 120],
        centred: true,
        sentence: "Heute 12 erledigt, 5 davon automatisch. Du kannst eine neue Nachricht schreiben.",
        titles: 0,
        way: "eine neue Nachricht schreiben",
        fab: false,
      });
      // mail v3, V7: said once, in its place; no figure over the list and no reader place beside it
      expect(await desktop.page.getByText("Heute 12 erledigt, 5 davon automatisch.").count()).toBe(1);
      expect(await desktop.page.locator(".mhero").count()).toBe(0);
      expect(await desktop.page.getByText("Nichts ausgewählt").count()).toBe(0);
      const link = desktop.page.getByRole("link", { name: "eine neue Nachricht schreiben", exact: true });
      expect(await link.getAttribute("href")).toBe("/app/mail/compose?mailbox=Box001&autostart=1");
      await link.focus();
      expect(await link.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(desktop.errors).toEqual([]);
    } finally {
      await desktop.page.close();
    }
    const phone = await open("?folder=Inbox1&inbox=empty", { width: 390, height: 844 });
    try {
      expect(await state(phone.page)).toEqual({
        motif: "done",
        size: [160, 120],
        centred: true,
        sentence: "Heute 12 erledigt, 5 davon automatisch.",
        titles: 0,
        way: null,
        fab: true,
      });
      await phone.page.getByText("Heute 12 erledigt, 5 davon automatisch.", { exact: true }).waitFor();
      await phone.page.setViewportSize({ width: 1440, height: 900 });
      await phone.page.getByRole("link", { name: "eine neue Nachricht schreiben" }).waitFor();
      expect((await state(phone.page)).fab).toBe(false);
      await phone.page.setViewportSize({ width: 390, height: 844 });
      await phone.page.getByText("Heute 12 erledigt, 5 davon automatisch.", { exact: true }).waitFor();
      expect((await state(phone.page)).way).toBeNull();
      expect(phone.errors).toEqual([]);
    } finally {
      await phone.page.close();
    }
  }, 60_000);

  for (const width of [390, 1440])
    test(`an English read-only inbox at ${width} shows progress without a compose action`, async () => {
      const { page, errors } = await open("?folder=Inbox1&inbox=empty&locale=en&reader=1", { width, height: 844 });
      try {
        expect(await state(page)).toMatchObject({
          sentence: "12 done today, 5 of them automatically.",
          titles: 0,
          motif: "done",
          way: null,
          fab: false,
        });
        await page.getByText("12 done today, 5 of them automatically.", { exact: true }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a folder, a search, the Outbox and a failed load each show their own picture and no figure of 0", async () => {
    const shots = process.env.MAIL_V2_SHOTS;
    for (const [name, query, motif, sentence] of [
      // without a folder the list is all mail of the mailbox, not its inbox
      ["all", "?inbox=empty", "done", "Heute 12 erledigt, 5 davon automatisch. Du kannst eine neue Nachricht schreiben."],
      ["folder", "?folder=Sent1&inbox=empty", "folder", "Nachrichten, die du sendest, erscheinen hier."],
      ["search", "?q=Angebot%202027&inbox=empty", "search", "Keine Treffer für „Angebot 2027“. Du kannst die Suche leeren."],
      [
        "outbox",
        "?scheduled=1&empty=1",
        "calendar",
        "Nachrichten erscheinen hier nach ihrer Widerrufsfrist, bis sie gesendet werden, auch bei einem späteren Versandtermin.",
      ],
      ["failed", "?listError=load_failed&inbox=empty", "error", "Die Unterhaltungen konnten nicht geladen werden. Erneut versuchen"],
    ] as const) {
      const { page, errors } = await open(query, { width: 1440, height: 900 });
      try {
        const shown = await state(page);
        expect({ motif: shown.motif, size: shown.size, sentence: shown.sentence, titles: shown.titles, centred: shown.centred }).toEqual({
          motif,
          size: [160, 120],
          sentence,
          titles: 0,
          centred: true,
        });
        // the place says that it is empty; no head above it counts to 0
        expect(await page.locator(".msearch, [data-k2-part='StatusRow']").count()).toBe(0);
        expect(await page.getByText(/^0 (Treffer|Nachrichten)/).count()).toBe(0);
        expect(errors).toEqual([]);
        if (shots)
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            await settled(page);
            await page.screenshot({ path: `${shots}/mail-empty-${name}-${width}.png` });
          }
      } finally {
        await page.close();
      }
    }
  }, 120_000);
});
