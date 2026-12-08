import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { mailSharedDraftMessages } from "../lib/draft-document-client";
import { summaryState } from "./_components/mail-summary-fixtures";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// Mail's mailbox on the @k2b/ui v2: the real island and controller with the mockup's data. The boxes of its
// parts are the numbers measured in the approved mockup (mail.html, the same frame as the Fibel screen tests), and
// the behaviour is v1's: rows open in place, Escape returns to the row, a live mail keeps the focus and the scroll.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

const mockup: Record<number, Record<string, [selector: string, box: string]>> = {
  1440: {
    head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "250,1 1125x56"],
    status: ['[data-k2-part="StatusRow"]', "250,125 432x52"],
    row: ['[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]', "250,177 432x73"],
    hero: ['[data-k2-part="Pane"]:not([data-detail]) > [data-slot="head"] .mhero', "250,57 432x68"],
    // the reader head is `RecordHead` (its measures since #5517; it scrolls away with the thread, cloud-dev/mail-composer-v4 v2)
    readerHead: ['[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]', "683,57 692x195"],
    // "Kurz gesagt" as the band of cloud-dev/mail-composer-v4 v2: right under the reader's head, its whole width
    brief: ['[data-k2-part="Pane"][data-detail] .brief', "683,252 692x100"],
    listGrip: ['[data-k2-part="Pane.Split"] .k2-grip', "677,460 11x20"],
  },
  390: {
    head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "0,0 390x44"],
    status: ['[data-k2-part="StatusRow"]', "0,108 390x52"],
    row: ['[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]', "0,160 390x73"],
  },
};

/** Pins only the page's Date to the server's frozen instant, so SSR and hydration name the same day (timers run). */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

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

/**
 * What `measureV2Layout` finds on the workspace, without one rule the mailbox's port leaves on purpose: the first lines
 * of the list and the reader need not meet across the seam. The approved mockup (cloud-dev/m-mail-v2 v2) gives the list
 * its figure and the reader its taller head with facts, so their lines stand at different heights there too.
 */
const layoutProblems = async (page: Page) =>
  (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems.filter((problem) => !problem.includes("meet across the seam"));

/** The errors each page threw from its start; `pageErrors` collects only from the call on, so `open` keeps its list. */
const errorsOf = new WeakMap<Page, string[]>();
const open = async (path: string, width = 1440, height = width < 768 ? 844 : 900): Promise<Page> => {
  const page = await mailV2Page(browser, server, { viewport: { width, height } });
  errorsOf.set(page, pageErrors(page));
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await page.goto(`${server.url}${path}`);
  await waitForMailV2(page);
  return page;
};
/**
 * A row of the list (the reader's message heads are rows too): a conversation in the windowed list, or an entry of a list
 * that draws its own (Drafts, Scheduled, Events).
 */
const row = (page: Page, sender: string) =>
  page.locator('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"], [data-k2-part="List"] > [data-k2-part="Row"]', {
    hasText: sender,
  });
/** The row's own link that opens its conversation; it takes the focus. */
const rowLink = (page: Page, sender: string) => row(page, sender).locator(":scope > a[href]");
/** The text of the row that holds the focus. */
const focusedRow = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-k2-part="Row"]')?.textContent ?? "");

describe("Mail on the v2", () => {
  for (const [width, path] of [
    [1440, `${MAIL_V2_PATH}?conversation=Demo01`],
    [390, MAIL_V2_PATH],
  ] as const)
    test(`keeps the mockup at ${width} px`, async () => {
      const page = await open(path, width);
      try {
        await settled(page);
        expect(await layoutProblems(page)).toEqual([]);
        const boxes = await page.evaluate((parts) => {
          const ws = document.querySelector("[data-k2-workspace]")!.getBoundingClientRect();
          return Object.fromEntries(
            Object.entries(parts).map(([part, [selector]]) => {
              const box = document.querySelector(selector)?.getBoundingClientRect();
              return [part, box ? `${box.left - ws.left},${box.top - ws.top} ${box.width}x${box.height}` : "missing"];
            }),
          );
        }, mockup[width]!);
        expect(boxes).toEqual(Object.fromEntries(Object.entries(mockup[width]!).map(([part, [, box]]) => [part, box])));
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a message an organization's rule blocked says so and offers no attachment to open", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&quarantined=1`);
    try {
      const notice = page.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor({ state: "visible" });
      expect(await notice.textContent()).toContain("In Mail blockiert");
      expect(await notice.textContent()).toContain("Links und Anhänge sind hier deaktiviert");
      expect(await page.locator('a[href*="/attachments/"]').count()).toBe(0);
      expect(await page.getByText("Angebot-4471.pdf").count()).toBe(0);
    } finally {
      await page.close();
    }
    // the same conversation without the rule keeps its attachments
    const clear = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      expect(await clear.locator('a[href*="/attachments/"]').count()).toBeGreaterThan(0);
    } finally {
      await clear.close();
    }
  }, 60_000);

  test("a message just sent counts down its undo at its place, and Undo cancels the send back into its draft", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&delivery=undo`);
    try {
      const cancelled: unknown[] = [];
      await page.route("**/api/mail/mailboxes/Box001/scheduled-sends/*/cancel", async (route) => {
        cancelled.push(route.request().postDataJSON());
        await route.fulfill({ json: { draftId: "DrfSent", state: "cancelled" } });
      });
      const notice = page.locator('[data-k2-part="Notice"]', { hasText: "gesendet" });
      await notice.waitFor({ state: "visible" });
      // the reader's newest message is the answer; its undo stands between its head and its text
      expect(await notice.textContent()).toMatch(/Wird in \d+ s gesendet/);
      const undo = notice.getByRole("button", { name: "Rückgängig" });
      await undo.focus();
      const before = await notice.textContent();
      await page.waitForFunction((text) => document.querySelector('[data-k2-part="Notice"]')?.textContent !== text, before);
      // the seconds tick in place: the button keeps the focus
      expect(await undo.evaluate((button) => button === document.activeElement)).toBe(true);
      await undo.click();
      await page.getByText("Senden rückgängig gemacht.").waitFor({ state: "visible" });
      expect(cancelled).toEqual([{ disposition: "draft" }]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a send only some recipients got names both and asks before a draft for everyone", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&delivery=partial`);
    try {
      const recovered: unknown[] = [];
      await page.route("**/api/mail/mailboxes/Box001/scheduled-sends/*/recovery-draft", async (route) => {
        recovered.push(route.request().postDataJSON());
        await route.fulfill({ status: 500, json: { error: { code: "FIXTURE", message: "Nicht im Test" } } });
      });
      const notice = page.locator('[data-k2-part="Notice"][data-tone="warn"]', { hasText: "Teilweise gesendet" });
      await notice.waitFor({ state: "visible" });
      expect(await notice.textContent()).toContain("Vom Server angenommen: einkauf@holzwerk-brandt.example.");
      expect(await notice.textContent()).toContain("Nicht angenommen: lager@holzwerk-brandt.example.");
      // everyone again could send twice: it asks first, and No sends nothing
      await notice.getByRole("button", { name: "Alle Empfänger erneut prüfen..." }).click();
      const ask = page.getByRole("alertdialog", { name: "Erneut einen Entwurf für alle Empfänger erstellen?" });
      await ask.waitFor({ state: "visible" });
      await ask.getByRole("button", { name: "Abbrechen" }).click();
      await ask.waitFor({ state: "hidden" });
      expect(recovered).toEqual([]);
      await Promise.all([
        page.waitForResponse("**/scheduled-sends/*/recovery-draft"),
        notice.getByRole("button", { name: "Übrige Empfänger prüfen" }).click(),
      ]);
      expect(recovered).toHaveLength(1);
      expect(recovered[0]).toMatchObject({ recipientMode: "remaining", includeAttachments: true });
    } finally {
      await page.close();
    }
  }, 60_000);

  // One page per test: a whole Mail page boots in about 2 s in WebKit, so two in one test left no room in its 5 s (#5595).
  test("a failed list says what failed in words and offers to try again", async () => {
    const failed = await open(`${MAIL_V2_PATH}?listError=load_failed`);
    try {
      const notice = failed.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor({ state: "visible" });
      expect(await notice.textContent()).toContain("Versuche es gleich noch einmal.");
      expect(await notice.textContent()).not.toContain("load_failed");
      expect(await notice.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
    } finally {
      await failed.close();
    }
  });

  test("a search that is not valid says so in words and offers to clear it", async () => {
    const invalid = await open(`${MAIL_V2_PATH}?listError=invalid_search&q=from%3A`);
    try {
      const notice = invalid.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor({ state: "visible" });
      expect(await notice.textContent()).toContain("Die Suche in diesem Link ist ungültig.");
      expect(await invalid.getByText("invalid_search").count()).toBe(0);
      const clear = notice.getByRole("link", { name: "Suche zurücksetzen" });
      expect(await clear.getAttribute("href")).not.toContain("q=");
      expect(await invalid.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
    } finally {
      await invalid.close();
    }
  });

  test("a row opens its conversation in place, and Escape returns to the row", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      await row(page, "Holzwerk Brandt").click();
      await page.waitForURL(/conversation=Demo01/);
      await page
        .locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]')
        .getByText("Angebot Eichenplatten – Liefertermin")
        .waitFor();
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(await row(page, "Holzwerk Brandt").getAttribute("aria-current")).toBe("true");
      await page.locator("body").press("Escape");
      await page.waitForURL((url) => !url.searchParams.has("conversation"));
      expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
      expect(await focusedRow(page)).toContain("Holzwerk Brandt");
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the keyboard opens a row: Tab reaches it, Enter opens it in place", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await rowLink(page, "Jonas Hartwig").focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(/conversation=Demo02/);
      expect(await row(page, "Jonas Hartwig").getAttribute("aria-current")).toBe("true");
    } finally {
      await page.close();
    }
  }, 60_000);

  // As in v1's mail shell: each mailbox's list keeps its own place in history (the list's `scrollKey`), in place.
  test("back and forward bring each mailbox's list back where it was", async () => {
    const page = await open(MAIL_V2_PATH, 1440, 560);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const list = page.locator('[data-k2-part="Pane"] > .k2-scroll:has([data-k2-part="VirtualList"])');
      const position = () => list.evaluate((element) => element.scrollTop);
      const scrollTo = async (y: number) => {
        await list.evaluate((element, y) => {
          element.scrollTop = y;
        }, y);
        await settled(page);
        expect(await position(), "the list really scrolls").toBe(y);
      };
      await scrollTo(120);
      await page.locator('[data-k2-part="Nav.Item"][href="/app/mail/Box002"]').click();
      await page.waitForURL(/\/app\/mail\/Box002$/);
      await settled(page);
      expect(await position(), "another mailbox starts at its list's top").toBe(0);
      await scrollTo(60);
      await page.goBack();
      await page.waitForURL(/\/app\/mail\/Box001$/);
      await settled(page);
      expect(await position(), "Back restores the first mailbox's place").toBe(120);
      await page.goForward();
      await page.waitForURL(/\/app\/mail\/Box002$/);
      await settled(page);
      expect(await position(), "Forward restores the second mailbox's place").toBe(60);
      // a mailbox chosen again is a new visit: it starts at the top, though Back and Forward keep its older places
      await page.locator('[data-k2-part="Nav.Item"][href="/app/mail/Box001"]').click();
      await page.waitForURL(/\/app\/mail\/Box001$/);
      await settled(page);
      expect(await position(), "the first mailbox, chosen again, starts at its top").toBe(0);
      await page.locator('[data-k2-part="Nav.Item"][href="/app/mail/Box002"]').click();
      await page.waitForURL(/\/app\/mail\/Box002$/);
      await settled(page);
      expect(await position(), "the second mailbox, chosen again, starts at its top").toBe(0);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("on the phone the reader's way back names the list and returns to its row", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      // The way back is named by the list's title, which the server sends.
      const back = page.locator('[data-k2-part="Pane"][data-detail]').getByRole("link", { name: "Alle E-Mails", exact: true });
      await back.waitFor();
      await back.click();
      await page.waitForURL((url) => !url.searchParams.has("conversation"));
      await row(page, "Holzwerk Brandt").waitFor();
      expect(await focusedRow(page)).toContain("Holzwerk Brandt");
    } finally {
      await page.close();
    }
  }, 60_000);

  // Every head action stays on the phone now (#4373): beside them, their words folded to symbols, the subject keeps its
  // words (it wraps instead of being cut) and nothing in the head runs out of it. At 390 the reader's six symbol
  // controls still leave the subject about 86 px; the bar fold (#4392) moves the overflow into "⋯" and makes this green.
  test.todo("on the phone the reader's head keeps its subject whole beside its actions, and nothing runs out of it (#4392)", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] > [data-slot="head"] > .k2-bar');
      await head.waitFor();
      const measured = await head.evaluate((bar) => {
        const start = bar.querySelector(":scope > .k2-bar-start")!;
        const title = start.querySelector<HTMLElement>(".k2-text, h1, h2") ?? (start as HTMLElement);
        const end = bar.querySelector(":scope > .k2-bar-end")!.getBoundingClientRect();
        const box = bar.getBoundingClientRect();
        return {
          cut: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1,
          endInside: end.right <= box.right + 0.5 && end.left >= box.left - 0.5,
          overflow: bar.scrollWidth > bar.clientWidth + 1,
        };
      });
      expect(measured).toEqual({ cut: false, endInside: true, overflow: false });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("in a selection each row has its box, which shows and changes what is selected", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const status = page.locator('[data-k2-part="StatusRow"]');
      await status.getByRole("checkbox").click();
      await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
      const boxes = page.locator('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]').getByRole("checkbox");
      const count = await boxes.count();
      expect(count).toBeGreaterThan(1);
      for (let index = 0; index < count; index += 1) expect(await boxes.nth(index).isChecked()).toBe(true);
      await boxes.first().click();
      expect(await boxes.first().isChecked()).toBe(false);
      expect(await status.textContent()).toContain(`${count - 1}`);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // A right click and Shift+F10 on a row offer v1's row menu (mailConversationRowMenuItems); a deed acts on that row's
  // conversation and leaves the list where it is.
  test("a row's right click and Shift+F10 offer the conversation's menu, and a deed acts on that row without opening it", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      // the writing part keeps its heading, as in the reader's "…"
      await page.getByRole("menu").getByRole("group", { name: "Schreiben" }).getByRole("menuitem", { name: "Antworten" }).waitFor();
      await page.getByRole("menuitem", { name: "Tags verwalten" }).waitFor();
      // the deed reaches the server for this row's conversation
      const acted = page.waitForRequest(
        (request) =>
          request.method() === "POST" && new URL(request.url()).pathname.endsWith("/mailboxes/Box001/conversations/Demo01/actions"),
      );
      await page.getByRole("menuitem", { name: /^Als (un)?gelesen markieren$/ }).click();
      await acted;
      expect(new URL(page.url()).searchParams.has("conversation")).toBe(false);
      expect(errorsOf.get(page)).toEqual([]);
      // the same menu from the keyboard, for another row: Shift+F10 on its link. Safari (WebKit) fires no context menu
      // event for Shift+F10, a key macOS does not know (as the ui's own menu test says); there the row's "…" is the
      // way with the keys, which comes with the Row's end (see the PR).
      if (browserName === "webkit") return;
      await rowLink(page, "Jonas Hartwig").focus();
      await page.keyboard.press("Shift+F10");
      await page.getByRole("menuitem", { name: "Antworten" }).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  // On the phone the row's menu is a sheet from the bottom, as every menu is there (@k2b/ui Menu.Context).
  test("on the phone a long press on a row opens the conversation's menu as a sheet", async () => {
    const page = await open(MAIL_V2_PATH, 390);
    try {
      const target = row(page, "Holzwerk Brandt");
      await settled(page);
      const at = await target.boundingBox();
      if (!at) throw new Error("no row");
      // a finger held on the row, as core's long press reads it (Playwright drives touch in WebKit only as a tap)
      const finger = (type: string) =>
        target.evaluate(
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
          { type, x: at.x + at.width / 2, y: at.y + at.height / 2 },
        );
      await finger("pointerdown");
      await page.getByRole("menuitem", { name: "Antworten" }).waitFor();
      await finger("pointerup");
      const sheet = page.getByRole("menu");
      expect(await sheet.getAttribute("data-presentation")).toBe("sheet");
      await page.waitForFunction(() => {
        const box = document.querySelector('[role="menu"]')?.getBoundingClientRect();
        return box && Math.round(window.innerHeight - box.bottom) === 0;
      });
      // headed like every row's sheet: the subject over whom it is from, the menu's name for a screen reader the same
      expect(await sheet.getAttribute("aria-label")).toBe("Angebot Eichenplatten – Liefertermin: Holzwerk Brandt");
      expect(await sheet.locator(".k2-mhead > *").allTextContents()).toEqual(["Angebot Eichenplatten – Liefertermin", "Holzwerk Brandt"]);
      if (process.env.MAIL_V2_SCREENSHOTS)
        await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/row-menu-sheet-light-390.png` });
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.has("conversation")).toBe(false);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // "Als Text kopieren": a row's menu copies its whole conversation, oldest first; a message's "…" copies that message.
  test("Copy as text puts a conversation or one message on the clipboard as plain text, with their header lines", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      // the clipboard records what is written, as the browser would hand it on
      await page.evaluate(() => {
        const copied: string[] = [];
        Object.assign(window, { copied });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            write: async (items: ClipboardItem[]) => {
              for (const item of items) copied.push(await (await item.getType("text/plain")).text());
            },
            writeText: async (text: string) => void copied.push(text),
          },
        });
      });
      const copied = () => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
      const toastSaid = (words: string) => page.locator("[data-k2b-toast-container] .k2b-toast", { hasText: words });

      const asked = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/workspace-detail/Demo01"));
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      // the rare parts open beside the menu: copying is under "Weitere"
      await page.getByRole("menuitem", { name: "Weitere", exact: true }).click();
      await page.getByRole("menuitem", { name: "Als Text kopieren" }).click();
      await asked;
      await toastSaid("Kopiert").waitFor();
      const [conversation] = await copied();
      const parts = conversation!.split("\n\n----------------------------------------\n\n");
      expect(parts).toHaveLength(3);
      expect(parts[0]).toStartWith(
        "Von: Holzwerk Brandt <einkauf@holzwerk-brandt.example>\nAn: Kontakt <kontakt@solberg-kramer.example>\nDatum: ",
      );
      expect(parts[0]).toContain("Betreff: Angebot Eichenplatten – Liefertermin");
      expect(parts[0]).toContain("wir brauchen 14 Eichenplatten");
      expect(parts[2]).toContain("die 14 Platten können wir in KW 49 liefern");
      expect(new URL(page.url()).searchParams.has("conversation")).toBe(false);

      // one message, from its "…" in the reader
      await rowLink(page, "Holzwerk Brandt").click();
      await page.getByRole("button", { name: "Nachrichtenaktionen" }).first().click();
      await page.getByRole("menuitem", { name: "Als Text kopieren" }).click();
      await page.waitForFunction(() => (window as unknown as { copied: string[] }).copied.length === 2);
      const single = (await copied())[1]!;
      expect(single).toStartWith("Von: Holzwerk Brandt <einkauf@holzwerk-brandt.example>");
      expect(single).not.toContain("----------------------------------------");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // A failed copy says so where the person looks.
  test("a copy that fails shows an error", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.route("**/workspace-detail/Demo01**", (route) => route.fulfill({ status: 500, json: { error: "invented" } }));
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      // the rare parts open beside the menu: copying is under "Weitere"
      await page.getByRole("menuitem", { name: "Weitere", exact: true }).click();
      await page.getByRole("menuitem", { name: "Als Text kopieren" }).click();
      await page.locator("[data-k2b-toast-container] .k2b-toast", { hasText: "Nicht kopiert" }).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  // The selection's bar offers v1's set (MailBulkActionBar): what has no room folds into the status row's "…".
  test("a selection offers v1's bulk actions, folded where they do not fit, and a folded one acts on the selection", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const status = page.locator('[data-k2-part="StatusRow"]');
      await status.getByRole("checkbox").click();
      await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
      const shown = (await status.getByRole("button").allTextContents()).map((label) => label.trim()).filter(Boolean);
      await status
        .getByRole("button", { name: /^(Weitere|Mehr|…|\+\d)/ })
        .last()
        .click();
      const folded = (await page.getByRole("menuitem").allTextContents()).map((label) => label.trim());
      const offered = [...shown, ...folded].join(" | ");
      for (const label of [
        "Erledigt",
        "Archivieren",
        "Löschen",
        "Ungelesen",
        "Später: Morgen früh",
        "Später: Montag früh",
        "Zuweisen",
        "Verschieben",
        "Tags hinzufügen",
        "Als Spam markieren",
        "Kennzeichnen",
        "Als gelesen markieren",
      ])
        expect(offered).toContain(label);
      const acted = page.waitForRequest(
        (request) => request.method() === "POST" && /\/mailboxes\/Box001\/.*actions/.test(new URL(request.url()).pathname),
      );
      await page.getByRole("menuitem", { name: "Als gelesen markieren" }).click();
      await acted;
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // v1's menus, built by the same shared parts: no button in the reader stands there without doing something.
  test("the reader's More lays its parts side by side, each under its heading with its sign; the phone's sheet in one column", async () => {
    for (const width of [1440, 390]) {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        // the head scrolls away with the thread (it stands in the column); on the phone its deeds stand at the way back
        const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
        await head.getByRole("button", { name: "Weitere Aktionen" }).click();
        // three columns on the desktop; the phone's sheet has none
        const menu = page.locator(width === 1440 ? '.k2-menu[data-columns="3"]' : '.k2-menu[data-presentation="sheet"]');
        await menu.waitFor();
        await settled(page);
        // the parts keep their headings, each a named group with its sign
        for (const name of ["Schreiben", "Markieren", "Organisieren"]) expect(await menu.getByRole("group", { name }).count()).toBe(1);
        // the rare parts are one entry each that opens beside the menu; every deed stays
        for (const name of ["Unterhaltung", "Verknüpfen", "Weitere"])
          expect(await menu.getByRole("menuitem", { name, exact: true }).getAttribute("aria-haspopup")).toBe("menu");
        expect(await menu.getByRole("group", { name: "Weitere" }).count()).toBe(0);
        // at most about half the window high on the desktop
        if (width === 1440) expect((await menu.boundingBox())!.height).toBeLessThanOrEqual(450);
        const heads = await menu.locator(".k2-mh").count();
        expect(await menu.locator(".k2-mh-tile").count()).toBe(heads);
        const tops = await menu
          .locator(":scope > .k2-mgroup")
          .evaluateAll((groups) => groups.map((group) => Math.round(group.getBoundingClientRect().top)));
        // side by side on the desktop, under each other in the phone's sheet
        if (width === 1440) expect(new Set(tops.slice(0, 3)).size).toBe(1);
        else expect(tops).toEqual([...tops].sort((a, b) => a - b).filter((top, index, all) => all.indexOf(top) === index));
        await page.keyboard.press("Escape");
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("the reader's Later and More and each message's More offer v1's entries", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
      await head.getByRole("button", { name: "Später" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: /^Als (un)?gelesen markieren$/ }).waitFor();
      await page.getByRole("menuitem", { name: "Weitere", exact: true }).click();
      await page.getByRole("menuitem", { name: "Aktivität anzeigen" }).waitFor();
      // "…" holds the rare deeds: what the head shows as a button is not repeated there.
      expect(await page.getByRole("menuitem", { name: "Archivieren" }).count()).toBe(0);
      await page.keyboard.press("Escape");
      const message = page.locator('[data-k2-part="Pane"][data-detail] article').first();
      await message.getByRole("button", { name: "Nachrichtenaktionen" }).click();
      await page.getByRole("menuitem", { name: "Technische Details" }).waitFor();
      // the writing part keeps its heading, as in the conversation's "…"
      const writing = page.getByRole("menu").getByRole("group", { name: "Schreiben" });
      await writing.getByRole("menuitem", { name: "Antworten" }).waitFor();
      await page.getByRole("menuitem", { name: "Als neue Nachricht verwenden" }).waitFor();
      await page.keyboard.press("Escape");
      // The head's "…": the open mailbox's rare deeds, led by pinning and hiding it (v1's mailbox menu).
      await page.locator('[data-k2-workspace] .k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Kontakt ausblenden" }).waitFor();
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      await page.keyboard.press("Escape");
      // The head's filter menu at the search field, v1's (F9).
      await page.locator('[data-k2-workspace] [data-slot="head"] [data-k2-part="Input"]').getByRole("button", { name: "Filter" }).click();
      await page.getByRole("menuitem", { name: "Weitere Filter …" }).waitFor();
      expect(await page.locator("[data-k2-workspace] button[disabled]").count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The mockup's phone: an open conversation answers from its foot, not from a composer on top, and has no floating New.
  test("on the phone an open conversation answers from its foot; a wide screen keeps its reply in the thread", async () => {
    const phone = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      const foot = phone.getByRole("toolbar", { name: "Antworten" });
      await foot.waitFor({ state: "visible" });
      // the resting composer gives way to the foot, and the floating New belongs to the list
      await phone.locator('[data-k2-part="Composer"]').first().waitFor({ state: "hidden" });
      expect(await phone.getByRole("link", { name: "Neu" }).count()).toBe(0);
      // Archive and Later stand once: in the foot while it stands, in "…" while the reply takes its place
      const inMore = async (shot?: string) => {
        await phone
          .locator('[data-k2-part="Pane"][data-detail] .k2-ohead-line-end')
          .getByRole("button", { name: "Weitere Aktionen" })
          .click();
        await phone.getByRole("menuitem", { name: "In Papierkorb verschieben", exact: true }).waitFor();
        const count = {
          archive: await phone.getByRole("menuitem", { name: "Archivieren", exact: true }).count(),
          later: await phone.getByRole("menuitem", { name: "Später anzeigen", exact: true }).count(),
        };
        if (shot && process.env.MAIL_V2_SCREENSHOTS) {
          await settled(phone);
          await phone.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/${shot}.png` });
        }
        await phone.keyboard.press("Escape");
        await phone.getByRole("menuitem", { name: "In Papierkorb verschieben", exact: true }).waitFor({ state: "hidden" });
        return count;
      };
      expect(await inMore()).toEqual({ archive: 0, later: 0 });
      await foot.getByRole("button", { name: "Antworten" }).click();
      await phone.locator('[data-k2-part="Canvas"] [contenteditable="true"]').first().waitFor({ state: "visible" });
      await foot.waitFor({ state: "hidden" });
      expect(await inMore("more-writing-light-390")).toEqual({ archive: 1, later: 1 });
      expect(errorsOf.get(phone)).toEqual([]);
    } finally {
      await phone.close();
    }
    const wide = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440);
    try {
      await wide.locator('[data-k2-part="Composer"]').first().waitFor({ state: "visible" });
      await wide.getByRole("toolbar", { name: "Antworten" }).waitFor({ state: "hidden" });
    } finally {
      await wide.close();
    }
  }, 60_000);

  test("the reader names what other apps linked to the conversation, and one link opens it", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const linked = page.locator('[data-k2-part="Pane"][data-detail]').getByRole("link", { name: "Angebot 4471 prüfen" });
      await linked.waitFor();
      expect(await linked.getAttribute("href")).toBe("/app/spaces/tasks/DemoTask1");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // At 1024 px the sidebar is a drawer, at 1440 px a column (#4123): the workspace keeps room for the reader and the
  // list keeps its width, so opening and closing a mail moves nothing; the reader's place says so while none is open.
  for (const width of [1024, 1440])
    test(`at ${width} px opening and closing a mail moves neither the list nor the sidebar`, async () => {
      const page = await open(MAIL_V2_PATH, width);
      try {
        const place = () =>
          page.evaluate(() => {
            const row = document
              .querySelector('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]')!
              .getBoundingClientRect();
            const nav = document.querySelector('[data-k2-workspace] [data-k2-part="Nav"]')?.getBoundingClientRect();
            return { rowLeft: Math.round(row.left), rowWidth: Math.round(row.width), sidebar: Boolean(nav && nav.width > 0) };
          });
        if (process.env.MAIL_V2_SCREENSHOTS) {
          await rowLink(page, "Holzwerk Brandt").waitFor();
          await settled(page);
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/reader-empty-light-${width}.png` });
        }
        await page.getByText("Nichts ausgewählt").waitFor();
        const before = await place();
        // a column at 1440 px, a closed drawer at 1024 px: the comparison is of a sidebar that is there or not by design
        expect(before.sidebar).toBe(width === 1440);
        await rowLink(page, "Holzwerk Brandt").click();
        await page.waitForURL(/conversation=Demo01/);
        await settled(page);
        expect(await place()).toEqual(before);
        expect(await page.getByText("Nichts ausgewählt").count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator("body").press("Escape");
        await page.waitForURL((url) => !url.searchParams.has("conversation"));
        await settled(page);
        expect(await place()).toEqual(before);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  // Notes as v1's reader keeps them: one's own note can be edited (a dialog) and deleted (after a question), another's
  // cannot; earlier notes load on request.
  test("one's own note is edited in a dialog and deleted after a question; earlier notes load on request", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&notes=more`);
    try {
      const sent: string[] = [];
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/comments**", async (route) => {
        const request = route.request();
        sent.push(`${request.method()} ${new URL(request.url()).pathname} ${request.postData() ?? ""}`);
        if (request.method() === "GET") return route.fulfill({ json: { items: [], nextCursor: null } });
        return route.fallback();
      });
      const own = page.locator('[role="note"]', { hasText: "Ich rufe Brandt morgen früh an" });
      const other = page.locator('[role="note"]', { hasText: "zwei Tage zu spät" });
      expect(await other.getByRole("button").count()).toBe(0);
      expect(await page.locator('[role="note"]', { hasText: "Notiz von Jonas Weber gelöscht" }).count()).toBe(1);

      await own.getByRole("button", { name: "Bearbeiten" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("Ich rufe Brandt heute noch an.");
      const saved = page.waitForRequest((request) => request.method() === "PATCH" && request.url().includes("/comments/DemoNote2"));
      await dialog.getByRole("button", { name: "Speichern" }).click();
      expect((await saved).postData() ?? "").toContain("Ich rufe Brandt heute noch an.");

      await own.getByRole("button", { name: "Löschen" }).click();
      const removed = page.waitForRequest((request) => request.method() === "DELETE" && request.url().includes("/comments/DemoNote2"));
      await page.getByRole("button", { name: "Kommentar löschen" }).click();
      await removed;

      const earlier = page.waitForRequest((request) => request.method() === "GET" && request.url().includes("/comments"));
      await page.getByRole("button", { name: "Frühere Notizen laden" }).click();
      expect((await earlier).url()).toContain("notes-earlier");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The summary's states as v1's card: new messages since the text continue it, a failure tries again from the start.
  test("the summary continues itself after new messages and tries again after a failure, through v1's request", async () => {
    for (const [state, button, mode] of [
      ["new", "Fortschreiben", "rolling"],
      ["failed", "Erneut versuchen", "replace"],
    ] as const) {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&summary=${state}`);
      try {
        const asked: unknown[] = [];
        // The answer waits until the page has said "being written": after it, the page asks the fixture server for the
        // workspace again, which knows nothing of this request and brings the summary back as it was (#4703). The page
        // shows the words only while it asks, so the test looks while the request is open, never after it.
        let answer = () => {};
        const answered = new Promise<void>((resolve) => {
          answer = resolve;
        });
        await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary/generate", async (route) => {
          asked.push(route.request().postDataJSON());
          await answered;
          await route.fulfill({ json: summaryState({ status: "writing", canGenerate: true }) });
        });
        const summary = page.locator('[role="note"][aria-label="Kurz gesagt"]');
        await Promise.all([page.waitForRequest("**/summary/generate"), summary.getByRole("button", { name: button }).click()]);
        await page.waitForFunction(() => document.body.textContent?.includes("wird geschrieben"));
        await Promise.all([page.waitForResponse("**/summary/generate"), Promise.resolve().then(answer)]);
        expect(asked).toEqual([expect.objectContaining({ mode })]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  // New message's dialog loads only when the URL asks for it (`?compose`, which /app/mail/compose redirects to), out of
  // the island's first load; Cancel leaves the mailbox as it was, without the dialog's parameters.
  test("`?compose` opens the draft at once over the mailbox, without a dialog, and the URL drops its parameters", async () => {
    // the draft's API answers before the page asks for it
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    const api = await answerReplyApi(page);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
    await waitForMailV2(page);
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.waitFor();
      // the draft's window is named "Neue Nachricht" too; no v2 dialog stood before it
      expect(await page.locator('[data-k2-part="Dialog"]').count()).toBe(0);
      // the window is the mockup's "Neue Nachricht": rows Von, An, Betreff on one label column, the text, and the bar
      await window.locator(".k2-composer-foot .mail-compose-window-status").filter({ hasText: /\S/ }).waitFor();
      const frame = await window.evaluate((body) => {
        const rows = [...body.querySelectorAll<HTMLElement>(".k2-composer-field")];
        const left = (selector: string) =>
          new Set(rows.map((row) => Math.round(row.querySelector(selector)!.getBoundingClientRect().left))).size;
        const head = body.closest(".k2b-floating-window")!.querySelector("header")!;
        return {
          labels: rows.map((row) => row.querySelector(".k2-composer-field-label")!.textContent),
          heights: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
          labelColumns: left(".k2-composer-field-label"),
          valueColumns: left(".k2-composer-field-value"),
          from: rows[0]!.textContent,
          headWords: head.querySelector(".k2b-floating-window__status")?.textContent?.trim() ?? "",
          // the head is the title and three symbols, as the mockup: no word beside them
          title: head.querySelector(".k2b-floating-window__title")?.textContent?.trim() ?? "",
          subject: rows[2]!.querySelector("input")?.value ?? "",
          headButtons: [...head.querySelectorAll("button")]
            .filter((button) => !button.closest(".k2b-floating-window__heading"))
            .map((button) => ({ label: button.getAttribute("aria-label"), words: button.textContent?.trim() ?? "" })),
          // the bar as the mockup: Calendar right before Discard, then "Mehr", "Später senden"; Send at the end
          tools: [...body.querySelectorAll<HTMLButtonElement>(".k2-composer-foot button")].map(
            (button) => button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
          ),
          toEnd: rows[1]!.querySelector(".k2-composer-field-end")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
          footBottom: Math.round(body.querySelector(".k2-composer-foot")!.getBoundingClientRect().bottom),
          bodyBottom: Math.round(body.getBoundingClientRect().bottom),
        };
      });
      expect(frame.labels).toEqual(["Von", "An", "Betreff"]);
      expect(frame.heights).toEqual([40, 40, 40]);
      expect(frame.labelColumns).toBe(1);
      expect(frame.valueColumns).toBe(1);
      expect(frame.from).toContain("@solberg-kramer.example");
      // sender and save state left the window's head for the From row and the bar
      expect(frame.headWords).toBe("");
      expect(frame.footBottom).toBe(frame.bodyBottom);
      // the subject names the window; without one it is "Neue Nachricht" (MailComposeWindows.behavior)
      expect(frame.title).toBe(frame.subject || "Neue Nachricht");
      expect(frame.headButtons.map((button) => button.words)).toEqual(["", "", ""]);
      expect(frame.headButtons.every((button) => Boolean(button.label))).toBe(true);
      const calendar = frame.tools.indexOf("Kalendereinladung");
      expect(calendar).toBeGreaterThan(0);
      expect(frame.tools[calendar + 1]).toBe("Entwurf verwerfen");
      expect(frame.tools.at(-1)).toBe("Senden");
      // one quiet "Cc · Bcc": two words around a dot, spaced by the row end's gap
      expect(frame.toEnd).toBe("Cc·Bcc");
      if (process.env.MAIL_V2_SCREENSHOTS) await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/compose-new-light-1440.png` });
      expect(api.calls).toContain("POST /draft-seeds/materialize");
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("compose"));
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // A window can be made as narrow as 420 px. At every width its bar keeps the tools and Send whole and runs nothing
  // sideways: the save state takes the room left and ends in "…", also with the longest state Mail shows (a table
  // change waiting for its confirmation). Below 600 px of the composer's own width, Send later and the save state show
  // their symbol alone (their words stay their names). The composer measures itself, not the screen.
  test("a new message's window keeps Send whole at every width, also with the longest save state", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
    await waitForMailV2(page);
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.locator(".k2-composer-foot .mail-compose-window-status").filter({ hasText: /\S/ }).waitFor();
      // the window's own resize handle, by keys, down to its smallest width
      const handle = page.locator('.mail-compose-window .k2b-floating-window__resize[data-edge="bottom-right"]');
      await handle.focus();
      for (let step = 0; step < 40; step++) await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(() => Math.round(document.querySelector(".mail-compose-window")!.getBoundingClientRect().width) <= 420);
      // the handle lets go of the focus, so its ring does not stand in the images
      await handle.blur();
      // the longest state the bar can say, in Mail's own words
      const longest = mailSharedDraftMessages.resolve(["de"]).t.tablePending;
      const bar = (width: number | null) =>
        window.evaluate(
          (body, { width, longest }) => {
            const frame = body.querySelector<HTMLElement>(".k2-composer")!;
            if (width !== null) {
              // the window's width that gives the composer this width
              const outer = body.closest<HTMLElement>(".mail-compose-window")!;
              outer.style.width = `${width + outer.getBoundingClientRect().width - frame.getBoundingClientRect().width}px`;
            }
            const text = body.querySelector<HTMLElement>(".mail-compose-window-status-text")!;
            text.textContent = longest;
            text.title = longest;
            const box = frame.getBoundingClientRect();
            const foot = body.querySelector<HTMLElement>(".k2-composer-foot")!;
            const buttons = [...foot.querySelectorAll<HTMLButtonElement>("button")];
            const send = buttons.find((button) => button.textContent?.trim() === "Senden")!.getBoundingClientRect();
            const later = buttons.find((button) => button.textContent?.includes("Später senden"))!;
            const status = foot.querySelector<HTMLElement>(".mail-compose-window-status")!.getBoundingClientRect();
            return {
              frameWidth: Math.round(box.width),
              sendInside: send.width > 0 && send.left >= box.left - 0.5 && send.right <= box.right + 0.5,
              statusBeforeSend: status.right <= send.left,
              sideways: foot.scrollWidth - foot.clientWidth,
              laterWidth: Math.round(later.getBoundingClientRect().width),
              laterName: later.textContent?.trim(),
              statusName: text.textContent,
              formattingPressed: buttons
                .find((button) => button.getAttribute("aria-label") === "Formatierung")
                ?.getAttribute("aria-pressed"),
            };
          },
          { width, longest },
        );
      const smallest = await bar(null);
      expect(smallest.frameWidth).toBeLessThanOrEqual(420);
      // Formatting is a toggle: it says whether it is on
      expect(smallest.formattingPressed).toBe("false");
      for (const width of [420, 599, 600, 601, 900]) {
        const measured = await bar(width);
        expect({ width, frameWidth: measured.frameWidth }).toEqual({ width, frameWidth: width });
        expect({ width, sendInside: measured.sendInside, statusBeforeSend: measured.statusBeforeSend }).toEqual({
          width,
          sendInside: true,
          statusBeforeSend: true,
        });
        expect({ width, sideways: measured.sideways <= 0 }).toEqual({ width, sideways: true });
        // the words stay the names
        expect(measured.laterName).toBe("Später senden");
        expect(measured.statusName).toBe(longest);
        // below 600 px symbols alone; from 600 px Send later has its words
        if (width < 600) expect(measured.laterWidth).toBeLessThanOrEqual(32);
        else expect(measured.laterWidth).toBeGreaterThan(32);
        if (width === 600 && process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/compose-new-long-status-light-600.png` });
        if (width === 420 && process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/compose-new-long-status-light-420.png` });
      }
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // At 390 px the window is a sheet: its head holds the title and Send above the keyboard, the From row offers the
  // sender (also one not chosen yet, "Absender auswählen"), and the bar keeps its tools, the save state and Send later
  // within the screen.
  test("on the phone a draft's sheet keeps Send in its head and the sender in its From row, even with no sender chosen", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page, { noSender: true });
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose`);
    try {
      const sheet = page.locator('.k2b-floating-window[data-mobile="true"]');
      await sheet.locator("header .k2b-floating-window__actions button").first().waitFor();
      await sheet.locator(".k2-composer-foot .mail-compose-window-status").filter({ hasText: /\S/ }).waitFor();
      const measured = await sheet.evaluate((window) => {
        const right = Math.round(window.getBoundingClientRect().right);
        const foot = window.querySelector(".k2-composer-foot")!;
        const status = foot.querySelector<HTMLElement>(".mail-compose-window-status")!;
        return {
          from: window.querySelector(".k2-composer-field")?.textContent ?? "",
          // beside a recipient the field shows no cut placeholder ("En…")
          placeholderInk: (() => {
            const input = window.querySelectorAll(".k2-composer-field")[1]!.querySelector("input")!;
            return getComputedStyle(input, "::placeholder").color;
          })(),
          footInside: [...foot.querySelectorAll("button, .mail-compose-window-status")].every(
            (part) => Math.round(part.getBoundingClientRect().right) <= right,
          ),
          saveWhole: status.scrollWidth <= status.clientWidth + 0.5,
          footSend: [...foot.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Senden"),
          // Send in the head is the frame's own v2 Send, as in the bar on a wide screen: one button, no v1 split
          headSend: [...window.querySelectorAll<HTMLElement>("header .k2b-floating-window__actions button")]
            .filter((button) => button.textContent?.trim() === "Senden")
            .map((button) => ({
              part: button.dataset.k2Part,
              variant: button.dataset.variant,
              background: getComputedStyle(button).backgroundColor,
              inside: Math.round(button.getBoundingClientRect().right) <= right,
            })),
          headSplit: window.querySelectorAll("header .k2b-split-button").length,
          sideways: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(measured.headSend).toHaveLength(1);
      expect(measured.headSend[0]).toMatchObject({ part: "Button", variant: "primary", inside: true });
      // the v2 primary's ground, not a transparent or v1 one
      expect(measured.headSend[0]!.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(measured.headSplit).toBe(0);
      expect(measured.from).toContain("Absender auswählen");
      expect(measured.placeholderInk).toBe("rgba(0, 0, 0, 0)");
      expect(measured.footInside).toBe(true);
      expect(measured.saveWhole).toBe(true);
      expect(measured.footSend).toBe(false);
      expect(measured.sideways).toBe(0);
      if (process.env.MAIL_V2_SCREENSHOTS) await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/compose-new-light-390.png` });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // What keeps the draft from opening is the one thing that shows: a mailbox without a verified sender says so.
  test("`?compose` over a mailbox without a verified sender says so in a dialog; Cancel leaves the mailbox as it was", async () => {
    const page = await open(`${MAIL_V2_PATH}?compose=nosender`);
    try {
      const dialog = page.getByRole("dialog", { name: "Neue Nachricht" });
      await dialog.waitFor();
      expect(await dialog.getByRole("combobox").count()).toBe(0);
      expect(await dialog.textContent()).toContain("Aus diesem Postfach kann noch nicht gesendet werden");
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(new URL(page.url()).search).toBe("");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The search field shows the page's search: a folder opened after a search shows none, Back brings the search back.
  test("the search field follows the page: another folder clears it, Back brings the search back", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const field = page.locator('[data-k2-workspace] [data-slot="head"] input[type="search"]');
      await field.fill("Angebot");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await settled(page);
      await page.locator('[data-k2-part="Nav"]').getByRole("link", { name: "Gesendet" }).click();
      await page.waitForURL(/folder=Sent1/);
      await settled(page);
      expect(await field.inputValue()).toBe("");
      await page.goBack();
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await settled(page);
      expect(await field.inputValue()).toBe("Angebot");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // At 1024 px "Wartet auf Antwort" has no room: it leads "Weitere", which counts it, and opens in place like the tab.
  test("at 1024 px the tabs that have room show, and the first view without room leads the Weitere menu and opens in place", async () => {
    const page = await open(MAIL_V2_PATH, 1024);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      // the main action stands in the sidebar (HEAD RULE), so the head holds the four views and folds the rest
      await tabs.getByRole("link", { name: /Wartet auf Antwort/ }).waitFor({ state: "visible" });
      const more = tabs.getByRole("button", { name: /Weitere/ });
      expect(await more.textContent()).toContain("+8");
      await more.click();
      const first = page.getByRole("menuitem").first();
      const view = await first.getAttribute("href");
      await first.click();
      await page.waitForURL((url) => url.search.includes(new URL(view ?? "", "http://x").searchParams.get("view") ?? "view="));
      await settled(page);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // v1's sidebar deeds: archive, bin and spam fold under "Mehr"; the group's "…" holds a new mailbox and the deleted
  // ones; each mailbox's "…" pins or releases and hides it. The head's "Weitere" lists the views that wait behind it.
  test("the sidebar's Mehr, the group's and each mailbox's deeds, and the head's further views", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const nav = page.locator('[data-k2-workspace] [data-k2-part="Nav"]');
      const more = nav.getByRole("button", { name: "Mehr", exact: true });
      expect(await more.getAttribute("aria-expanded")).toBe("false");
      expect(await nav.getByRole("link", { name: "Papierkorb" }).count()).toBe(0);
      await more.click();
      await nav.getByRole("link", { name: "Papierkorb" }).click();
      await page.waitForURL(/folder=Trash1/);
      await settled(page);
      // the open folder keeps its fold open
      expect(await more.getAttribute("aria-expanded")).toBe("true");
      await nav.getByRole("button", { name: "Postfächer verwalten" }).click();
      await page.getByRole("menuitem", { name: "Neues Postfach" }).waitFor();
      await page.getByRole("menuitem", { name: "Gelöschte Postfächer" }).waitFor();
      await page.keyboard.press("Escape");
      await nav.getByRole("button", { name: "Aktionen für Kontakt" }).click();
      await page.getByRole("menuitem", { name: "Kontakt lösen" }).waitFor();
      await page.getByRole("menuitem", { name: "Kontakt ausblenden" }).waitFor();
      await page.keyboard.press("Escape");
      await page
        .locator('[data-k2-workspace] [data-k2-part="Tabs"]')
        .getByRole("button", { name: /Weitere/ })
        .click();
      await page.getByRole("menuitem", { name: /^Erledigt/ }).click();
      await page.waitForURL(/view=done/);
      // a view from the menu opens in place, like a tab
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // As v1's sidebar: the hidden mailboxes fold into one quiet entry, which opens them below itself.
  test("the sidebar's Hidden entry opens the hidden mailboxes below itself", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const nav = page.locator('[data-k2-part="Nav"]');
      expect(await nav.getByRole("link", { name: "Archiv 2024" }).count()).toBe(0);
      await nav.getByRole("button", { name: "Ausgeblendet (1)" }).click();
      await nav.getByRole("link", { name: "Archiv 2024" }).waitFor();
      await nav.getByRole("button", { name: "Ausgeblendet (1)" }).click();
      await nav.getByRole("link", { name: "Archiv 2024" }).waitFor({ state: "detached" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The frame is a sandboxed document: it loads Cloud's shared faces across origins (Core sends them with CORS).
  test("a message's text reads in Onest, not in the system's font", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const frame = page.frameLocator('[data-k2-part="Pane"][data-detail] iframe').first();
      await frame.locator("p").first().waitFor();
      const plex = await frame.locator("body").evaluate(async () => {
        await document.fonts.ready;
        const faces = [...document.fonts].filter((face) => face.family.replaceAll('"', "") === "Onest");
        return { declared: faces.length > 0, loaded: faces.some((face) => face.status === "loaded") };
      });
      expect(plex).toEqual({ declared: true, loaded: true });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Forward in the reader's More opens Mail's reply box as a forward", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Weiterleiten" }).click();
      await page.locator('[data-k2-part="Canvas"] [contenteditable="true"]').first().waitFor();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The conversation's head scrolls away with the thread (`Pane headScrolls`, cloud-dev/mail-composer-v4 v2): on a wide
  // screen its line shows the whole subject, the facts only where they fit beside it, and the same deeds; nothing
  // jumps. `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review.
  test("at 1440 px the reader's head scrolls away and its line keeps the whole subject", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440);
    const shots = process.env.MAIL_V2_SCREENSHOTS;
    try {
      const pane = '[data-k2-part="Pane"][data-detail]';
      await page.locator(`${pane}[data-head-scrolls] [data-k2-part="RecordHead"]`).waitFor();
      await settled(page);
      if (shots) await page.screenshot({ path: `${shots}/head-top-light-1440.png` });
      const height = await page.evaluate((pane) => {
        const scroll = document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!;
        scroll.scrollTop = 600;
        return scroll.scrollHeight;
      }, pane);
      // the line fades in over 140 ms once the head has rolled away; settled() may sample before that fade has begun
      // (a slow runner caught it at opacity 0.5), so the test waits for its own end state
      await page.waitForFunction((pane) => {
        const root = document.querySelector(pane);
        const line = root?.querySelector(".k2-ohead-line");
        return Boolean(root?.hasAttribute("data-head-rolled") && line && getComputedStyle(line).opacity === "1");
      }, pane);
      await settled(page);
      const line = await page.evaluate((pane) => {
        const root = document.querySelector<HTMLElement>(pane)!;
        const line = root.querySelector<HTMLElement>(".k2-ohead-line")!;
        const name = line.querySelector<HTMLElement>(".k2-ohead-line-name")!;
        const box = line.getBoundingClientRect();
        const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          opacity: getComputedStyle(line).opacity,
          line: Math.round(box.height),
          name: name.textContent,
          whole: name.scrollWidth <= name.clientWidth + 0.5,
          onTop: Boolean(middle && line.contains(middle)),
          scrollHeight: root.querySelector<HTMLElement>(":scope > .k2-scroll")!.scrollHeight,
        };
      }, pane);
      // nothing changes a height while the head goes
      expect(line).toEqual({
        opacity: "1",
        line: 56,
        name: "Angebot Eichenplatten – Liefertermin",
        whole: true,
        onTop: true,
        scrollHeight: height,
      });
      // the reply's foot holds only at the bottom (Send while writing): at the top it goes with its band, under the
      // line and away, and nothing of the band stays under the line's edge once the band is past
      const place = (into: "half" | "past") =>
        page.evaluate(
          ({ pane, into }) => {
            const root = document.querySelector<HTMLElement>(pane)!;
            const scroll = root.querySelector<HTMLElement>(":scope > .k2-scroll")!;
            const edge = root.querySelector<HTMLElement>(".k2-ohead-line")!.getBoundingClientRect().bottom;
            const band = root.querySelector<HTMLElement>(".mail-rp .reply")!;
            const box = band.getBoundingClientRect();
            const before = scroll.scrollTop;
            scroll.scrollTop += into === "half" ? box.top + box.height / 2 - edge : box.bottom - edge + 24;
            const foot = band.querySelector<HTMLElement>(".k2-composer-foot")!.getBoundingClientRect();
            const under = document.elementFromPoint(foot.right - 40, edge + 4);
            return {
              moved: Math.round(scroll.scrollTop - before),
              band: Math.round(band.getBoundingClientRect().bottom - edge),
              foot: { top: Math.round(foot.top - edge), bottom: Math.round(foot.bottom - edge) },
              underEdge: Boolean(under && band.contains(under)),
            };
          },
          { pane, into },
        );
      const half = await place("half");
      await settled(page);
      if (shots) await page.screenshot({ path: `${shots}/head-reply-half-light-1440.png` });
      // half in sight, the foot stands whole under the line, inside its band
      expect(half.foot.top).toBeGreaterThanOrEqual(0);
      expect(half.foot.bottom).toBeLessThanOrEqual(half.band);
      // at 900 px high the short demo thread ends while the foot is still half under the line (the column's end, not a
      // foot that holds); a lower window leaves room to scroll the band past
      await page.setViewportSize({ width: 1440, height: 640 });
      await settled(page);
      const past = await place("past");
      await settled(page);
      // past, the foot went exactly as far as the page, and nothing of the band reaches below the line's edge
      expect(past.foot.top).toBe(half.foot.top - past.moved);
      expect(past.band).toBeLessThanOrEqual(-24);
      expect(past.underEdge).toBe(false);
      if (shots) await page.screenshot({ path: `${shots}/head-scrolled-light-1440.png` });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The phone's head (cloud-dev/mail-reader-head-phone): slim, it scrolls away whole with no line. The way back stays
  // and carries Erledigt and "…"; Archive and Later stand in the reader's foot, Delete, Zuständig and Verknüpft in "…".
  test("at 390 px the reader's head is slim, scrolls away whole, and its way back keeps Erledigt and …", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    const shots = process.env.MAIL_V2_SCREENSHOTS;
    try {
      const pane = '[data-k2-part="Pane"][data-detail]';
      const head = page.locator(`${pane} [data-k2-part="RecordHead"]`);
      await head.waitFor();
      await settled(page);
      if (shots) await page.screenshot({ path: `${shots}/head-top-light-390.png` });
      const shown = (scope: string) =>
        page.evaluate((scope) => {
          const names = (selector: string) =>
            [...document.querySelectorAll<HTMLElement>(selector)]
              .filter((element) => element.checkVisibility() && element.getBoundingClientRect().width > 0)
              .map((element) => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "");
          return {
            facts: names(`${scope} [data-k2-part="RecordHead"] .k2-ohead-fact > dt`),
            // the head and its way back, not the reader's foot (where Later and Archive stand on purpose)
            deeds: names(`${scope} > .k2-pane-back .k2-btn, ${scope} [data-slot="head"] .k2-btn`).filter((name) => name.length > 0),
          };
        }, scope);
      const top = await shown(pane);
      // the head keeps where it stands and its tags; Zuständig and Verknüpft wait in "…"
      expect(top.facts).toEqual(["Stand", "Tags"]);
      // each deed once: Erledigt and "…" at the way back; Archive, Later and Delete not in the head or its bar
      expect(top.deeds.filter((name) => ["Erledigt", "Weitere Aktionen"].includes(name))).toEqual(["Erledigt", "Weitere Aktionen"]);
      expect(top.deeds.filter((name) => ["Archivieren", "Später", "Löschen"].includes(name))).toEqual([]);

      // scrolled, the head is gone whole: no line, and the way back stays with its two deeds
      await page.evaluate((pane) => {
        document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!.scrollTop = 600;
      }, pane);
      await settled(page);
      const scrolled = await page.evaluate((pane) => {
        const root = document.querySelector<HTMLElement>(pane)!;
        const back = root.querySelector<HTMLElement>(":scope > .k2-pane-back")!.getBoundingClientRect();
        const line = root.querySelector<HTMLElement>(".k2-ohead-line");
        return {
          rolled: root.hasAttribute("data-head-rolled"),
          // the line carries only the deeds over the way back there: its name never shows
          line: Boolean(line?.querySelector(".k2-ohead-line-name")?.checkVisibility({ visibilityProperty: true, opacityProperty: true })),
          back: Math.round(back.top) === 0 && back.height > 0,
          headGone: root.querySelector('[data-k2-part="RecordHead"]')!.getBoundingClientRect().bottom <= back.bottom,
        };
      }, pane);
      expect(scrolled).toEqual({ rolled: false, line: false, back: true, headGone: true });
      expect((await shown(pane)).deeds.filter((name) => ["Erledigt", "Weitere Aktionen"].includes(name))).toEqual([
        "Erledigt",
        "Weitere Aktionen",
      ]);
      if (shots) await page.screenshot({ path: `${shots}/head-scrolled-light-390.png` });

      // "…" opens with Zuständig and Verknüpft, and holds Delete
      await page.locator(`${pane} .k2-ohead-line-end`).getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Angebot 4471 prüfen", exact: true }).waitFor();
      await settled(page);
      expect(await page.getByRole("menuitem", { name: "Mira Solberg", exact: true }).count()).toBe(1);
      // Delete is there as the menu says it: into the bin
      expect(await page.getByRole("menuitem", { name: "In Papierkorb verschieben", exact: true }).count()).toBe(1);
      if (shots) await page.screenshot({ path: `${shots}/head-more-light-390.png` });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // In a shared mailbox "Liest mit" always stands, "–" while nobody else reads along: a reader who comes or goes
  // changes its value, never the head's size, so the thread does not move. The server counts this person too.
  for (const width of [1440, 390])
    test(`at ${width} px someone who starts or stops reading along never changes the head's size`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
        await head.waitFor();
        await settled(page);
        const size = () => head.evaluate((element) => Math.round(element.getBoundingClientRect().height));
        const person = (userId: string, displayName: string) => ({
          userId,
          displayName,
          avatarHash: null,
          mode: "viewing",
          peerCount: 1,
          joinedAt: "2026-12-04T08:00:00.000Z",
        });
        let others = [person("user-ada", "Ada Renz")];
        await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/presence", (route) =>
          route.fulfill({ json: { participants: [person("user-mira", "Mira Solberg"), ...others] } }),
        );
        // a heartbeat answers with who reads along now
        const beat = async () => {
          await Promise.all([
            page.waitForResponse("**/conversations/Demo01/presence"),
            page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
          ]);
          await settled(page);
        };
        const alone = await size();
        await beat();
        expect(await size()).toBe(alone);
        others = [];
        await beat();
        expect(await size()).toBe(alone);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("the reply rests as the mockup's composer and starts Mail's reply box on a click", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const composer = page.locator('[data-k2-part="Composer"]');
      await composer.waitFor();
      expect(await composer.textContent()).toContain("Holzwerk Brandt");
      // The sender's signature, as the server renders it, under the text.
      await composer.locator(".k2-composer-signature").getByText("Tischlerei Solberg & Kramer").waitFor();
      await composer.locator(".k2-composer-start").click();
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box-frame]').waitFor();
      // Mail's own composer writes there, in the same frame: its editor takes text, the head and the foot stay v2's.
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      expect(await composer.count()).toBe(1);
      expect(await page.locator('[data-k2-part="Canvas"] [data-k2-part="Composer"]').count()).toBe(1);
      const send = composer.locator('[data-k2-part="Button"][data-variant="primary"]');
      expect(await send.textContent()).toBe("Senden");
      // v1's green split button and its tool row are not drawn in the frame.
      expect(await composer.locator(".k2b-split-button, .mail-reply-box-foot").count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  /** Answers the reply's draft, lease, review and send as Mail's API does, and keeps what the page asked. */
  const answerReplyApi = async (page: Page, options: { sendFails?: boolean; noSender?: boolean; draft?: Record<string, unknown> } = {}) => {
    const calls: string[] = [];
    const commands: unknown[] = [];
    // Each send the page makes resolves the next waiting promise, so a test waits for exactly the send it caused.
    let next = Promise.withResolvers<unknown>();
    const stamp = MAIL_V2_NOW;
    // a draft that exists before the page asks (one the server made, such as a draft taken over)
    let draft: Record<string, unknown> | null = options.draft ?? null;
    await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace("/api/mail/mailboxes/Box001", "");
      const method = request.method();
      calls.push(`${method} ${path}`);
      if (method === "POST" && path === "/draft-seeds/materialize") {
        const body = request.postDataJSON();
        draft = {
          id: "DrfNew",
          mailboxId: "Box001",
          conversationId: body.origin.input.conversationId,
          intent: body.origin.input.intent,
          sourceMessageId: body.origin.input.sourceMessageId,
          derivedFromMessageId: null,
          derivationKind: null,
          ...body.draft,
          // a draft whose sender is not chosen yet ("Absender auswählen")
          ...(options.noSender ? { senderIdentityId: null } : {}),
          attachments: [],
          createdBy: { kind: "user", userId: "Usr001" },
          lastEditedBy: { kind: "user", userId: "Usr001" },
          lastEditedByDisplayName: "Mira Solberg",
          recoveryCopyCount: 0,
          revision: 1,
          state: "draft",
          deliveryClass: "normal",
          suggestion: false,
          createdAt: stamp,
          updatedAt: stamp,
        };
        return route.fulfill({ json: { ...draft, creationOutcome: "created" } });
      }
      if (method === "POST" && path === "/commands") {
        const body = request.postDataJSON();
        commands.push(body);
        next.resolve(body);
        next = Promise.withResolvers<unknown>();
        if (options.sendFails)
          return route.fulfill({ status: 503, json: { code: "SMTP_UNAVAILABLE", message: "Der Mailserver antwortet nicht." } });
        return route.fulfill({
          json: { id: "00000000-0000-4000-8000-0000000000f1", result: { conversationId: "Demo01", outboxSubmissionId: "Dlv001" } },
        });
      }
      const drafted = /^\/drafts\/DrfNew(\/.*)?$/.exec(path);
      if (drafted && draft) {
        const rest = drafted[1] ?? "";
        if (rest === "/lease" && (method === "POST" || method === "PUT"))
          return route.fulfill({
            json: {
              holder: { kind: "user", id: "Usr001", displayName: "Mira Solberg", avatarHash: null },
              acquiredAt: stamp,
              expiresAt: new Date(Date.parse(stamp) + 10 * 60_000).toISOString(),
              token: "00000000-0000-4000-8000-0000000000c1",
            },
          });
        if (rest === "/lease" && method === "DELETE") return route.fulfill({ status: 204, body: "" });
        if (rest === "/lease") return route.fulfill({ json: null });
        if (rest === "/attachment-uploads") return route.fulfill({ json: [] });
        if (rest === "" && method === "PUT") {
          draft = { ...draft, ...request.postDataJSON().draft, revision: Number(draft.revision) + 1 };
          return route.fulfill({ json: draft });
        }
        if (rest === "" && method === "GET") return route.fulfill({ json: draft });
        if (rest === "/safety-review")
          return route.fulfill({
            json: { revision: draft.revision, fingerprint: "f".repeat(64), warnings: [], contentHash: "a".repeat(64) },
          });
      }
      return route.fallback();
    });
    return { calls, commands, nextSend: () => next.promise };
  };
  /** Opens the reply of the first conversation and types into Mail's editor in the frame. */
  const openReply = async (page: Page, text: string) => {
    await page.locator(".k2-composer-start").click();
    const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
    await editor.waitFor();
    await editor.click();
    await page.keyboard.type(text);
    return page.locator('[data-k2-part="Canvas"] [data-k2-part="Composer"]');
  };

  test("the open reply sends what was typed through Mail's own send, from the frame's Send", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const api = await answerReplyApi(page);
      const composer = await openReply(page, "Danke, KW 49 passt uns.");
      const sent = api.nextSend();
      await composer.locator('[data-k2-part="Button"][data-variant="primary"]').click();
      const command = (await sent) as { draftId?: string };
      // The draft that was sent is the one the seed became, with the typed text saved before the send.
      expect(command.draftId).toBe("DrfNew");
      expect(api.calls).toContain("POST /draft-seeds/materialize");
      expect(api.calls).toContain("POST /drafts/DrfNew/safety-review");
      expect(api.commands).toHaveLength(1);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a failed send keeps the reply open with its text, and Send repeats it", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const api = await answerReplyApi(page, { sendFails: true });
      const composer = await openReply(page, "Danke, KW 49 passt uns.");
      const send = composer.locator('[data-k2-part="Button"][data-variant="primary"]');
      const first = api.nextSend();
      // The pointer stays on Send, as a person's does after the press.
      await send.click();
      await first;
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"][data-send-failed]').waitFor();
      // The reason is said, and the text waits in the same frame for the next try.
      await page.getByText("Der Mailserver antwortet nicht.").first().waitFor();
      expect(await composer.locator('[contenteditable="true"]').first().textContent()).toContain("Danke, KW 49 passt uns.");
      await settled(page);
      if (process.env.MAIL_V2_SCREENSHOTS)
        await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/send-failed-toast-light-1440.png` });
      // The failure's toast lands 8 px above Send, never on it, so Send stays in reach for the next try; and the stack
      // stays folded with no close button fading in while the page settles, since no pointer came to it.
      const sendBox = (await send.boundingBox())!;
      const toastBox = (await page.locator(".k2b-toast").first().boundingBox())!;
      expect(toastBox.y + toastBox.height + 8).toBeLessThanOrEqual(sendBox.y + 0.5);
      expect(await page.locator("[data-k2b-toast-container]").getAttribute("data-expanded")).toBe("false");
      const again = api.nextSend();
      await send.click();
      // The same draft goes out again through the same command.
      expect(((await again) as { draftId?: string }).draftId).toBe("DrfNew");
      expect(api.commands).toHaveLength(2);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // "Groß schreiben" at the end of the reply's head (on the phone in "Mehr"): the same draft moves into the large
  // window with its text, and "Verkleinern" (the phone sheet's close) hands it back to the conversation.
  // `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review.
  for (const width of [1440, 390])
    test(`at ${width} px "Groß schreiben" moves the typed reply into the large window and back, as the same draft`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      const shots = process.env.MAIL_V2_SCREENSHOTS;
      try {
        const api = await answerReplyApi(page);
        // the large window's conversation: the message being answered
        const latest = {
          id: "MsgHist",
          subject: "Angebot Eichenplatten – Liefertermin",
          preview: "die 14 Platten können wir in KW 49 liefern, wenn die Bestellung bis Freitag bei uns ist.",
          hasAttachments: false,
          messageId: "<MsgHist@example.test>",
          internalDate: MAIL_V2_NOW,
          sentAt: MAIL_V2_NOW,
          from: [{ name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" }],
          to: [{ name: "Kontakt", address: "kontakt@solberg.example" }],
          flags: ["\\Seen"],
          keywords: [],
          hydrationStatus: "complete",
          remoteAvailable: true,
          folderId: null,
        };
        await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/messages**", (route) =>
          route.fulfill({ json: { items: [latest], nextCursor: null } }),
        );
        await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/comments**", (route) =>
          route.fulfill({ json: { items: [], nextCursor: null } }),
        );
        await page.route("**/api/mail/mailboxes/Box001/messages/MsgHist", (route) =>
          route.fulfill({
            json: {
              ...latest,
              deletedOnServer: false,
              contentType: "text/plain",
              sizeBytes: 2048,
              replyTo: [],
              cc: [],
              plainText: `Guten Tag Frau Solberg,\n\n${latest.preview}\n\nFreundliche Grüße\nHenrik Brandt`,
              sanitizedHtml: null,
              forwardText: "",
              selectedHeaders: {},
              sourceAvailable: false,
              mailingList: null,
              remoteContent: { imageIds: [], allowedByRule: false, allowRules: [], sender: null, domain: null },
              delivery: null,
              attachments: [],
            },
          }),
        );
        const phone = width < 768;
        if (phone) {
          await page.getByRole("toolbar", { name: "Antworten" }).getByRole("button", { name: "Antworten" }).click();
          const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
          await editor.waitFor();
          await editor.click();
          await page.keyboard.type("Danke, KW 49 passt uns.");
        } else await openReply(page, "Danke, KW 49 passt uns.");
        const reply = page.locator('[data-k2-part="Canvas"] [data-k2-part="Composer"]');
        await reply.locator('[contenteditable="true"]').first().getByText("Danke, KW 49 passt uns.").waitFor();
        if (shots) await page.screenshot({ path: `${shots}/reply-open-light-${width}.png` });
        if (phone) {
          // the phone's head keeps its room for the recipient: the deed waits in "Mehr"
          expect(await reply.getByRole("button", { name: "Groß schreiben" }).count()).toBe(0);
          await reply.getByRole("button", { name: "Mehr" }).click();
          const entry = page.getByRole("menuitem", { name: "Groß schreiben" });
          await entry.waitFor();
          if (shots) {
            await entry.scrollIntoViewIfNeeded();
            await settled(page);
            await page.screenshot({ path: `${shots}/reply-menu-light-${width}.png` });
          }
          await entry.click();
        } else {
          const large = reply.getByRole("button", { name: "Groß schreiben" });
          // the hint under the pointer names the deed
          expect(await large.getAttribute("title")).toBe("Groß schreiben");
          await large.focus();
          await page.keyboard.press("Enter");
        }
        // the window holds the draft the seed became, with the typed text; nothing was copied
        const window = page.locator('[data-mail-compose-window="DrfNew"]');
        await window.locator('[contenteditable="true"]').first().getByText("Danke, KW 49 passt uns.").waitFor();
        expect(api.calls.filter((call) => call === "POST /draft-seeds/materialize")).toHaveLength(1);
        expect(api.calls).toContain("DELETE /drafts/DrfNew/lease");
        await page.waitForFunction(() => document.querySelector(".k2b-floating-window")?.getAttribute("data-state") === "maximized");
        if (shots) {
          await settled(page);
          await page.screenshot({ path: `${shots}/large-light-${width}.png` });
        }
        // this tab remembers the large window and where it came from, so a reload opens it again
        const remembered = await page.evaluate(() => JSON.parse(sessionStorage.getItem("cloud:mail:compose-windows:Box001") ?? "[]"));
        expect(remembered).toHaveLength(1);
        expect(remembered[0]).toMatchObject({ draftId: "DrfNew", state: "maximized", origin: "reply-box" });
        // "Verkleinern" (the phone sheet's close) brings the draft back into the conversation's reply; the window goes
        await page.getByRole("button", { name: phone ? "Fenster schließen" : "Verkleinern" }).click();
        await window.waitFor({ state: "detached" });
        expect(new URL(page.url()).searchParams.get("conversation")).toBe("Demo01");
        await page
          .locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]')
          .first()
          .getByText("Danke, KW 49 passt uns.")
          .waitFor();
        expect(api.calls.filter((call) => call === "POST /draft-seeds/materialize")).toHaveLength(1);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test(`"Groß schreiben" of the resting reply starts the reply straight in the large window`, async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const api = await answerReplyApi(page);
      await page.locator('[data-k2-part="Composer"]').getByRole("button", { name: "Groß schreiben" }).click();
      await page.locator('[data-mail-compose-window="DrfNew"] [contenteditable="true"]').first().waitFor();
      await page.waitForFunction(() => document.querySelector(".k2b-floating-window")?.getAttribute("data-state") === "maximized");
      expect(api.calls.filter((call) => call === "POST /draft-seeds/materialize")).toHaveLength(1);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("opening the reply moves nothing in its row: the mode, To, the recipient and the sender keep their place", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      // x of the mode's symbol, "An", the recipient's name and the sender's control, and the placeholder's type
      const row = () =>
        page.evaluate(() => {
          const composer = Array.from(document.querySelectorAll('[data-k2-part="Composer"]')).at(-1)!;
          const head = composer.querySelector(".k2-composer-head")!;
          const x = (element: Element | null | undefined) => (element ? Math.round(element.getBoundingClientRect().x * 10) / 10 : null);
          const name = head.querySelector(".mail-recipient-pill") ?? head.querySelector(":scope > .k2-text:not(.k2-t-meta)");
          const from = Array.from(head.querySelectorAll('[data-k2-part="Button"]')).find((button) =>
            button.textContent?.startsWith("von "),
          );
          const words =
            composer.querySelector(".cm-placeholder") ??
            composer.querySelector('[data-k2-part="Composer"] .k2-composer-start, .k2-composer-start');
          const style = words ? getComputedStyle(words) : null;
          return {
            mode: x(head.querySelector(":scope > .k2-icon")),
            to: x(head.querySelector(":scope > .k2-t-meta")),
            name: x(name),
            nameText: name?.textContent?.trim(),
            from: x(from),
            fromMenu: from?.getAttribute("aria-haspopup"),
            placeholder: style && { size: style.fontSize, line: style.lineHeight, family: style.fontFamily, color: style.color },
          };
        });
      await settled(page);
      const resting = await row();
      await page.locator(".k2-composer-start").click();
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      await page.locator('[data-k2-part="Canvas"] .cm-placeholder').waitFor();
      await settled(page);
      const opened = await row();
      // every part is there, so equal places compare numbers, not two missing parts
      for (const [part, value] of Object.entries(resting)) expect(value, part).not.toBeNull();
      for (const [part, value] of Object.entries(resting)) expect(value, part).not.toBeUndefined();
      expect(opened).toEqual(resting);
      // The name alone, whole while there is room; the address is the chip's hint.
      const chip = page.locator('[data-k2-part="Canvas"] .mail-recipient-pill');
      expect(await chip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await chip.getAttribute("title")).toContain("einkauf@holzwerk-brandt.example");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the reply's mode is one choice at the top of More: choosing the note closes the menu and shows the note", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      const composer = await openReply(page, "Hallo");
      await composer.getByRole("button", { name: "Mehr" }).click();
      const reply = page.getByRole("menuitemradio", { name: "Antworten", exact: true });
      await reply.waitFor();
      expect(await reply.getAttribute("aria-checked")).toBe("true");
      expect(await page.getByRole("group", { name: "Antwortart" }).count()).toBe(1);
      await page.getByRole("menuitemradio", { name: /Interne Notiz/ }).click();
      // The menu closes on the choice; the draft steps aside for the internal note in the same place.
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="note"]').waitFor();
      // (the note's own mode menu is v1's and keeps its entries closed in the page; the v2 menu leaves it)
      await page.waitForFunction(() => document.querySelector(".k2-menu") === null);
      expect(await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"]').isHidden()).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Cc and Bcc of the open reply open Mail's recipient rows in the frame", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      const composer = await openReply(page, "Hallo");
      await composer.locator('[data-k2-part="Button"]', { hasText: /^Cc$/ }).click();
      await composer.locator(".mail-inline-draft-rows").waitFor();
      expect(await composer.locator(".mail-inline-draft-rows input").count()).toBe(2);
      // Cc and Bcc have their rows now; the head no longer offers them.
      expect(await composer.locator('[data-k2-part="Button"]', { hasText: /^(Cc|Bcc)$/ }).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // As in v1: a list scrolled down holds the focused row in place; at the very top the new mail shows above.
  test("a live mail keeps the focused row focused and a scrolled list where it was", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, 560);
    try {
      const list = page.locator('[data-k2-part="Pane"] > .k2-scroll:has([data-k2-part="VirtualList"])');
      await list.evaluate((element) => {
        element.scrollTop = 120;
      });
      expect(await list.evaluate((element) => element.scrollTop)).toBe(120);
      await rowLink(page, "Lackfabrik Nordhaus").focus();
      await settled(page);
      const before = await row(page, "Lackfabrik Nordhaus").boundingBox();
      server.arrive();
      await row(page, "Neue Sendung 1").waitFor();
      await settled(page);
      expect(await focusedRow(page)).toContain("Lackfabrik Nordhaus");
      // The new row above pushes nothing out of place: the focused row stays where the person looks.
      const after = await row(page, "Lackfabrik Nordhaus").boundingBox();
      expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  // An unsaved new message in its own window (compose/local/[seedId]): on v2 it is saved as a draft (once, by the seed's
  // id) and opens in the draft's window over the mailbox, as "In own window" does on v2; one that is gone says so with
  // the way back.
  test("an unsaved message's own window saves it and opens its draft's window, or says it is gone and leads back", async () => {
    const { MAIL_V2_SEED_ID, mailV2SeedStorage } = await import("./mail-v2.browser-fixture");
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.addInitScript((entries) => {
        // only the window itself, and only before the message is saved: a frame or the mailbox page writes nothing
        if (window !== window.top || !location.pathname.includes("/compose/local/")) return;
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      }, mailV2SeedStorage(MAIL_V2_NOW));
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      const api = await answerReplyApi(page);
      const saved = page.waitForRequest((request) => request.url().endsWith("/draft-seeds/materialize"));
      await page.goto(`${server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
      const body = (await saved).postDataJSON();
      expect(body).toMatchObject({ idempotencyKey: MAIL_V2_SEED_ID, draft: { subject: "Termin Küche" } });
      // the draft's window over the mailbox, named by its subject, as everywhere in Mail
      await page.waitForURL(/\/app\/mail\/Box001\?draft=DrfNew$/);
      await page.locator(".mail-compose-window").getByText("Termin Küche").first().waitFor();
      expect(api.calls.filter((call) => call === "POST /draft-seeds/materialize")).toHaveLength(1);
      // the browser no longer holds the message: it is a draft now
      expect(await page.evaluate((id) => Object.keys(localStorage).some((key) => key.includes(id)), MAIL_V2_SEED_ID)).toBe(false);
      expect(errors).toEqual([]);

      const gone = await mailV2Page(browser, server, { viewport: { width: 1024, height: 768 } });
      try {
        await gone.goto(`${server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
        await gone.locator('[data-k2-part="Empty"]', { hasText: "Diese Nachricht ist nicht mehr verfügbar" }).waitFor();
        expect(await gone.getByRole("link", { name: "Zurück zum Postfach" }).getAttribute("href")).toBe("/app/mail/Box001");
      } finally {
        await gone.close();
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  // A draft is read in its mailbox (mockup m-mail-v2 v2, "05 Entwurf"): the Drafts list with its row current, the draft
  // in the reader place at about 70 characters a line. Its address keeps it on reload; x and Back lead to the list.
  test("a reader reads a draft beside the Drafts list; reload keeps it, x and Back return to the list", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Drafts1&reader=1`);
    // The steps are full page loads, and this test is about the address, not motion: without motion there is no
    // cross-document view transition, which Chromium reports as aborted (no script involved) when the next page loads
    // before it can start.
    await page.emulateMedia({ reducedMotion: "reduce" });
    // each step starts on a page whose islands are loaded, as a person sees it before the next click
    const ready = async () => {
      await waitForMailV2(page);
      await settled(page);
    };
    try {
      const detail = page.locator('[data-k2-part="Pane"][data-detail]');
      await ready();
      await row(page, "Re: Treppe Haus am Hang").locator(":scope > a[href]").click();
      await page.waitForURL(/draftView=Drf001/);
      await detail.locator(".mail-rp.ohead h1", { hasText: "Re: Treppe Haus am Hang" }).waitFor();
      const shown = async () => ({
        current: await row(page, "Re: Treppe Haus am Hang").getAttribute("aria-current"),
        rights: (await detail.locator(".mail-rp.ohead .facts").textContent())?.includes("Nur lesen"),
        deed: await detail.getByRole("button", { name: "Als neue Nachricht übernehmen" }).first().isVisible(),
        files: await detail.locator(".mail-rp .att .file").count(),
      });
      expect(await shown()).toEqual({ current: "true", rights: true, deed: true, files: 2 });
      // The text keeps a reading measure (about 70 characters of its own font on a line) and its paragraphs the reading
      // gap. Measured in one step once the body is laid out: a check and a later read could see two different layouts.
      await settled(page);
      const measured = await page
        .waitForFunction(() => {
          const body = document.querySelector<HTMLElement>('[data-k2-part="Pane"][data-detail] .mail-rp.draft .body');
          const paragraphs = body ? [...body.querySelectorAll("p")].map((paragraph) => paragraph.getBoundingClientRect()) : [];
          if (!body || body.clientWidth === 0 || paragraphs.length < 2) return false;
          const context = document.createElement("canvas").getContext("2d")!;
          const style = getComputedStyle(body.querySelector("p") ?? body);
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const sample = "die Stufenhöhe beträgt 17,8 cm bei 16 Stufen. Die Zeichnung mit den Maßen hängt an.";
          return {
            chars: Math.round(body.clientWidth / (context.measureText(sample).width / sample.length)),
            gap: paragraphs[1]!.top - paragraphs[0]!.bottom,
          };
        })
        .then((handle) => handle.jsonValue());
      // waitForFunction resolves only on a truthy value; the check narrows its type
      if (!measured) throw new Error("the draft's text was never laid out");
      expect(measured.chars).toBeGreaterThanOrEqual(65);
      expect(measured.chars).toBeLessThanOrEqual(75);
      expect(measured.gap).toBeGreaterThanOrEqual(8);

      await ready();
      await page.reload();
      await detail.locator(".mail-rp.ohead h1", { hasText: "Re: Treppe Haus am Hang" }).waitFor();
      expect(await shown()).toEqual({ current: "true", rights: true, deed: true, files: 2 });

      await ready();
      await detail.getByRole("link", { name: "Zurück zu den Entwürfen" }).first().click();
      await page.waitForURL((url) => !url.searchParams.has("draftView") && url.searchParams.get("folder") === "Drafts1");
      await detail.locator(".mail-rp.ohead").waitFor({ state: "detached" });
      await ready();
      await page.goBack();
      await detail.locator(".mail-rp.ohead h1", { hasText: "Re: Treppe Haus am Hang" }).waitFor();
      await ready();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // "Als neue Nachricht übernehmen": a reader takes the draft over as their own new draft (the server copies its text,
  // recipients and files), which opens in its window; a refusal says why and leaves the deed to try again.
  test("a reader takes a draft over as a new message: a refusal says why, then its mailbox opens with its window", async () => {
    const takenOver = {
      id: "DrfNew",
      mailboxId: "Box001",
      conversationId: null,
      intent: "new",
      sourceMessageId: null,
      derivedFromMessageId: null,
      derivationKind: null,
      quoteSource: null,
      senderIdentityId: null,
      to: [{ name: "Architekturbüro Winter", address: "planung@architektur-winter.example" }],
      cc: [],
      bcc: [],
      subject: "Re: Treppe Haus am Hang",
      body: "Hallo Herr Winter,",
      format: "markdown",
      priority: "normal",
      requestDeliveryReceipt: false,
      requestReadReceipt: false,
      attachments: [],
      suggestion: false,
      suggestedBy: null,
      createdBy: { kind: "user", userId: "Usr001" },
      lastEditedBy: { kind: "user", userId: "Usr001" },
      lastEditedByDisplayName: "Mira Solberg",
      recoveryCopyCount: 0,
      revision: 1,
      state: "draft",
      deliveryClass: "normal",
      signatureTemplateId: null,
      createdAt: MAIL_V2_NOW,
      updatedAt: MAIL_V2_NOW,
    };
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page, { draft: takenOver });
    const asked: unknown[] = [];
    let refuse = true;
    await page.route("**/api/mail/mailboxes/Box001/drafts/Drf001/copy", async (route) => {
      asked.push(route.request().postDataJSON());
      if (refuse) return route.fulfill({ status: 403, json: { code: "FORBIDDEN", message: "Du darfst in Kontakt nicht schreiben." } });
      return route.fulfill({ status: 201, json: { ...takenOver, mailboxId: "Box002", creationOutcome: "created" } });
    });
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1`);
    await waitForMailV2(page);
    try {
      const deed = page
        .locator('[data-k2-part="Pane"][data-detail]')
        .getByRole("button", { name: "Als neue Nachricht übernehmen" })
        .first();
      await deed.click();
      await page.getByText("Du darfst in Kontakt nicht schreiben.").first().waitFor();
      expect(await deed.isEnabled()).toBe(true);
      refuse = false;
      await deed.click();
      expect(errorsOf.get(page)).toEqual([]);
      // a reader may not write here: the copy goes to the mailbox they may write in, which opens with its window
      await page.waitForURL(/\/app\/mail\/Box002\?draft=DrfNew$/);
      // one take-over, one key: the retry sends the key of the first try, so a lost answer never makes a second copy
      const keys = asked.map((body) => (body as { idempotencyKey: string }).idempotencyKey);
      expect(asked).toEqual(keys.map((idempotencyKey) => ({ targetMailboxId: "Box002", idempotencyKey })));
      expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(keys[1]).toBe(keys[0]!);
    } finally {
      await page.close();
    }
  }, 60_000);

  test.each([false, true])(
    "saved refused input remains reachable after a lost response (reload notice: %s)",
    async (reloadNotice) => {
      const recovered = {
        id: "DrfNew",
        mailboxId: "Box001",
        conversationId: null,
        intent: "new",
        sourceMessageId: null,
        derivedFromMessageId: null,
        derivationKind: null,
        quoteSource: null,
        senderIdentityId: null,
        signatureTemplateId: null,
        to: [{ name: null, address: "recipient@example.test" }],
        cc: [],
        bcc: [],
        subject: "Recovered device input",
        body: "Text kept before sending",
        format: "markdown",
        priority: "normal",
        requestDeliveryReceipt: false,
        requestReadReceipt: false,
        attachments: [],
        suggestion: false,
        suggestedBy: null,
        createdBy: { kind: "user", userId: "Usr001" },
        lastEditedBy: { kind: "user", userId: "Usr001" },
        lastEditedByDisplayName: "Mira Solberg",
        recoveryCopyCount: 0,
        revision: 1,
        state: "draft",
        deliveryClass: "normal",
        createdAt: MAIL_V2_NOW,
        updatedAt: MAIL_V2_NOW,
      };
      const page = await mailV2Page(browser, server, { viewport: { width: 390, height: 844 } });
      const errors = pageErrors(page);
      const requests: unknown[] = [];
      let lists = 0;
      let refuse = true;
      try {
        await answerReplyApi(page, { draft: recovered });
        await page.route("**/api/mail/mailboxes/Box001/drafts/Drf001/recovery-copies", (route) => {
          lists++;
          return route.fulfill({
            json: [
              {
                id: "10000000-0000-4000-8000-000000000001",
                content: recovered,
                createdBy: { kind: "user", userId: "Usr001" },
                refusedDeviceInput: true,
                restoredAt: requests.length ? MAIL_V2_NOW : null,
                openedDraftId: requests.length ? recovered.id : null,
              },
            ],
          });
        });
        await page.route("**/api/mail/mailboxes/Box001/drafts/Drf001/recovery-copies/*/restore", (route) => {
          requests.push(route.request().postDataJSON());
          return route.fulfill(
            refuse ? { status: 503, json: { message: "Die Kopie ist noch gespeichert. Bitte erneut versuchen." } } : { json: recovered },
          );
        });
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        await page.goto(`${server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&draftPage=sent&refusedCopy=1`);
        await waitForMailV2(page);
        const action = page.getByRole("button", { name: "Als neuen Entwurf öffnen", exact: true });
        await action.click();
        await page.getByRole("alert").getByText("Die Kopie ist noch gespeichert. Bitte erneut versuchen.").waitFor();
        expect(await action.isEnabled()).toBe(true);
        if (reloadNotice) {
          // The reader has the original eligibility snapshot, but this fresh
          // notice must rediscover the committed copy without an in-memory key.
          await page.reload();
          await waitForMailV2(page);
        }
        refuse = false;
        await action.click();
        await page.locator(".mail-compose-window").getByText("Recovered device input").first().waitFor();
        expect(requests).toEqual([
          { expectedRevision: 3, asNew: true },
          { expectedRevision: 3, asNew: true },
        ]);
        expect(lists, "a fresh notice can rediscover the committed copy after a lost response").toBe(reloadNotice ? 2 : 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    },
    60_000,
  );

  // A search from Drafts shows its results alone: the draft read beside the list closes (sol review, #4947).
  test("a search from a draft read beside the Drafts list closes the draft", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1`);
    try {
      const detail = page.locator('[data-k2-part="Pane"][data-detail] .mail-rp.ohead');
      await detail.waitFor();
      const search = page.locator('.k2-ws-main > [data-slot="head"] input[type="search"]');
      await search.fill("Treppe");
      await search.press("Enter");
      await page.waitForURL((url) => url.searchParams.has("searchFrom"));
      expect(["draftView", "revision", "sendContent"].filter((name) => new URL(page.url()).searchParams.has(name))).toEqual([]);
      await detail.waitFor({ state: "detached" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a reader who may write new mail nowhere sees the deed unavailable, with the reason", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1&nowhere=1`);
    try {
      const deed = page
        .locator('[data-k2-part="Pane"][data-detail]')
        .getByRole("button", { name: "Als neue Nachricht übernehmen: Du darfst in keinem Postfach neue Mails schreiben" })
        .first();
      await deed.waitFor();
      expect(await deed.isDisabled()).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  // A draft that waits for an approval and one that left are read in the mailbox too: the approvals before the text,
  // the deed that edits it or opens what it became.
  test("a waiting draft shows its approvals and Edit; a sent one says so and opens its message", async () => {
    const waiting = await open(`${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&draftPage=pending`);
    try {
      const detail = waiting.locator('[data-k2-part="Pane"][data-detail]');
      await detail.getByText("Wartet auf Freigabe").first().waitFor();
      expect(await detail.getByRole("heading", { name: "Freigaben" }).count()).toBe(1);
      expect(await detail.getByRole("link", { name: "Bearbeiten" }).first().getAttribute("href")).toBe(
        "/app/mail/Box001?conversation=Demo05&draft=Drf001",
      );
    } finally {
      await waiting.close();
    }
    const sent = await open(`${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&draftPage=sent`);
    try {
      const detail = sent.locator('[data-k2-part="Pane"][data-detail]');
      await detail.getByText("Gesendet").first().waitFor();
      expect(await detail.getByRole("link", { name: "Nachricht öffnen" }).first().getAttribute("href")).toBe(
        "/app/mail/Box001?conversation=Demo05",
      );
    } finally {
      await sent.close();
    }
  }, 60_000);

  // break-ui on a draft in its mailbox: words without a place to break, two dozen recipients, a dozen files, a very long
  // writer. Every recipient stands whole (the address wraps, Cc and Bcc have their lines), so each can be checked.
  test("a draft read in its mailbox holds the worst a draft brings: nothing sideways, the head keeps its rows, every recipient and file in view", async () => {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      const page = await mailV2Page(browser, server, { viewport: { width, height } });
      const errors = pageErrors(page);
      try {
        await page.goto(`${server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1&review=worst`);
        await page.locator(".mail-rp.ohead h1").waitFor();
        const measured = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const rows = (element: Element) => {
            const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
            return Math.round(element.getBoundingClientRect().height / lineHeight);
          };
          return {
            sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            title: rows(document.querySelector(".mail-rp.ohead h1")!),
            meta: rows(document.querySelector(".mail-rp.ohead .ometa")!),
            // the facts that show: rows (the phone keeps one, a wide head may wrap) and whether each stays inside the head
            factRows: new Set(
              [...document.querySelectorAll<HTMLElement>(".mail-rp.ohead .facts > div")]
                .filter((fact) => fact.getClientRects().length > 0)
                .map((fact) => Math.round(fact.getBoundingClientRect().top)),
            ).size,
            factsInside: [...document.querySelectorAll<HTMLElement>(".mail-rp.ohead .facts > div")]
              .filter((fact) => fact.getClientRects().length > 0)
              .every((fact) => fact.getBoundingClientRect().right <= box(".mail-rp.ohead").right + 0.5),
            files: [...document.querySelectorAll(".mail-rp .att .file")].map((file) => {
              const rect = file.getBoundingClientRect();
              return rect.left >= 0 && rect.right <= window.innerWidth;
            }),
            // every recipient whole: To wraps in its place, Cc and Bcc on their lines, none cut or out of view
            recipients: [...document.querySelectorAll<HTMLElement>(".mail-rp .msg .addr, .mail-rp .msg .rcpt")].map(
              (line) => line.scrollWidth <= line.clientWidth + 0.5 && line.getBoundingClientRect().right <= window.innerWidth + 0.5,
            ),
            named: (() => {
              const text = [...document.querySelectorAll(".mail-rp .msg .addr, .mail-rp .msg .rcpt")]
                .map((line) => line.textContent)
                .join(" ");
              return Array.from({ length: 24 }, (_, index) => text.includes(`empfaenger.${index}.`)).every(Boolean);
            })(),
            // the state is the first fact and is never cut
            stateWhole: (() => {
              const state = document.querySelector<HTMLElement>(".mail-rp.ohead .facts > div:first-child dd")!;
              return state.scrollWidth <= state.clientWidth;
            })(),
          };
        });
        expect({ width, ...measured }).toEqual({
          width,
          sideways: 0,
          title: 1,
          meta: 1,
          factRows: width < 768 ? 1 : Math.min(measured.factRows, 2),
          factsInside: true,
          files: Array.from({ length: 12 }, () => true),
          recipients: [true, true, true],
          named: true,
          stateWhole: true,
        });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  // Valentin 30.11. on this window ("Termin Küche"): the recipients' field started further right than the subject's,
  // and label, chip, placeholder and subject each had their own size. A window's fields are a form: To, Cc, Bcc and
  // Subject start on one edge, and every word in them stands in one type step. In the v2 frame (the mockup's "Neue
  // Nachricht") the fields are rows: their labels stand in one column in the meta step, and Cc and Bcc come as rows of
  // their own from the To row's end.
  for (const width of [1440, 390]) {
    test(`at ${width} px a draft's window starts its fields on one edge and speaks in one type step`, async () => {
      const { MAIL_V2_SEED_ID, mailV2SeedStorage } = await import("./mail-v2.browser-fixture");
      const page = await mailV2Page(browser, server, { viewport: { width, height: width < 768 ? 844 : 900 } });
      const errors = pageErrors(page);
      try {
        await page.addInitScript((entries) => {
          if (window !== window.top || !location.pathname.includes("/compose/local/")) return;
          for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        }, mailV2SeedStorage(MAIL_V2_NOW));
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        await answerReplyApi(page);
        await page.goto(`${server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
        await page.waitForURL(/\/app\/mail\/Box001\?draft=DrfNew$/);
        // the draft's window: the one that shows the seed's recipient
        const draftWindow = page
          .locator(".mail-compose-window")
          .filter({ has: page.locator(".mail-recipient-pill") })
          .first();
        await draftWindow.waitFor();
        await draftWindow.getByRole("button", { name: "Cc", exact: true }).click();
        await draftWindow.locator(".k2-composer-field").nth(4).waitFor();
        await settled(page);
        const seen = await draftWindow.evaluate((frame) => {
          const type = (element: Element | null, pseudo?: string) => {
            if (!element) throw new Error("a part of the draft's fields is missing");
            const style = getComputedStyle(element, pseudo);
            return { size: style.fontSize, line: style.lineHeight, weight: style.fontWeight, color: style.color };
          };
          const left = (element: Element) => Math.round(element.getBoundingClientRect().left * 10) / 10;
          const fields = [...frame.querySelectorAll(".mail-recipient-control, .mail-compose-frame-subject .k2b-input-shell")];
          const [to, cc] = [...frame.querySelectorAll(".mail-compose-frame-recipients .mail-recipient-input > input")];
          /** Where an element's first word starts: its box plus its own inner space. */
          const wordStart = (element: Element) =>
            element.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(element).paddingLeft);
          const firstWords = [
            frame.querySelector(".mail-compose-frame-recipients .mail-recipient-pill"),
            frame.querySelector(".mail-compose-frame-subject input"),
            ...[...frame.querySelectorAll(".mail-recipient-control")]
              .filter((control) => !control.querySelector(".mail-recipient-pill"))
              .map((control) => control.querySelector(".mail-recipient-input > input")),
          ].filter((element): element is Element => element !== null);
          return {
            fields: fields.length,
            lefts: fields.map(left),
            wordStarts: firstWords.map(wordStart),
            labels: [...frame.querySelectorAll(".k2-composer-field-label")].map((label) => ({
              text: label.textContent,
              ...type(label),
            })),
            words: {
              chip: type(frame.querySelector(".mail-recipient-pill")),
              typed: type(to ?? null),
              // beside To's chip the field says nothing, so the placeholder is the empty Cc field's
              placeholder: type(cc ?? null, "::placeholder"),
              subject: type(frame.querySelector(".mail-compose-frame-subject input")),
            },
          };
        });
        // To, Cc, Bcc and Subject
        expect(seen.fields).toBe(4);
        expect(new Set(seen.lefts).size).toBe(1);
        // the first words too: To's chip, the subject and the empty Cc and Bcc start on one edge inside their fields
        expect(seen.wordStarts).toHaveLength(4);
        expect(Math.max(...seen.wordStarts) - Math.min(...seen.wordStarts)).toBeLessThanOrEqual(0.5);
        // the labels: one column, one step (the mockup's meta), one ink
        expect(seen.labels.map((label) => label.text)).toEqual(["Von", "An", "Cc", "Bcc", "Betreff"]);
        expect(new Set(seen.labels.map((label) => `${label.size} ${label.line} ${label.color}`)).size).toBe(1);
        // the words: one size for all; one line for all but the placeholder, whose own box the browser gives `normal`
        const { placeholder, ...written } = seen.words;
        expect(new Set(Object.values(seen.words).map((each) => each.size))).toEqual(new Set([seen.words.subject.size]));
        expect(new Set(Object.values(written).map((each) => each.line))).toEqual(new Set([seen.words.subject.line]));
        expect(new Set(Object.values(seen.words).map((each) => each.weight)).size).toBe(1);
        expect(placeholder.color).not.toBe(written.typed.color);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  // Composer v4 (cloud-dev/mail-composer-v4 v2): "Kurz gesagt" is a flat band in Gustav's plum across the reader, and
  // the reply's band stands right under it. `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review.
  for (const width of [1440, 390] as const)
    test(`at ${width} px the summary is a flat band in Gustav's plum, the reply right under it`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      const shots = process.env.MAIL_V2_SCREENSHOTS;
      try {
        const brief = page.locator('[data-k2-part="Canvas"] .brief');
        await brief.waitFor();
        await settled(page);
        if (shots) await page.screenshot({ path: `${shots}/brief-light-${width}.png` });
        const band = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>('[data-k2-part="Canvas"] .brief')!;
          const box = element.getBoundingClientRect();
          const thread = element.closest(".mail-rp.thread")!.getBoundingClientRect();
          const style = getComputedStyle(element);
          // the AI's colours as the v2 tokens resolve them on this page
          const probe = document.createElement("span");
          probe.style.cssText = "color: var(--k2-ai); background: var(--k2-ai-tint)";
          element.append(probe);
          const ai = getComputedStyle(probe);
          const tokens = { ink: ai.color, tint: ai.backgroundColor };
          probe.remove();
          const title = element.querySelector(".bh b")!;
          const reply = document.querySelector('[data-k2-part="Canvas"] .reply');
          return {
            tone: element.classList.contains("ai"),
            left: box.left - thread.left,
            width: box.width - thread.width,
            radius: style.borderTopLeftRadius,
            side: style.borderLeftWidth,
            under: style.borderBottomWidth,
            tint: style.backgroundColor === tokens.tint,
            ink: getComputedStyle(title).color === tokens.ink,
            // the reply's band begins where the summary's ends
            // (on the phone the resting reply gives way to the reader's foot)
            replyUnder:
              reply && getComputedStyle(reply).display !== "none" ? Math.round(reply.getBoundingClientRect().top - box.bottom) : null,
          };
        });
        expect(band).toEqual({
          tone: true,
          left: 0,
          width: 0,
          radius: "0px",
          side: "0px",
          under: "1px",
          tint: true,
          ink: true,
          replyUnder: width < 768 ? null : 0,
        });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  // Composer v4 (cloud-dev/mail-composer-v4 v2): the reply is a band across the reader with no frame; it grows with
  // its text, the reader scrolls, and the foot with Send stays at the bottom of the view with only a 1 px line.
  // `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review.
  for (const width of [1440, 390] as const)
    test(`at ${width} px the reply is a band across the reader that grows with its text, its foot at the bottom of the view`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      const shots = process.env.MAIL_V2_SCREENSHOTS;
      try {
        await answerReplyApi(page);
        const phone = width < 768;
        if (phone) {
          // A phone's keyboard (iOS) shrinks only the visual viewport; this page's stands in for it, so the test can
          // open a keyboard of a given height (`keyboard(px)`) before the reply's band starts watching it.
          await page.evaluate(() => {
            const visual = Object.assign(new EventTarget(), {
              width: innerWidth,
              height: innerHeight,
              offsetTop: 0,
              offsetLeft: 0,
              scale: 1,
            });
            Object.defineProperty(window, "visualViewport", { configurable: true, get: () => visual });
            Object.assign(window, {
              keyboard: (height: number) => {
                visual.height = innerHeight - height;
                visual.dispatchEvent(new Event("resize"));
              },
            });
          });
          await page.getByRole("toolbar", { name: "Antworten" }).getByRole("button", { name: "Antworten" }).click();
          const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
          await editor.waitFor();
          await editor.click();
          await page.keyboard.type("Guten Tag Herr Brandt,");
        } else {
          // at rest the band already holds the room it writes in
          if (shots) {
            await page.locator('[data-k2-part="Composer"] .k2-composer-signature').waitFor();
            await settled(page);
            await page.screenshot({ path: `${shots}/band-rest-light-${width}.png` });
          }
          await openReply(page, "Guten Tag Herr Brandt,");
        }
        const composer = '[data-k2-part="Canvas"] [data-k2-part="Composer"]';
        await page.locator(`${composer} [data-mail-draft-signature]`).getByText("Tischlerei Solberg & Kramer").waitFor();
        // the phone's foot gives way to the reply's own foot while the reply is written
        if (phone) await page.getByRole("toolbar", { name: "Antworten" }).waitFor({ state: "hidden" });
        await settled(page);
        if (shots) await page.screenshot({ path: `${shots}/band-light-${width}.png` });
        const band = await page.evaluate((selector) => {
          const element = document.querySelector(selector)!;
          const box = element.getBoundingClientRect();
          const thread = element.closest(".mail-rp.thread")!.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            left: box.left - thread.left,
            width: box.width - thread.width,
            radius: style.borderTopLeftRadius,
            side: style.borderLeftWidth,
            under: style.borderBottomWidth,
          };
        }, composer);
        expect(band).toEqual({ left: 0, width: 0, radius: "0px", side: "0px", under: "1px" });

        // the whole writing room takes a click: the empty room under the text and the band's edge focus the text with
        // the caret at its end; nothing gets selected and nothing moves
        for (const where of ["under the text", "at the edge"] as const) {
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await settled(page);
          const spot = await page.evaluate(
            ({ selector, where }) => {
              const element = document.querySelector(selector)!;
              const write = element.querySelector(".k2-composer-write")!.getBoundingClientRect();
              const signature = element.querySelector("[data-mail-draft-signature]")!.getBoundingClientRect();
              return { x: where === "at the edge" ? write.left + 6 : write.left + write.width / 2, y: signature.top - 30 };
            },
            { selector: composer, where },
          );
          const before = await page.locator(composer).boundingBox();
          await page.mouse.click(spot.x, spot.y);
          await settled(page);
          const focus = await page.evaluate((selector) => {
            const active = document.activeElement;
            const selection = getSelection();
            const text = document.querySelector(`${selector} [contenteditable="true"]`)!.textContent ?? "";
            return {
              inText: Boolean(active?.closest(selector) && active.getAttribute("contenteditable") === "true"),
              nothingSelected: selection?.isCollapsed ?? false,
              atEnd: selection?.anchorNode ? (selection.anchorNode.textContent ?? "").length === selection.anchorOffset : false,
              text,
            };
          }, composer);
          expect({ where, ...focus }).toEqual({ where, inText: true, nothingSelected: true, atEnd: true, text: "Guten Tag Herr Brandt," });
          expect(await page.locator(composer).boundingBox()).toEqual(before);
        }

        // a long text: the band grows, nothing in it scrolls, and the foot stands at the bottom of the view
        for (let line = 0; line < 30; line++) {
          await page.keyboard.press("Enter");
          await page.keyboard.type(`Zeile ${line + 1} der langen Antwort.`);
        }
        await settled(page);
        const long = await page.evaluate((selector) => {
          const element = document.querySelector(selector)!;
          const inner = [...element.querySelectorAll<HTMLElement>("*")].filter((node) => {
            const overflow = getComputedStyle(node).overflowY;
            return (overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight + 1;
          });
          let scroller: HTMLElement | null = element.parentElement;
          while (
            scroller &&
            !(["auto", "scroll"].includes(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)
          )
            scroller = scroller.parentElement;
          const bottom = scroller ? Math.min(scroller.getBoundingClientRect().top + scroller.clientHeight, innerHeight) : innerHeight;
          const foot = element.querySelector(".k2-composer-foot")!.getBoundingClientRect();
          const selection = getSelection();
          const caret = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
          return {
            innerScroll: inner.length,
            footAtBottom: Math.abs(foot.bottom - bottom) <= 1,
            line: getComputedStyle(element.querySelector(".k2-composer-foot")!).borderTopWidth,
            shadow: getComputedStyle(element.querySelector(".k2-composer-foot")!).boxShadow,
            caretAboveFoot: caret !== null && caret.bottom <= foot.top + 1,
            // no mask or fade lies over the foot: none on the band or any element around it
            masked: (() => {
              const found: string[] = [];
              for (let node: HTMLElement | null = element.querySelector(".k2-composer-foot"); node; node = node.parentElement) {
                const style = getComputedStyle(node);
                if (style.maskImage !== "none" || style.getPropertyValue("-webkit-mask-image") !== "none") found.push(node.className);
              }
              return found;
            })(),
            // the band is the field: the text being written has no ring of its own, the caret shows the focus
            ring: getComputedStyle(document.activeElement!).outlineStyle,
          };
        }, composer);
        expect(long).toEqual({
          innerScroll: 0,
          footAtBottom: true,
          line: "1px",
          shadow: "none",
          caretAboveFoot: true,
          masked: [],
          ring: "none",
        });
        if (shots) await page.screenshot({ path: `${shots}/band-long-light-${width}.png` });

        if (phone) {
          // the keyboard opens over the lower 300 px: the foot stands right above it, and the next line stays in sight
          await page.evaluate(() => (window as unknown as { keyboard: (height: number) => void }).keyboard(300));
          await page.keyboard.press("Enter");
          await page.keyboard.type("Eine Zeile über der Tastatur.");
          await settled(page);
          const raised = await page.evaluate((selector) => {
            const foot = document.querySelector(`${selector} .k2-composer-foot`)!.getBoundingClientRect();
            const selection = getSelection();
            const caret = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
            return {
              footAboveKeyboard: Math.abs(foot.bottom - (innerHeight - 300)) <= 1,
              caretAboveFoot: caret !== null && caret.bottom <= foot.top + 1 && caret.top >= 0,
            };
          }, composer);
          expect(raised).toEqual({ footAboveKeyboard: true, caretAboveFoot: true });
          if (shots) await page.screenshot({ path: `${shots}/band-keyboard-light-${width}.png` });
        }
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 90_000);
});

// The live states the mockup has no picture of: each measured on its own, so a double line, a line inside one thing
// or a lost edge shows in the state where it appears (Valentin's findings of 23.11. passed the screens above).
describe("Mail on the v2 in its live states", () => {
  /** The lines inside each message: a message's text, attachments and head are one band, closed by its own line. */
  const linesInsideMessages = (page: Page) =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-k2-part="Pane"][data-detail] article')).flatMap((band) =>
        Array.from(band.querySelectorAll("*"))
          .filter((element) => !element.parentElement?.closest("[data-k2-canvas]"))
          .filter((element) => {
            const style = getComputedStyle(element);
            const framed = ["Top", "Right", "Bottom", "Left"].filter(
              (side) => Number.parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0,
            );
            // A divider is one side alone; a framed or rounded box (a tile, a button) is no line.
            return framed.length === 1 && Number.parseFloat(style.borderRadius) === 0;
          })
          .map((element) => `${element.getAttribute("data-k2-part") ?? element.tagName.toLowerCase()} in a message`),
      ),
    );

  test("a thread of several messages: one line between two messages, none above the attachments", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, 2200);
    try {
      await settled(page);
      expect(await page.locator('[data-k2-part="Pane"][data-detail] article [role="group"]').count()).toBe(1);
      expect(await layoutProblems(page)).toEqual([]);
      expect(await linesInsideMessages(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the open composer keeps the place of the resting one and draws no second line", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, 2200);
    try {
      await page.locator(".k2-composer-signature").getByText("Tischlerei Solberg & Kramer").waitFor();
      const resting = await page.locator('[data-k2-part="Composer"]').boundingBox();
      const restingSignature = await page.locator(".k2-composer-signature").boundingBox();
      // the words at rest stand on the line the text starts on once the reply is open
      const restingWords = await page.locator(".k2-composer-start").evaluate((start) => start.getBoundingClientRect().top);
      await page.locator(".k2-composer-start").click();
      await page.locator('[data-k2-part="Canvas"] [contenteditable="true"]').first().waitFor();
      // The seed carries the sender's signature, as the server derives it; the frame shows it once it loaded.
      const signature = page.locator('[data-k2-part="Canvas"] [data-mail-draft-signature]');
      await signature.getByText("Tischlerei Solberg & Kramer").waitFor();
      await settled(page);
      const open = await page.locator('[data-k2-part="Canvas"] [data-k2-part="Composer"]').boundingBox();
      // The signature stands where it stood at rest: the same edge, the same height of the line it starts on, and the
      // same two quiet lines, no block of its own. The resting band keeps the open band's six lines to write in.
      const openSignature = await signature.boundingBox();
      const firstLine = await page
        .locator('[data-k2-part="Canvas"] .cm-line')
        .first()
        .evaluate((line) => line.getBoundingClientRect().top);
      expect(Math.abs(firstLine - restingWords)).toBeLessThanOrEqual(1);
      expect({ left: openSignature?.x, top: openSignature?.y, height: openSignature?.height }).toEqual({
        left: restingSignature?.x,
        top: restingSignature?.y,
        height: restingSignature?.height,
      });
      // The band across the reader, 12 px below the summary, like the resting one. Head and foot keep their height;
      // the only room opening adds is the quote of the answered message, under the signature.
      expect({ left: open?.x, top: open?.y, width: open?.width }).toEqual({ left: resting?.x, top: resting?.y, width: resting?.width });
      // what the quote adds: from the signature's last line to the quote's, with the room around it
      const quote = ((await page.locator('[data-k2-part="Canvas"] .mail-quote-card').boundingBox())?.y ?? 0) - (openSignature?.y ?? 0);
      const quoteBottom = await page
        .locator('[data-k2-part="Canvas"] .mail-quote-card')
        .evaluate((card) => card.getBoundingClientRect().bottom + Number.parseFloat(getComputedStyle(card).marginBottom));
      const added = quoteBottom - ((openSignature?.y ?? 0) + (openSignature?.height ?? 0));
      expect(quote).toBeGreaterThan(0);
      expect(Math.abs((open?.height ?? 0) - (resting?.height ?? 0) - added)).toBeLessThanOrEqual(1);
      const parts = (scope: string) =>
        page.evaluate((selector) => {
          const composer = document.querySelector(selector)!;
          const height = (part: string) => composer.querySelector(part)!.getBoundingClientRect().height;
          return { head: height(".k2-composer-head"), foot: height(".k2-composer-foot") };
        }, scope);
      expect(await parts('[data-k2-part="Canvas"] [data-k2-part="Composer"]')).toEqual({ head: 52, foot: 56 });
      expect(await layoutProblems(page)).toEqual([]);
      expect(await linesInsideMessages(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  const selectionKeepsLayout = async (width: number) => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
    try {
      await page.locator('[data-k2-part="StatusRow"]').getByRole("checkbox").click();
      await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
      await settled(page);
      expect(await layoutProblems(page)).toEqual([]);
    } finally {
      await page.close();
    }
  };
  test("selection mode in the list at 1280 px keeps the v2 layout", () => selectionKeepsLayout(1280), 60_000);
  test("selection mode in the list at 1024 px keeps the v2 layout", () => selectionKeepsLayout(1024), 60_000);

  /**
   * What a narrow place cuts: a button or tab past the edge of its column, and a first line of a list row that wraps
   * instead of ending in "…". Neither is a line or a type role, so the layout measure does not see them.
   */
  const cutOff = (page: Page) =>
    page.evaluate(() => {
      const found: string[] = [];
      for (const control of Array.from(document.querySelectorAll('[data-k2-workspace] :is([data-k2-part="Button"], .k2-tab)'))) {
        const column = control.closest("[data-k2-column]")?.getBoundingClientRect();
        const box = control.getBoundingClientRect();
        if (column && box.width > 0 && (box.right > column.right + 0.5 || box.left < column.left - 0.5))
          found.push(`${control.getAttribute("aria-label") ?? control.textContent?.trim()} runs past its column`);
      }
      for (const line of Array.from(
        document.querySelectorAll('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"] > .k2-row-l1'),
      ))
        if (line.getBoundingClientRect().height > 20.5) found.push(`"${line.textContent?.trim()}" wraps in its row`);
      return found;
    });
  const cutAt = async (width: number, select: boolean) => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
    try {
      if (select) {
        await page.locator('[data-k2-part="StatusRow"]').getByRole("checkbox").click();
        await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
      }
      await settled(page);
      return await cutOff(page);
    } finally {
      await page.close();
    }
  };

  test("at 1440 px nothing is cut: every control within its column, every row's first line on one line", async () => {
    expect(await cutAt(1440, false)).toEqual([]);
  }, 60_000);

  // The StatusRow turns its selection's actions into icons, then "…", by the column's width (#4077).
  test("with a selection the selection's actions fit the list column", async () => {
    expect(await cutAt(1440, true)).toEqual([]);
  }, 60_000);

  // At 1024 px the head's tabs give way to its actions (the Bar's end keeps its room), and a row's first line ends in
  // "…" before its note (#4083).
  test("at 1024 px nothing is cut: the head's actions keep their room, every row's first line on one line", async () => {
    expect(await cutAt(1024, false)).toEqual([]);
  }, 60_000);
});

// Mail's conversation list is a VirtualList (#5064): a big mailbox draws only the rows in view, loads the next page
// near the end, and keeps its place per list (`?many=300`: 300 conversations, 50 to a page).
describe("Mail's windowed conversation list", () => {
  const BIG = `${MAIL_V2_PATH}?many=300`;
  const scroller = (page: Page) => page.locator('[data-k2-part="Pane"] > .k2-scroll:has([data-k2-part="VirtualList"])');
  // all-forms: the rows the window draws, in view or in its overscan, are what stays bounded
  const drawn = (page: Page) => page.locator('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]').count();
  /** The sender of the first conversation whose row stands in the list's view. */
  const topRow = (page: Page) =>
    scroller(page).evaluate((list) => {
      const top = list.getBoundingClientRect().top;
      const rows = [...list.querySelectorAll<HTMLElement>('[data-k2-part="VirtualList"] > .k2-virtual-item [data-k2-part="Row"]')];
      const first = rows.find((row) => row.getBoundingClientRect().bottom > top + 1);
      return first?.querySelector(".k2-row-l1")?.textContent?.trim() ?? null;
    });

  test("a big mailbox draws only the rows in view, each in its three-line slot, and loads the next page near its end", async () => {
    const page = await open(BIG);
    try {
      await row(page, "Kunde 1").first().waitFor();
      expect(await drawn(page)).toBeLessThan(40);
      // each row stands whole in its slot of three lines
      const slots = await page.evaluate(() =>
        [...document.querySelectorAll('[data-k2-part="VirtualList"] > .k2-virtual-item')].slice(0, 5).map((item) => {
          const slot = item.getBoundingClientRect();
          const inner = item.querySelector('[data-k2-part="Row"]')!.getBoundingClientRect();
          return { slot: slot.height, inside: inner.top >= slot.top && inner.bottom <= slot.bottom };
        }),
      );
      expect(slots).toEqual(Array.from({ length: 5 }, () => ({ slot: 73, inside: true })));
      // the second row is the worst case (long words, unread, every mark): it keeps its slot, and nothing runs past it
      const worst = await page.evaluate(() => {
        const item = [...document.querySelectorAll('[data-k2-part="VirtualList"] > .k2-virtual-item')].find((entry) =>
          entry.textContent?.includes("Kunde 2 –"),
        )!;
        const row = item.querySelector('[data-k2-part="Row"]')!.getBoundingClientRect();
        const past = [...item.querySelectorAll<HTMLElement>("*")].filter((part) => {
          const box = part.getBoundingClientRect();
          return box.width > 0 && (box.right > row.right + 0.5 || box.left < row.left - 0.5);
        });
        return {
          slot: item.getBoundingClientRect().height,
          past: past.map((part) => {
            const box = part.getBoundingClientRect();
            return `${part.outerHTML.slice(0, 60)} l${(box.left - row.left).toFixed(1)} r${(box.right - row.right).toFixed(1)}`;
          }),
        };
      });
      expect(worst).toEqual({ slot: 73, past: [] });
      await scroller(page).evaluate((list) => {
        list.scrollTop = list.scrollHeight;
      });
      await row(page, "Kunde 51").first().waitFor();
      await settled(page);
      expect(await drawn(page)).toBeLessThan(40);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the arrow keys walk past the drawn rows: the row they reach stands in view with the focus", async () => {
    const page = await open(BIG);
    try {
      await rowLink(page, "Kunde 1").first().focus();
      for (let step = 0; step < 30; step++) await page.keyboard.press("ArrowDown");
      await settled(page);
      expect(await focusedRow(page)).toContain("Kunde 31");
      const inView = await page.evaluate(() => {
        const box = document.activeElement!.closest('[data-k2-part="Row"]')!.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      });
      expect(inView).toBe(true);
      expect(await drawn(page)).toBeLessThan(40);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Escape from a conversation far down the list returns the focus to its row, in view", async () => {
    const page = await open(BIG);
    try {
      await scroller(page).evaluate((list) => {
        list.scrollTop = 2500;
      });
      await settled(page);
      await rowLink(page, "Kunde 40").first().click();
      await page.waitForURL(/conversation=Many0040/);
      await settled(page);
      // the person clicks into the text they read (the focus leaves the list) and scrolls the list far away: the row is no
      // longer drawn
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await scroller(page).evaluate((list) => {
        list.scrollTop = 0;
      });
      await settled(page);
      expect(await row(page, "Kunde 40").count()).toBe(0);
      await page.keyboard.press("Escape");
      await page.waitForURL((url) => !url.searchParams.has("conversation"));
      await settled(page);
      expect(await focusedRow(page)).toContain("Kunde 40");
      const inView = await scroller(page).evaluate((list) => {
        const view = list.getBoundingClientRect();
        const box = document.activeElement!.closest('[data-k2-part="Row"]')!.getBoundingClientRect();
        return box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5;
      });
      expect(inView).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  /** The pages the list asks for while `act` runs: "1" for the first page, else the cursor. */
  const pagesAsked = async (page: Page, act: () => Promise<void>) => {
    const asked: string[] = [];
    const listen = (request: { url(): string }) => {
      const url = new URL(request.url());
      if (!/\/workspace-(route|list)$/.test(url.pathname)) return;
      asked.push(new URL(url.searchParams.get("href") ?? "/", url).searchParams.get("cursor") ?? "1");
    };
    page.on("request", listen);
    try {
      await act();
    } finally {
      page.off("request", listen);
    }
    return asked;
  };
  /**
   * Brings conversation `n` to the list's top: a drawn row by its own place, else by its slot of 73 px (an offset past
   * the loaded rows stops at their end, where the next page loads).
   */
  const scrollToRow = async (page: Page, n: number) => {
    for (let step = 0; step < 6 && (await topRow(page)) !== `Kunde ${n}`; step++) {
      await scroller(page).evaluate((list, n) => {
        const top = list.getBoundingClientRect().top;
        const drawn = [...list.querySelectorAll<HTMLElement>('[data-k2-part="VirtualList"] > .k2-virtual-item')].find(
          (item) => item.querySelector(".k2-row-l1")?.textContent?.trim() === `Kunde ${n}`,
        );
        const rows = list.querySelector('[data-k2-part="VirtualList"]')!.getBoundingClientRect().top - top;
        list.scrollTop += drawn ? drawn.getBoundingClientRect().top - top : rows + (n - 1) * 73;
      }, n);
      await settled(page);
    }
    expect(await topRow(page)).toBe(`Kunde ${n}`);
  };
  /** The senders of the drawn rows, top to bottom. */
  const drawnSenders = (page: Page) =>
    scroller(page).evaluate((list) =>
      [...list.querySelectorAll<HTMLElement>('[data-k2-part="VirtualList"] > .k2-virtual-item')]
        .sort((one, other) => one.getBoundingClientRect().top - other.getBoundingClientRect().top)
        .map((item) => item.querySelector(".k2-row-l1")?.textContent?.trim() ?? ""),
    );
  /** The big mailbox without `?many=` in its URLs, as a real view's (the fixture server's cookie). */
  const openBigView = async (path = MAIL_V2_PATH) => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    await page.context().addCookies([{ name: "mailV2Many", value: "300", url: server.url }]);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${path}`);
    await waitForMailV2(page);
    return page;
  };

  test("a reload far down the list loads the pages up to its place and comes back to it", async () => {
    const page = await open(BIG);
    try {
      await settled(page);
      await scrollToRow(page, 120);
      const before = await topRow(page);
      const asked = await pagesAsked(page, async () => {
        await page.reload();
        await waitForMailV2(page);
        await row(page, "Kunde 120").first().waitFor();
        await settled(page);
      });
      expect(await topRow(page)).toBe(before);
      // the server sends page 1; the list asks for the two pages to row 120's, and no more
      expect(asked).toEqual(["Many0050", "Many0100"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // New mail on top moves the end of page 1 (the server pages by key, 50 to a page): the conversation that page 1 gives
  // up must not fall between page 1 and the later pages the list keeps (RV6020b).
  test("a live mail reloads page 1 and one bridge page, keeps the later pages and its place, and loses no row", async () => {
    const page = await open(BIG);
    try {
      await settled(page);
      // what new mail stands on top already (the page leaves out the server's mail of earlier tests, page 1 brings it)
      const arrived = await row(page, "Spedition Falk").count();
      await scrollToRow(page, 120);
      const before = await topRow(page);
      const asked = await pagesAsked(page, async () => {
        const bridged = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return /\/workspace-list$/.test(url.pathname) && new URL(url.searchParams.get("href") ?? "/", url).searchParams.has("cursor");
        });
        server.arrive();
        await bridged;
        await settled(page);
      });
      // page 1 now ends one conversation earlier: the bridge page starts after it
      expect(asked).toHaveLength(2);
      expect(asked[0]).toBe("1");
      expect(asked[1]).toMatch(/^Many00[0-4]\d$/);
      expect(await topRow(page)).toBe(before);
      // every conversation around the seam of page 1 and page 2 is there, in order
      await scrollToRow(page, 46);
      const senders = await drawnSenders(page);
      const at = senders.indexOf("Kunde 46");
      expect(senders.slice(at, at + 11)).toEqual(Array.from({ length: 11 }, (_, index) => `Kunde ${46 + index}`));
      // the new mail stands on top
      await scroller(page).evaluate((list) => {
        list.scrollTop = 0;
      });
      await settled(page);
      expect(await row(page, "Spedition Falk").count()).toBeGreaterThan(arrived);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // A kept later page is as old as its load: the person's own change to one of its rows stays past the 30 s a pending
  // change waits for its confirmation, until the row comes on a fresh page (RV6020b).
  test("the person's change to a row far down the list stays after its 30 s and a live mail", async () => {
    const page = await open(BIG);
    try {
      await settled(page);
      await scrollToRow(page, 120);
      const target = () => scroller(page).locator('[data-k2-part="Row"]', { has: page.getByText("Kunde 120", { exact: true }) });
      expect(await target().getAttribute("data-unread")).toBe("");
      await target().click({ button: "right" });
      const acted = page.waitForRequest((request) => request.method() === "POST" && /\/actions$/.test(new URL(request.url()).pathname));
      await page.getByRole("menuitem", { name: "Als gelesen markieren" }).click();
      await acted;
      await settled(page);
      expect(await target().getAttribute("data-unread")).toBeNull();
      // 31 s later on the page's clock: the change no longer waits as a pending one
      await page.evaluate(() => {
        const now = Date.now;
        Date.now = () => now() + 31_000;
      });
      const answered = page.waitForResponse((response) => /\/workspace-(route|list)$/.test(new URL(response.url()).pathname));
      server.arrive();
      await answered;
      await settled(page);
      expect(await target().getAttribute("data-unread")).toBeNull();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a search that closes brings a big list back to its place and loads only the pages up to it", async () => {
    const page = await openBigView();
    try {
      await settled(page);
      await scrollToRow(page, 120);
      const field = page.locator('input[type="search"]').first();
      await field.fill("Anfrage");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "Anfrage");
      await settled(page);
      // the search's own list goes to its top; the list it started from keeps its place
      await scroller(page).evaluate((list) => {
        list.scrollTop = 0;
      });
      await settled(page);
      expect(await topRow(page)).not.toBe("Kunde 120");
      const asked = await pagesAsked(page, async () => {
        await field.fill("");
        await field.press("Enter");
        await page.waitForURL((url) => !url.searchParams.has("q"));
        await row(page, "Kunde 120").first().waitFor();
        await settled(page);
      });
      expect(await topRow(page)).toBe("Kunde 120");
      // the list's page 1, then the two pages to row 120's, and no more (where each starts depends on the new mail that
      // earlier tests brought on top)
      expect(asked).toHaveLength(3);
      expect(asked[0]).toBe("1");
      expect(asked.slice(1).every((cursor) => /^Many\d{4}$/.test(cursor))).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Choosing the list that is shown again keeps its visit, as opening and closing a conversation do; another list of the
  // mailbox starts a visit of its own, at its top (a mailbox chosen again starts at its top, see the mailbox test).
  test("a view chosen again keeps the list's place; another view starts at its top", async () => {
    const page = await open(MAIL_V2_PATH, 1440, 560);
    try {
      const position = () => scroller(page).evaluate((list) => list.scrollTop);
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      const waiting = tabs.getByRole("link", { name: /Wartet auf Antwort/ });
      await waiting.click();
      await page.waitForURL((url) => url.searchParams.get("view") === "waiting");
      await settled(page);
      await scroller(page).evaluate((list) => {
        list.scrollTop = 150;
      });
      await settled(page);
      expect(await position(), "the list really scrolls").toBe(150);
      await waiting.click();
      await settled(page);
      expect(await position(), "the view chosen again keeps its place").toBe(150);
      await tabs.getByRole("link").first().click();
      await page.waitForURL((url) => url.searchParams.get("view") !== "waiting");
      await settled(page);
      expect(await position(), "another view starts at its top").toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a search that closes brings a short list back to the place it left", async () => {
    const page = await open(MAIL_V2_PATH, 1440, 560);
    try {
      const position = () => scroller(page).evaluate((list) => list.scrollTop);
      await scroller(page).evaluate((list) => {
        list.scrollTop = 300;
      });
      await settled(page);
      expect(await position(), "the list really scrolls").toBe(300);
      const before = await topRow(page);
      // a row further down than the first: the search's own list starts with another
      expect(before).not.toBe("Holzwerk Brandt");
      const field = page.locator('input[type="search"]').first();
      await field.fill("Angebot");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await settled(page);
      // the search's own list goes to its top; the list it started from keeps its place
      await scroller(page).evaluate((list) => {
        list.scrollTop = 0;
      });
      await settled(page);
      expect(await position()).toBe(0);
      expect(await topRow(page)).not.toBe(before);
      await field.fill("");
      await field.press("Enter");
      await page.waitForURL((url) => !url.searchParams.has("q"));
      await settled(page);
      expect(await topRow(page)).toBe(before);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});
