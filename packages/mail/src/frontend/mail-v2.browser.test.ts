import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { publishedDetails } from "../../../../scripts/fixtures/panel-references";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../ui/test/browser";
import { mailSharedDraftMessages } from "../lib/draft-document-client";
import { health, operations } from "./_components/mail-operations.test-fixture";
import { summaryState } from "./_components/mail-summary-fixtures";
import { context as mailboxContext } from "./_components/mailbox-settings.test-fixture";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

// Mail's mailbox on the @k2b/ui v2: the real island and controller with the mockup's data. The boxes of its
// parts are the numbers measured in the approved mockup (mail.html, the same frame as the Fibel screen tests), and
// the behaviour is v1's: rows open in place, Escape returns to the row, a live mail keeps the focus and the scroll.
setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

const startReply = async (page: Page) => {
  const start = page.locator(".mail-start");
  if (await start.isVisible()) await start.getByRole("button", { name: "Antworten", exact: true }).click();
  await page.locator(".mail-write [contenteditable=true]").first().waitFor({ timeout: 9000 });
};

const mockup: Record<number, Record<string, [selector: string, box: string]>> = {
  1440: {
    head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "250,1 1125x56"],
    row: ['[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]', "250,57 432x73"],
    // the reader head is `RecordHead` (its measures since #5517; it scrolls away with the thread, cloud-dev/mail-composer-v4 v2)
    // without a row of its own for who reads along (cloud-dev/mail-v3-study v3, V4)
    readerHead: ['[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]', "683,57 692x90"],
    listGrip: ['[data-k2-part="Pane.Split"] .k2-grip', "677,460 11x20"],
  },
  390: {
    head: ['.k2-ws-main > [data-slot="head"] > .k2-bar', "0,0 390x44"],
    row: ['[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]', "0,44 390x73"],
  },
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
const open = async (
  path: string,
  width = 1440,
  height = width < 1024 ? 844 : 900,
  setup?: (page: Page) => Promise<void>,
): Promise<Page> => {
  const page = await mailV2Page(browser, server, { viewport: { width, height } });
  errorsOf.set(page, pageErrors(page));
  await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
  await setup?.(page);
  await page.goto(`${server.url}${path}`);
  await waitForMailV2(page);
  return page;
};
/** A conversation of the list (the reader's message heads are rows too). */
const row = (page: Page, sender: string) =>
  page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]', { hasText: sender });
/** The row's own link that opens its conversation; it takes the focus. */
const rowLink = (page: Page, sender: string) => row(page, sender).locator(":scope > a[href]");
/** Starts a selection as the keys do (Space on a row's link) and waits for the selection bar (mail v3, V2). */
const startSelection = async (page: Page, sender = "Holzwerk Brandt") => {
  await rowLink(page, sender).focus();
  await page.keyboard.press(" ");
  await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
};
/** Starts a selection and selects every shown conversation with the selection bar's box. */
const selectAll = async (page: Page) => {
  await startSelection(page);
  await page.locator('[data-k2-part="StatusRow"]').getByRole("checkbox").click();
};
/** The text of the row that holds the focus. */
const focusedRow = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-k2-part="Row"]')?.textContent ?? "");

describe("Mail on the v2", () => {
  for (const width of [1440, 390])
    test(`windows the inbox and reaches the next page by keyboard at ${width} px`, async () => {
      const page = await open(MAIL_V2_PATH + "?paged", width);
      try {
        await settled(page);
        const list = page.locator('[data-k2-part="VirtualList"]');
        const items = list.getByRole("listitem");
        expect(await items.count()).toBeLessThan(50);
        // all-forms: virtualization must never nest another list or list item, even offscreen.
        expect(await items.getByRole("listitem").count()).toBe(0);
        expect(await list.getByRole("list").count()).toBe(0);
        const next: string[] = [];
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (url.pathname.endsWith("/workspace-list")) next.push(url.searchParams.get("href") ?? "");
        });
        await rowLink(page, "Holzwerk Brandt").press("End");
        await list.locator('[aria-setsize="100"]').first().waitFor({ timeout: 5000 });
        expect(next).toHaveLength(1);
        expect(next[0]).toContain("cursor=next50");
        expect(await focusedRow(page)).toContain("Paged50");
        await page.keyboard.press("End");
        const last = list.locator('[aria-posinset="100"]');
        await last.locator("a:focus").waitFor({ timeout: 5000 });
        await settled(page);
        expect(await focusedRow(page)).toContain("Paged100");
        await last.getByRole("link").click({ trial: true, timeout: 5000 });
        expect(await items.count()).toBeLessThan(50);
        expect(await list.locator('[aria-posinset="1"]').count()).toBe(0);
        await page.keyboard.press("Home");
        await rowLink(page, "Holzwerk Brandt").and(page.locator(":focus")).waitFor({ timeout: 5000 });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const activation of ["click", "Enter"])
    test(`a failed continuation keeps the inbox and retries at the same cursor by ${activation}`, async () => {
      const page = await open(MAIL_V2_PATH + "?paged");
      try {
        const requests: string[] = [];
        await page.route("**/Box001/workspace-list?*", (route) => {
          requests.push(new URL(route.request().url()).searchParams.get("href") ?? "");
          return requests.length === 1 ? route.fulfill({ status: 503 }) : route.continue();
        });
        await rowLink(page, "Holzwerk Brandt").press("End");
        const list = page.locator('[data-k2-part="VirtualList"]');
        const retry = list.getByRole("button", { name: "Erneut versuchen", exact: true });
        await retry.waitFor({ timeout: 5000 });
        expect(await focusedRow(page)).toContain("Paged50");
        if (activation === "Enter") await retry.press("Enter");
        else await retry.click();
        await list.locator('[aria-posinset="51"] a:focus').waitFor({ timeout: 5000 });
        expect(await focusedRow(page)).toContain("Paged51");
        expect(requests).toHaveLength(2);
        expect(requests[0]).toContain("cursor=next50");
        expect(requests[1]).toBe(requests[0]);
        expect(await retry.count()).toBe(0);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const width of [1440, 390])
    test(`closing the reader reveals a conversation outside the first window at ${width} px`, async () => {
      const page = await open(MAIL_V2_PATH + "?paged", width);
      try {
        await rowLink(page, "Holzwerk Brandt").press("End");
        const list = page.locator('[data-k2-part="VirtualList"]');
        await list.locator('[aria-setsize="100"]').first().waitFor({ timeout: 5000 });
        const link = list.locator('[aria-posinset="50"] a');
        await link.press("Enter");
        await page.waitForURL(/conversation=Paged50/, { timeout: 5000 });
        const reader = page.locator('[data-k2-part="Pane"][data-detail]');
        await reader.waitFor({ timeout: 5000 });
        if (width === 390) await reader.getByRole("link", { name: "Alle E-Mails", exact: true }).click({ timeout: 5000 });
        else {
          // Move focus into the reader first. A virtual list keeps a focused row mounted even when it scrolls out.
          await reader.getByRole("button").first().focus({ timeout: 5000 });
          await settled(page);
          await page.locator('[data-scroll-preserve^="mail-list-"]').evaluate((pane) => {
            pane.scrollTop = 0;
          });
          await link.waitFor({ state: "detached", timeout: 5000 });
          await page.keyboard.press("Escape");
        }
        await page.waitForURL((url) => !url.searchParams.has("conversation"), { timeout: 5000 });
        await link.and(page.locator(":focus")).waitFor({ timeout: 5000 });
        await settled(page);
        const hit = await link.evaluate((a) => {
          // The empty anchor's ::after covers the whole row. Hit the visible subject beneath it.
          const row = a.closest('[data-k2-part="Row"]')!;
          const box = row.querySelector(".k2-row-l2")!.getBoundingClientRect();
          const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return {
            clickable: a.contains(at),
            hit: at?.className,
            subject: box.toJSON(),
            row: row.getBoundingClientRect().toJSON(),
            offset: row.closest("[data-scroll-preserve]")?.scrollTop,
          };
        });
        expect(hit, "the returned row is visible and clickable").toMatchObject({ clickable: true });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const pane of [false, true])
    test(`message previews stay open across the gap ${pane ? "beside the reader" : "in the table"}`, async () => {
      const page = await open(`${MAIL_V2_PATH}?longParticipant=1${pane ? "&conversation=Demo01" : ""}`);
      try {
        await settled(page);
        const item = row(page, "Jonas Hartwig");
        expect((await item.boundingBox())!.height).toBe(pane ? 73 : 48);
        expect(await item.getByRole("link").count()).toBe(1);
        const tagged = row(page, "Holzwerk Brandt");
        await tagged.locator(".k2-chip").first().waitFor({ state: "visible" });
        await tagged
          .locator(".k2-row-marks")
          .getByText("Wartet", { exact: true })
          .waitFor({ state: pane ? "hidden" : "visible" });
        const type = (el: Element) => {
          const s = getComputedStyle(el);
          return [s.fontSize, s.lineHeight, s.fontWeight, s.color];
        };
        expect(await item.locator(".k2-row-l2").evaluate(type)).toEqual(["13px", "20px", "600", "rgb(27, 30, 36)"]);
        expect(await item.locator(".k2-row-l3").evaluate(type)).toEqual(["12.5px", "20px", "400", "rgb(98, 102, 111)"]);
        if (pane) {
          const subject = page.locator(".k2-record-title[data-clamp]");
          expect(await subject.evaluate(type)).toEqual(["18px", "24px", "600", "rgb(27, 30, 36)"]);
          expect(await subject.evaluate((el) => Number.parseFloat(getComputedStyle(el).letterSpacing))).toBeCloseTo(-0.4, 2);
          const ink = (el: Element) => getComputedStyle(el).color;
          const head = page.locator('[data-k2-part="RecordHead"]');
          expect(await head.locator(".ti-messages").evaluate(ink)).toBe("rgb(43, 47, 54)");
          expect(await head.locator(".ti-plus").evaluate(ink)).toBe("rgb(76, 80, 89)");
          const addTag = head.getByRole("button", { name: "Tag", exact: true });
          expect(await addTag.evaluate(type)).toEqual(["12px", "20px", "500", "rgb(76, 80, 89)"]);
          expect(await addTag.evaluate((el) => getComputedStyle(el).columnGap)).toBe("2px");
          expect(await head.getByText("Wartet auf Antwort", { exact: true }).evaluate(ink)).toBe("rgb(27, 30, 36)");
          expect(await head.getByText("Mira Solberg", { exact: true }).evaluate(ink)).toBe("rgb(98, 102, 111)");
        }
        const preview = page.getByRole("tooltip");
        for (const [part, text] of [
          [".k2-row-title", "jonas.hartwig@example.org"],
          [".k2-row-l2", "Nachlass für die zweite Lieferung"],
        ] as const) {
          const field = item.locator(part);
          await hoverInPlace(field);
          await preview.filter({ hasText: text }).waitFor({ timeout: 5000 });
          await hoverInPlace(preview);
          await page.waitForTimeout(300);
          expect(await preview.textContent()).toContain(text);
          await page.keyboard.press("Escape");
          await preview.waitFor({ state: "hidden", timeout: 3000 });
        }
        expect(await item.locator(".k2-row-l3").getAttribute("data-slot")).toBeNull();
        expect(await row(page, "Bauhof Nordtal").locator(".k2-row-title").getAttribute("data-slot")).toBeNull();
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const [width, path] of [
    [1440, ""],
    [1440, "?conversation=Demo01"],
    [390, ""],
  ] as const)
    test(`the avatar stays beside the selection box at ${width}px ${path}`, async () => {
      const page = await open(MAIL_V2_PATH + path, width);
      try {
        await settled(page);
        const item = row(page, "Jonas Hartwig");
        const face = item.locator(".k2-row-lead > .k2-av");
        const box = item.getByRole("checkbox");
        const toggle = item.getByRole("button", { name: /Als gelesen markieren/ });
        const before = (await face.boundingBox())!;
        await hoverInPlace(item);
        await settled(page);
        expect(await face.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
        expect(await face.boundingBox()).toEqual(before);
        const check = (await box.boundingBox())!;
        const read = (await toggle.boundingBox())!;
        expect(check.x + check.width).toBeLessThanOrEqual(read.x + 0.5);
        expect(check.width).toBeGreaterThanOrEqual(24);
        expect(read.x).toBeCloseTo(before.x, 0);
        await box.click({ timeout: 5000 });
        await settled(page);
        expect(await box.isChecked()).toBe(true);
        const bar = page.locator('[data-k2-part="StatusRow"][data-selecting]');
        const all = bar.getByRole("checkbox");
        const center = async (control: Locator) =>
          control.evaluate((el) => {
            const rect = el.closest(".k2-mark")!.getBoundingClientRect();
            return rect.left + rect.width / 2;
          });
        expect(await center(all)).toBeCloseTo(await center(box), 1);
        const done = bar.getByRole("button", { name: "Erledigt", exact: true });
        expect(await done.getAttribute("title")).toBeNull();
        expect(await done.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");
        const action = await done.elementHandle();
        await all.check();
        expect(await action?.evaluate((el) => el.isConnected)).toBe(true);
        await hoverInPlace(done);
        const tip = page.getByRole("tooltip").filter({ hasText: "Erledigt" });
        if (path || width < 600) await tip.waitFor({ timeout: 3500 });
        else {
          await page.waitForTimeout(650);
          expect(await tip.count()).toBe(0);
        }
        await page.keyboard.press("Escape");
        await settled(page);
        expect(await face.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
        expect(new URL(page.url()).search).toBe(path);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("the read dot acts only on its conversation and leaves the reader closed", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const item = row(page, "Jonas Hartwig");
      const action = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/actions"), { timeout: 5000 });
      await item.getByRole("button", { name: /Als gelesen markieren/ }).click({ timeout: 5000 });
      const sent = await action;
      expect(new URL(sent.url()).pathname.endsWith("/mailboxes/Box001/conversations/Demo02/actions")).toBe(true);
      expect(sent.postDataJSON()).toMatchObject({ kind: "change_state", change: { addFlags: ["seen"] } });
      expect(new URL(page.url()).search).toBe("");
      expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the list adapts without a layout switch and the unread filter uses its real route", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const head = page.locator('.k2-ws-main > [data-slot="head"]');
      const unread = head.getByRole("link", { name: /^Ungelesen/ });
      const href = new URL((await unread.getAttribute("href"))!, page.url());
      expect(JSON.parse(href.searchParams.get("search")!)).toEqual({ expression: { type: "unread" }, sort: "newest" });
      const layout = head.locator(".ti-table, .ti-layout-sidebar-right");
      expect(await layout.count()).toBe(0);
      await rowLink(page, "Holzwerk Brandt").click();
      await page.waitForURL(/conversation=Demo01/);
      expect(await layout.count()).toBe(0);
      await page.goBack();
      await page.waitForURL((url) => !url.searchParams.has("conversation"));
      await unread.click();
      await page.waitForURL(href.href);
      await settled(page);
      expect(await unread.getAttribute("aria-current")).toBe("page");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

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

  for (const [width, path] of [
    [1440, MAIL_V2_PATH],
    [1440, MAIL_V2_PATH + "?folder=Sent1"],
    [1440, MAIL_V2_PATH + "?folder=Sent1&conversation=Demo01"],
    [2112, MAIL_V2_PATH + "?conversation=Demo01"],
    [1440, MAIL_V2_PATH + "?conversation=Demo01"],
    [390, MAIL_V2_PATH],
  ] as const)
    test(`the server and hydrated list agree at ${width} px on ${path}`, async () => {
      const page = await mailV2Page(browser, server, { viewport: { width, height: 820 } });
      try {
        // Hold the island imports, leaving document loading and WebKit's font readiness free to finish.
        await page.addInitScript(() => {
          Object.assign(window, {
            mailV2Hydration: new Promise<void>((resolve) => window.addEventListener("hydrate-mail", () => resolve())),
          });
        });
        await page.goto(server.url + path);
        const field = page.locator('input[type="search"]:visible');
        const first = row(page, "Holzwerk Brandt");
        const dimensions = async () => [await field.boundingBox(), await first.boundingBox()];
        await first.waitFor({ timeout: 5000 });
        await settled(page);
        const initial = await dimensions();
        expect(initial[0]).not.toBeNull();
        await page.evaluate(() => window.dispatchEvent(new Event("hydrate-mail")));
        await waitForMailV2(page);
        await settled(page);
        expect(await dimensions()).toEqual(initial);
        expect(await page.locator('input[type="search"]').count()).toBe(1);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a waited sync confirms completion before refreshing and a failed sync offers Retry", async () => {
    const page = await open(MAIL_V2_PATH + "?admin=1");
    const keys: string[] = [];
    const calls: string[] = [];
    const held = Promise.withResolvers<void>();
    try {
      await page.route("**/Box001/commands", async (route) => {
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({ kind: "sync_mailbox", wait: true });
        keys.push(body.idempotencyKey);
        calls.push("queue");
        await route.fulfill({ json: { id: "sync-id", state: "queued", result: {} } });
      });
      await page.route("**/commands/sync-id", async (route) => {
        calls.push("status");
        await held.promise;
        await route.fulfill({
          json: { id: "sync-id", state: "confirmed", result: keys.length === 1 ? { reason: "paused" } : { queuedFolders: 2 } },
        });
      });
      await page.route(/\/workspace-(route|list)\?/, async (route) => {
        calls.push("list");
        await route.continue();
      });
      const action = page.getByRole("button", { name: "Nachrichten abrufen", exact: true });
      const request = page.waitForRequest("**/commands/sync-id");
      await action.click({ timeout: 5000 });
      await request;
      expect(await action.getAttribute("aria-busy")).toBe("true");
      expect(calls).toEqual(["queue", "status"]);
      const success = page.locator("[data-k2b-toast]", { hasText: "Nachrichten aktualisiert" });
      expect(await success.count()).toBe(0);
      held.resolve();
      await page.getByRole("button", { name: "Erneut versuchen" }).click({ timeout: 5000 });
      await page.locator('.k2-nav-primary [aria-busy="true"]').waitFor({ state: "hidden", timeout: 10000 });
      await success.waitFor({ timeout: 5000 });
      expect(calls).toEqual(["queue", "status", "queue", "status", "list"]);
      expect(keys[0]).not.toBe(keys[1]);
    } finally {
      held.resolve();
      await page.close();
    }
  }, 60_000);

  test("Retry reuses a sync after a lost response and only reloads after confirmation", async () => {
    const page = await open(MAIL_V2_PATH + "?admin=1");
    const keys: string[] = [];
    let reads = 0;
    try {
      await page.route("**/Box001/commands", async (route) => {
        keys.push(route.request().postDataJSON().idempotencyKey);
        if (keys.length === 1) return route.abort();
        await route.fulfill({ json: { id: "sync-id", state: "confirmed", result: { queuedFolders: 2 } } });
      });
      await page.route(/\/workspace-route\?/, async (route) => {
        if (++reads === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
        await route.continue();
      });
      const retry = (message: string) =>
        page.locator("[data-k2b-toast]", { hasText: message }).getByRole("button", { name: "Erneut versuchen" });
      await page.getByRole("button", { name: "Nachrichten abrufen", exact: true }).click();
      await retry("Der Abruf konnte nicht bestätigt werden.").click({ timeout: 5000 });
      await retry("Die Nachrichten konnten nicht aktualisiert werden.").click({ timeout: 5000 });
      await page.locator('.k2-nav-primary [aria-busy="true"]').waitFor({ state: "hidden", timeout: 10000 });
      expect(keys[0]).toBeTruthy();
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(reads).toBe(2);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("refresh keeps focus and turns the arrows in place while the mailbox reloads", async () => {
    const page = await open(MAIL_V2_PATH, 1440);
    const held = Promise.withResolvers<void>();
    try {
      await page.route(/\/workspace-(route|list)\?/, async (route) => {
        await held.promise;
        await route.continue();
      });
      const action = page.getByRole("button", { name: "Nachrichten aktualisieren", exact: true });
      await row(page, "Jonas Hartwig").getByRole("checkbox").check();
      const done = page.locator("[data-selecting]").getByRole("button", { name: "Erledigt", exact: true });
      const original = await done.elementHandle();
      const arrows = action.locator('[data-name="refresh"]');
      await settled(page);
      const before = await arrows.boundingBox();
      await action.focus();
      await action.press("Enter");
      await page.locator('.k2-nav-primary [aria-busy="true"]').waitFor();
      expect(await done.isEnabled()).toBe(true);
      expect(await original?.evaluate((el) => el.isConnected)).toBe(true);
      expect(await arrows.evaluate((el) => getComputedStyle(el).animationName)).toBe("k2-spin");
      expect(await arrows.evaluate((el) => getComputedStyle(el).animationDirection)).toBe("reverse");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await settled(page);
      expect(await arrows.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
      expect(await arrows.boundingBox()).toEqual(before);
      expect(await action.evaluate((el) => el === document.activeElement)).toBe(true);
      held.resolve();
      await page.locator('.k2-nav-primary [aria-busy="true"]').waitFor({ state: "hidden" });
      expect(await original?.evaluate((el) => el.isConnected)).toBe(true);
      expect(await arrows.boundingBox()).toEqual(before);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      held.resolve();
      await page.close();
    }
  }, 60000);

  test("a short refresh and a longer refresh both finish the current reverse turn", async () => {
    const page = await open(MAIL_V2_PATH);
    const action = page.getByRole("button", { name: "Nachrichten aktualisieren", exact: true });
    const arrows = action.locator('[data-name="refresh"]');
    try {
      await settled(page);
      const initial = await arrows.boundingBox();
      const rowBefore = await row(page, "Holzwerk Brandt").boundingBox();
      await arrows.evaluate((icon) => {
        icon.addEventListener("animationiteration", () => {
          icon.setAttribute("data-rounds", String(Number(icon.getAttribute("data-rounds")) + 1));
        });
      });
      for (const turns of [0, 1]) {
        const finish = Promise.withResolvers<void>();
        const route = /\/workspace-route\?/;
        await page.route(
          route,
          async (request) => {
            await finish.promise;
            await request.continue();
          },
          { times: 1 },
        );
        try {
          await arrows.evaluate((icon) => icon.setAttribute("data-rounds", "0"));
          await action.click();
          if (!turns) finish.resolve();
          await page.locator(".k2-nav-primary [data-turning]").waitFor({ timeout: 5000 });
          if (turns) await page.locator('.k2-nav-primary [data-rounds="1"]').waitFor({ timeout: 5000 });
        } finally {
          finish.resolve();
        }
        await page.locator(".k2-nav-primary [data-turning]").waitFor({ state: "detached", timeout: 5000 });
        expect(Number(await arrows.getAttribute("data-rounds"))).toBeGreaterThan(turns);
        expect(await arrows.boundingBox()).toEqual(initial);
        expect(await row(page, "Holzwerk Brandt").boundingBox()).toEqual(rowBefore);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a panel follows the committed reader and never a selected row", async () => {
    const page = await open(MAIL_V2_PATH, 2112);
    try {
      expect(await page.evaluate(publishedDetails)).toEqual([]);
      const link = rowLink(page, "Holzwerk Brandt");
      const href = await link.getAttribute("href");
      if (!href) throw new Error("Missing mail link");
      const id = new URL(href, page.url()).searchParams.get("conversation");
      if (!id) throw new Error("Missing conversation ID");
      await link.focus();
      await page.keyboard.press("Space");
      expect(await page.evaluate(publishedDetails)).toEqual([]);
      await page.keyboard.press("Escape");
      await link.click();
      await page.waitForURL(/conversation=/);
      expect(await page.evaluate(publishedDetails)).toEqual([{ type: "mail.conversation", id }]);
      await page.goBack();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has("conversation"));
      await page.locator('[data-k2-part="Pane"][data-detail]').waitFor({ state: "hidden" });
      expect(await page.evaluate(publishedDetails)).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a wide inbox keeps the same search and row heights beside a conversation until the seam moves", async () => {
    const page = await open(MAIL_V2_PATH, 2112);
    try {
      const field = page.locator('.k2-ws-main > [data-slot="head"] input[type="search"]');
      const dimensions = async () => {
        await field.waitFor({ timeout: 5000 });
        await settled(page);
        const box = (await field.boundingBox())!;
        const item = (await row(page, "Holzwerk Brandt").boundingBox())!;
        return { searchTop: box.y, height: box.height, top: item.y, row: item.height };
      };
      const before = await dimensions();
      await row(page, "Holzwerk Brandt").click();
      await page.locator('[data-k2-part="Pane"][data-detail]').waitFor({ timeout: 5000 });
      expect(await dimensions()).toEqual(before);
      const grip = page.locator('[data-k2-part="Pane.Split"] .k2-grip').first();
      const loads: string[] = [];
      page.on("request", (request) => {
        if (/\/workspace-|\/received-per-day/.test(request.url())) loads.push(request.url());
      });
      await grip.press("Home");
      await field.waitFor({ state: "visible", timeout: 5000 });
      await settled(page);
      expect((await row(page, "Holzwerk Brandt").boundingBox())!.height).toBeGreaterThan(before.row);
      await grip.press("Enter");
      expect(await dimensions()).toEqual(before);
      expect(loads).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  // The date is the row's last column: it always stands whole inside its row, also a long German date of another year,
  // in the list's one-line table form (1440 and 1100 px without an open conversation) and in its three lines (#6215).
  for (const [width, path] of [
    [1440, `${MAIL_V2_PATH}?aged=1`],
    [1100, `${MAIL_V2_PATH}?aged=1`],
    [1000, `${MAIL_V2_PATH}?aged=1`],
    [834, `${MAIL_V2_PATH}?aged=1`],
    [1440, `${MAIL_V2_PATH}?aged=1&conversation=Demo01`],
    [390, `${MAIL_V2_PATH}?aged=1`],
  ] as const)
    test(`shows every row's whole date at ${width} px${path.includes("conversation") ? " beside the reader" : ""}`, async () => {
      const page = await open(path, width);
      try {
        await settled(page);
        const dates = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]')].map(
            (row) => {
              const time = row.querySelector<HTMLElement>(":scope > .k2-row-time")!;
              const text = document.createRange();
              text.selectNodeContents(time);
              const end = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
              return { text: time.textContent, overflow: Math.round(text.getBoundingClientRect().right - end) };
            },
          ),
        );
        expect(dates.length).toBeGreaterThan(0);
        expect(dates.filter((date) => date.text?.endsWith("2025"))).toHaveLength(dates.length);
        expect(dates.filter((date) => date.overflow > 0)).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  // A mailbox mixes today's times with older dates: in the table form the time column is as wide for both, so the
  // preview and the marks end on one edge from row to row (#6215). Under 64rem the rows stack on three lines (#6216).
  for (const [width, table] of [
    [1440, true],
    [1100, true],
    [1000, false],
  ] as const)
    test(`${table ? "keeps the table's columns under each other" : "stacks the rows"} at ${width} px when times and dates of another year mix`, async () => {
      const page = await open(`${MAIL_V2_PATH}?aged=mixed`, width);
      try {
        await settled(page);
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]')].map(
            (row) => {
              const box = (selector: string) => row.querySelector<HTMLElement>(selector)?.getBoundingClientRect() ?? null;
              const time = row.querySelector<HTMLElement>(":scope > .k2-row-time")!;
              const text = document.createRange();
              text.selectNodeContents(time);
              const end = row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight);
              return {
                time: time.textContent ?? "",
                // the parts stand centred on one line, so the title and the preview share their middle within a pixel
                oneLine:
                  Math.abs(box(".k2-row-l1")!.y + box(".k2-row-l1")!.height / 2 - (box(".k2-row-l3")!.y + box(".k2-row-l3")!.height / 2)) <=
                  1,
                preview: Math.round(box(".k2-row-l3")!.right),
                marks: box(".k2-row-marks") ? Math.round(box(".k2-row-marks")!.right) : null,
                overflow: Math.round(text.getBoundingClientRect().right - end),
              };
            },
          ),
        );
        // both kinds stand in the list: times of today and dates of another year
        expect(rows.some((row) => /^\d{2}:\d{2}$/.test(row.time))).toBe(true);
        expect(rows.some((row) => row.time.endsWith("2025"))).toBe(true);
        expect(rows.filter((row) => row.oneLine !== table)).toEqual([]);
        expect(rows.filter((row) => row.overflow > 0)).toEqual([]);
        if (table) {
          expect(new Set(rows.map((row) => row.preview)).size).toBe(1);
          expect(new Set(rows.flatMap((row) => (row.marks === null ? [] : [row.marks]))).size).toBe(1);
        }
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const [width, reader] of [
    [320, false],
    [390, false],
    [1100, false],
    [1440, true],
    [2112, true],
  ] as const)
    test(`a busy draft keeps its marks and text separate at ${width} px${reader ? " beside the reader" : ""}`, async () => {
      const page = await open(`${MAIL_V2_PATH}?aged=1&busyDraft=1${reader ? "&conversation=Demo01" : ""}`, width);
      try {
        if (reader) await page.locator('[data-k2-part="Pane"][data-detail]').waitFor();
        const draft = row(page, "Architekturbüro Winter");
        await draft.scrollIntoViewIfNeeded();
        for (const selecting of [false, true]) {
          if (selecting) await startSelection(page, "Architekturbüro Winter");
          await settled(page);
          const layout = await draft.evaluate((entry) => {
            const part = (selector: string) => entry.querySelector<HTMLElement>(selector)!;
            const cells = ["lead", "l1", "l2", "l3", "time", "marks"].map((key) => part(`.k2-row-${key}`).getBoundingClientRect());
            const collision = cells.some((a, i) =>
              cells
                .slice(i + 1)
                .some(
                  (b) =>
                    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1,
                ),
            );
            const marks = part(".k2-row-marks").getBoundingClientRect();
            const label = part('[data-tone="draft"]');
            const text = document.createRange();
            text.selectNodeContents(label);
            const word = text.getBoundingClientRect();
            return {
              collision,
              hasWidth: cells.every((cell) => cell.width > 0),
              subjectClipped: part(".k2-row-l2").scrollWidth > part(".k2-row-l2").clientWidth,
              draft: label.textContent,
              wholeWord:
                text.getClientRects().length === 1 && word.width > 0 && word.left >= marks.left - 1 && word.right <= marks.right + 1,
              overflow: entry.scrollWidth > entry.clientWidth,
              avatar: getComputedStyle(part(".k2-row-lead > .k2-av")).opacity,
              box: getComputedStyle(part(".k2-row-lead > .k2-mark")).opacity,
            };
          });
          expect(layout).toEqual({
            collision: false,
            hasWidth: true,
            subjectClipped: true,
            draft: "Entwurf",
            wholeWord: true,
            overflow: false,
            avatar: "1",
            box: "1",
          });
          expect(await draft.textContent()).toContain("Rechnung");
          expect(await draft.textContent()).toContain("Wartet");
          expect(await draft.getByRole("checkbox").isChecked()).toBe(selecting);
        }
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
      expect(await page.getByRole("button", { name: /Anhänge.*2/ }).count()).toBe(0);
      expect(await page.getByText("Angebot-4471.pdf").count()).toBe(0);
      await page.locator('[data-letter="DemoMsg3"] .mh .end').getByRole("button").last().click();
      await page.getByRole("menuitem", { name: "Als Text kopieren", exact: true }).waitFor();
      expect(await page.getByRole("menuitem", { name: "Alle herunterladen", exact: true }).count()).toBe(0);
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
      // The first message loads its own font and reports its height after the mailbox mounts.
      // Let the reader apply it before pressing the next message's action, which moves with it.
      await page
        .frameLocator('iframe[title="Inhalt der E-Mail"]')
        .first()
        .locator("#mail-message-root")
        .evaluate(async (root) => {
          await root.ownerDocument.fonts.ready;
        });
      await settled(page);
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

  // The mailbox's assignable people come with an open conversation only; each row brings its own assignees, so a list
  // with no conversation open names them too, on the server and after a route in place (#6133).
  test("a row names its assignee with no conversation open, from the server on and after a view opened in place", async () => {
    const html = await (await fetch(`${server.url}${MAIL_V2_PATH}`)).text();
    expect(html).toContain('aria-label="Frieda Thal"');
    expect(html).not.toContain("Unbekannte Person");
    const page = await open(MAIL_V2_PATH);
    try {
      await settled(page);
      expect(await row(page, "Petra Lindqvist").getByRole("img", { name: "Frieda Thal" }).count()).toBe(1);
      expect(await row(page, "Holzwerk Brandt").getByRole("img", { name: "Mira Solberg" }).count()).toBe(1);
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      await page
        .locator('[data-k2-workspace] [data-k2-part="Tabs"]')
        .getByRole("link", { name: /^Warten/ })
        .click();
      await page.waitForURL(/view=waiting/);
      await settled(page);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(await row(page, "Petra Lindqvist").getByRole("img", { name: "Frieda Thal" }).count()).toBe(1);
      expect(await page.getByRole("img", { name: "Unbekannte Person" }).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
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
      const length = await invalid.evaluate(() => history.length);
      const documents: string[] = [];
      invalid.on("request", (request) => {
        if (request.isNavigationRequest()) documents.push(request.url());
      });
      await clear.press("Enter");
      await invalid.waitForURL((url) => !url.searchParams.has("q"));
      expect(await invalid.evaluate(() => history.length)).toBe(length);
      expect(documents).toEqual([]);
      expect(errorsOf.get(invalid)).toEqual([]);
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

  test("a newer mailbox takes over while the first conversation is still loading", async () => {
    const page = await open(MAIL_V2_PATH);
    const first = Promise.withResolvers<Route>();
    try {
      await page.route("**/workspace-detail/Demo01**", (route) => first.resolve(route));
      await rowLink(page, "Holzwerk Brandt").click();
      const request = await first.promise;
      expect(await page.locator("html[data-nav-pending]").count()).toBe(1);
      await page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box002?inbox=1"]').click();
      await page.locator('[data-scroll-preserve="mail-list-Box002"]').waitFor();
      await request.fulfill({ status: 503 });
      await settled(page);
      expect(new URL(page.url()).pathname).toBe("/app/mail/Box002");
      expect(await page.locator("html[data-nav-pending]").count()).toBe(0);
      expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a failed mailbox switch keeps the committed list and retries without a document request", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      await page.route("**/Box002/workspace-route?*", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box002?inbox=1"]').click();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor({ timeout: 5000 });
      expect(new URL(page.url()).pathname).toBe(MAIL_V2_PATH);
      await row(page, "Holzwerk Brandt").waitFor({ state: "visible" });
      await retry.click();
      await page.waitForURL(/Box002\?inbox=1$/);
      expect(documents).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a failed Back to another mailbox can retry in the same history entry", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      const second = "/app/mail/Box002?inbox=1";
      const list = (id: string) => page.locator(`[data-scroll-preserve="mail-list-${id}"]`);
      await page.locator(`[data-k2-part="Nav"] a[href="${second}"]`).click();
      await list("Box002").waitFor();
      await page.route("**/Box001/workspace-route?*", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.goBack();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor({ timeout: 5000 });
      expect(page.url()).toBe(server.url + second);
      await list("Box002").waitFor({ state: "visible" });
      await retry.click();
      await list("Box001").waitFor({ timeout: 5000 });
      expect(page.url()).toBe(server.url + MAIL_V2_PATH);
      await page.goForward();
      await list("Box002").waitFor({ timeout: 5000 });
      expect(page.url()).toBe(server.url + second);
      expect(documents).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Automations and Back swap compatible pages and the returning inbox is interactive", async () => {
    const page = await open(MAIL_V2_PATH + "?permission=admin");
    try {
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      await page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box001/code"]').click({ timeout: 5000 });
      await page.waitForURL(/Box001\/code$/, { timeout: 5000 });
      await page.getByText("Trägt neue Lieferavise ein", { exact: true }).first().waitFor({ timeout: 8000 });
      await page.goBack();
      await rowLink(page, "Holzwerk Brandt").click({ timeout: 8000 });
      await page.waitForURL(/conversation=Demo01/, { timeout: 5000 });
      expect(documents).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 40000);

  test("Automations waits for the draft save before replacing the workspace", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    const save = Promise.withResolvers<void>();
    try {
      await answerReplyApi(page);
      await page.route("**/Box001/drafts/DrfNew", async (route) => {
        if (route.request().method() === "PUT") await save.promise;
        await route.fallback();
      });
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose&permission=admin`);
      await waitForMailV2(page);
      const draft = page.locator('[data-mail-compose-window="DrfNew"]');
      const subject = draft.locator(".k2-composer-field").nth(2).locator("input");
      await subject.fill("Liefertermin");
      const code = page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box001/code"]');
      await code.click({ timeout: 5000 });
      await page.getByText("Speichere oder schließe den Entwurf vor dem Seitenwechsel.").waitFor({ timeout: 5000 });
      expect(new URL(page.url()).pathname).toBe(MAIL_V2_PATH);
      expect(await subject.inputValue()).toBe("Liefertermin");
      save.resolve();
      await draft.locator('[data-mail-save-status="saved"]').waitFor({ state: "attached", timeout: 8000 });
      await code.click({ timeout: 5000 });
      await page.waitForURL(/Box001\/code$/, { timeout: 8000 });
      expect(errors).toEqual([]);
    } finally {
      save.resolve();
      await page.close();
    }
  }, 40000);

  test("a later mailbox switch wins even when the first response is late", async () => {
    const page = await open(MAIL_V2_PATH);
    const gate = Promise.withResolvers<void>();
    try {
      await page.route("**/Box002/workspace-route?*", async (route) => {
        await gate.promise;
        await route.continue();
      });
      const first = page.waitForRequest("**/Box002/workspace-route?*");
      const nav = page.locator('[data-k2-part="Nav"]');
      await nav.locator('a[href="/app/mail/Box002?inbox=1"]').click();
      await first;
      await nav.locator('a[href="/app/mail/Box003?inbox=1"]').click({ timeout: 5000 });
      await page.waitForURL(/Box003\?inbox=1$/, { timeout: 5000 });
      gate.resolve();
      await settled(page);
      expect(new URL(page.url()).pathname).toBe("/app/mail/Box003");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      gate.resolve();
      await page.close();
    }
  }, 40000);

  test("a failed mailbox switch keeps the committed list and retries without a document request", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      await page.route("**/Box002/workspace-route?*", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box002?inbox=1"]').click();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor({ timeout: 5000 });
      expect(new URL(page.url()).pathname).toBe(MAIL_V2_PATH);
      await row(page, "Holzwerk Brandt").waitFor({ state: "visible" });
      await retry.click();
      await page.waitForURL(/Box002\?inbox=1$/);
      expect(documents).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // As in v1's mail shell: each mailbox's list keeps its own place in history (the list's `scrollKey`), in place.
  test("back and forward bring each mailbox's list back where it was", async () => {
    const page = await open(MAIL_V2_PATH, 1440, 400);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const list = page.locator('[data-k2-part="Pane"] > [data-scroll-preserve^="mail-list-"]');
      // A history traversal updates the address before its mailbox response arrives.
      const waitForMailbox = async (id: string) => {
        await page.locator(`[data-scroll-preserve="mail-list-${id}"]`).waitFor();
        await settled(page);
      };
      const position = () => list.evaluate((element) => element.scrollTop);
      const scrollTo = async (y: number) => {
        await list.evaluate((element, y) => {
          element.scrollTop = y;
        }, y);
        await settled(page);
        expect(await position(), "the list really scrolls").toBe(y);
      };
      await scrollTo(96);
      await page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box002?inbox=1"]').click();
      await page.waitForURL(/\/app\/mail\/Box002\?inbox=1$/);
      await waitForMailbox("Box002");
      expect(await position(), "another mailbox starts at its list's top").toBe(0);
      await scrollTo(60);
      await page.goBack();
      await page.waitForURL(/\/app\/mail\/Box001$/);
      await waitForMailbox("Box001");
      expect(await position(), "Back restores the first mailbox's place").toBe(96);
      await page.goForward();
      await page.waitForURL(/\/app\/mail\/Box002\?inbox=1$/);
      await waitForMailbox("Box002");
      expect(await position(), "Forward restores the second mailbox's place").toBe(60);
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

  for (const width of [320, 390])
    test(`at ${width} px the reader keeps its subject whole and its actions in the phone bar`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        const pane = page.locator('[data-k2-part="Pane"][data-detail]');
        const title = pane.locator('[data-k2-part="RecordHead"] h1');
        await title.waitFor();
        await settled(page);
        expect(await title.evaluate((node) => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)).toBe(
          true,
        );
        const controls = pane.locator(".k2-ohead-line-end button:visible");
        expect(await controls.count()).toBeGreaterThan(0);
        const back = pane.locator('[data-k2-part="Back"]').getByRole("link", { name: "Alle E-Mails" });
        const edge = (await back.boundingBox())!;
        expect(edge.x + edge.width).toBeLessThanOrEqual((await controls.first().boundingBox())!.x);
        expect(await controls.filter({ hasText: "Anhänge" }).innerText()).toContain("2");
        expect(
          await controls.evaluateAll((all) =>
            all.every((node) => {
              const box = node.getBoundingClientRect();
              return box.left >= 0 && box.right <= innerWidth + 0.5;
            }),
          ),
        ).toBe(true);
      } finally {
        await page.close();
      }
    }, 60000);

  test("in a selection each row has its box, which shows and changes what is selected", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const status = page.locator('[data-k2-part="StatusRow"]');
      await selectAll(page);
      const boxes = page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]').getByRole("checkbox");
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

  // Mail v3, V2: one head row over the list says how many are waiting and, quietly at its end, what is done today; the
  // selection bar comes only with a selection, from a row's box or Space on its link, and there its box selects all.
  test("the list starts under its one head row, and the selection bar comes with a selection, whose box selects all", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const hero = page.locator('[data-k2-part="Pane"]:not([data-detail]) > [data-slot="head"] .mhero');
      expect(await hero.count()).toBe(0);
      const status = page.locator('[data-k2-part="StatusRow"]');
      expect(await status.count()).toBe(0);
      const boxes = page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]').getByRole("checkbox");
      const count = await boxes.count();
      await startSelection(page);
      expect(await row(page, "Holzwerk Brandt").getByRole("checkbox").isChecked()).toBe(true);
      expect(await status.getByRole("checkbox").evaluate((box) => (box as HTMLInputElement).indeterminate)).toBe(true);
      // the bar's box: a part selection grows to all, all of them clear it and the bar goes
      await status.getByRole("checkbox").click();
      for (let index = 0; index < count; index += 1) expect(await boxes.nth(index).isChecked()).toBe(true);
      await status.getByRole("checkbox").click();
      await status.waitFor({ state: "detached" });
      expect(await hero.count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Without the status row's box, the row's menu is the way to start a selection where no pointer hovers (a phone).
  test("a row's menu starts a selection with that row", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await row(page, "Jonas Hartwig").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Auswählen", exact: true }).click();
      await page.locator('[data-k2-part="StatusRow"][data-selecting]').waitFor();
      expect(await row(page, "Jonas Hartwig").getByRole("checkbox").isChecked()).toBe(true);
      expect(await row(page, "Holzwerk Brandt").getByRole("checkbox").isChecked()).toBe(false);
      // in a selection the menu does not offer it again
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Antworten" }).waitFor();
      expect(await page.getByRole("menuitem", { name: "Auswählen", exact: true }).count()).toBe(0);
      expect(new URL(page.url()).searchParams.has("conversation")).toBe(false);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Mail v3, V10: in Cloud's shell the phone shows one search, the phone bar's; the head's own folds away until it has
  // the focus (as the bar gives it), and comes back over the head while it has it.
  test("on the phone in Cloud's shell there is one search, and the head's field shows while it has the focus", async () => {
    const page = await open(`${MAIL_V2_PATH}?rail=1`, 390);
    try {
      const field = page.locator('.k2-ws-main > [data-slot="head"] input[type="search"]');
      const width = async () => Math.round((await field.boundingBox())?.width ?? 0);
      await settled(page);
      expect(await width()).toBeLessThanOrEqual(1);
      // every search a person sees: a field of the page or a search button of the bar
      const searches = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('input[type="search"], button')]
          .filter((element) => {
            const box = element.getBoundingClientRect();
            const label = `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("placeholder") ?? ""}`;
            return box.width > 1 && box.height > 1 && /such|search/i.test(label);
          })
          .map(
            (element) => `${element.tagName.toLowerCase()} ${element.getAttribute("aria-label") ?? element.getAttribute("placeholder")}`,
          ),
      );
      // the bar's button (its words come from Cloud's own catalog, which this frame renders without a locale)
      expect(searches).toHaveLength(1);
      expect(searches[0]).toMatch(/^button /);
      await field.focus();
      await settled(page);
      expect(await width()).toBeGreaterThan(100);
      await page.keyboard.type("Brandt");
      await page.keyboard.press("Escape");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("the phone keeps the filter beside search and out of the mailbox menu", async () => {
    const page = await open(`${MAIL_V2_PATH}?rail=1`, 390);
    try {
      await settled(page);
      const head = page.locator('.k2-ws-main > [data-slot="head"]');
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      expect(await page.getByRole("menuitem", { name: /^Filter/ }).count()).toBe(0);
      await page.keyboard.press("Escape");
      await head.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitemcheckbox", { name: "Letzte Aktivität zuerst" }).waitFor();
      await page.getByRole("menuitemcheckbox", { name: "Aufbewahrt" }).click();
      await page.waitForURL(/\?view=kept$/);
      await settled(page);
      await page.keyboard.press("Escape");
      const filter = head.getByRole("button", { name: "Filter, 1 aktiv" });
      await filter.focus();
      await page.keyboard.press("Enter");
      const kept = page.getByRole("menuitemcheckbox", { name: "Aufbewahrt" });
      await kept.waitFor();
      expect(await kept.getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("Escape");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
    // a wide screen keeps the filter at its search field only
    const wide = await open(MAIL_V2_PATH);
    try {
      await wide.locator('.k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await wide.getByRole("menuitem", { name: /^Ereignisse/ }).waitFor();
      expect(await wide.getByRole("menuitem", { name: "Filter", exact: true }).count()).toBe(0);
    } finally {
      await wide.close();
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

  // Done and Later take the row out of an open-work list at once, as Archive does, not after the server's answer and
  // its reload (#3730); a refused change brings the row back where it stood and says why.
  const holdWrite = async (page: Page, path: RegExp) => {
    const answer = Promise.withResolvers<(route: Route) => Promise<void>>();
    const asked = Promise.withResolvers<void>();
    await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
      if (route.request().method() === "GET" || !path.test(new URL(route.request().url()).pathname)) return route.fallback();
      asked.resolve();
      await (await answer.promise)(route);
    });
    return { asked: asked.promise, answer: answer.resolve };
  };
  const shownRows = (page: Page) =>
    page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] > a[href*="conversation=Demo01"]').count();
  /** The list's conversations in their order, to see that a row that comes back stands where it stood. */
  const listOrder = (page: Page) =>
    page
      .locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] > a[href*="conversation="]')
      .evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("conversation")));

  test("Done takes the row out of the inbox before the server answers, and a refused one comes back with the reason", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Inbox1`);
    try {
      const write = await holdWrite(page, /\/conversations\/completion$/);
      const before = await listOrder(page);
      expect(before).toContain("Demo01");
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Als erledigt markieren" }).click();
      await write.asked;
      await page.waitForFunction(
        () =>
          !document.querySelector(
            '[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] > a[href*="conversation=Demo01"]',
          ),
      );
      write.answer((route) => route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Die Unterhaltung hat sich geändert." } }));
      await page.locator("[data-k2b-toast-container] .k2b-toast", { hasText: "Die Unterhaltung hat sich geändert." }).waitFor();
      expect(await listOrder(page)).toEqual(before);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Later from the selection takes the row out of the inbox before the server answers", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Inbox1`);
    try {
      const write = await holdWrite(page, /\/conversations\/Demo01\/collaboration$/);
      await startSelection(page);
      await page
        .locator('[data-k2-part="StatusRow"]')
        .getByRole("button", { name: /^Später: Morgen/ })
        .click();
      await write.asked;
      await page.waitForFunction(
        () =>
          !document.querySelector(
            '[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] > a[href*="conversation=Demo01"]',
          ),
      );
      expect(await shownRows(page)).toBe(0);
      write.answer((route) => route.fulfill({ json: { snoozedUntil: "2026-12-10T08:00:00.000Z", revision: 2 } }));
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Later that fails brings the row back where it stood and counts it", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Inbox1`);
    try {
      const write = await holdWrite(page, /\/conversations\/Demo01\/collaboration$/);
      const before = await listOrder(page);
      await startSelection(page);
      await page
        .locator('[data-k2-part="StatusRow"]')
        .getByRole("button", { name: /^Später: Morgen/ })
        .click();
      await write.asked;
      await page.waitForFunction(
        () =>
          !document.querySelector(
            '[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] > a[href*="conversation=Demo01"]',
          ),
      );
      write.answer((route) => route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Die Unterhaltung hat sich geändert." } }));
      await page
        .locator("[data-k2b-toast-container] .k2b-toast", { hasText: "1 von 1 Unterhaltungen kamen nicht unter Später." })
        .waitFor();
      expect(await listOrder(page)).toEqual(before);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The selection bar counts only the rows still shown: a row Done takes out leaves the selection with it.
  test("Done on one selected row takes it out of the selection", async () => {
    const page = await open(`${MAIL_V2_PATH}?folder=Inbox1`);
    try {
      const write = await holdWrite(page, /\/conversations\/completion$/);
      const status = page.locator('[data-k2-part="StatusRow"]');
      await startSelection(page);
      await row(page, "Jonas Hartwig").getByRole("checkbox").click();
      await status.getByText("2 ausgewählt").waitFor();
      await row(page, "Holzwerk Brandt").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Als erledigt markieren" }).click();
      await write.asked;
      await status.getByText("1 ausgewählt").waitFor();
      expect(await row(page, "Jonas Hartwig").getByRole("checkbox").isChecked()).toBe(true);
      write.answer((route) => route.fulfill({ status: 409, json: { code: "CONFLICT", message: "Die Unterhaltung hat sich geändert." } }));
      await page.locator("[data-k2b-toast-container] .k2b-toast", { hasText: "Die Unterhaltung hat sich geändert." }).waitFor();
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
      await selectAll(page);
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
      // the list is wide while no mail is open (V3), so how many fold depends on its width: one of the last ones does
      const last = ["Als gelesen markieren", "Kennzeichnen"].find((label) => folded.includes(label));
      expect(last, `a quiet deed folds: ${folded.join(" | ")}`).toBeDefined();
      await page.getByRole("menuitem", { name: last! }).click();
      await acted;
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // v1's menus, built by the same shared parts: no button in the reader stands there without doing something.
  test("the reader's More keeps its sections in one column on desktop and phone", async () => {
    for (const width of [1440, 390]) {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        // the head scrolls away with the thread (it stands in the column); on the phone its deeds stand at the way back
        const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
        await head.getByRole("button", { name: "Weitere Aktionen" }).click();
        // one column on both screens
        const menu = page.locator(width === 1440 ? ".k2-menu" : '.k2-menu[data-presentation="sheet"]');
        await menu.waitFor();
        await settled(page);
        // the parts keep their headings, each a named group with its sign
        for (const name of ["Schreiben", "Markieren", "Organisieren"]) expect(await menu.getByRole("group", { name }).count()).toBe(1);
        // the rare parts are one entry each that opens beside the menu; every deed stays
        for (const name of ["Unterhaltung", "Verknüpfen", "Kopieren"])
          expect(await menu.getByRole("menuitem", { name, exact: true }).getAttribute("aria-haspopup")).toBe("menu");
        expect(await menu.getByRole("group", { name: "Weitere" }).count()).toBe(0);
        expect(await menu.getAttribute("data-columns")).toBeNull();
        expect((await menu.boundingBox())!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
        const tops = await menu
          .locator(":scope > .k2-mgroup")
          .evaluateAll((groups) => groups.map((group) => Math.round(group.getBoundingClientRect().top)));
        expect(tops.length).toBeGreaterThanOrEqual(3);
        expect(tops).toEqual([...new Set(tops)].sort((a, b) => a - b));
        await page.keyboard.press("Escape");
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }
  }, 60_000);

  test("in a short window both menu levels stay in view and Left returns to the trigger", async () => {
    const page = await open(MAIL_V2_PATH + "?conversation=Demo01", 1440, 445);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      const parent = page.locator(".k2-menu").first();
      const trigger = parent.getByRole("menuitem", { name: "Verknüpfen", exact: true });
      // Reproduce keyboard focus before the browser has scrolled the tall menu.
      await trigger.evaluate((item) => item.focus({ preventScroll: true }));
      await page.keyboard.press("ArrowRight");
      const popup = page.locator(".k2-menu").nth(1);
      await popup.locator('[role="menuitem"]:focus').waitFor({ timeout: 5000 });
      await settled(page);
      const main = (await parent.boundingBox())!;
      const child = (await popup.boundingBox())!;
      expect(main.y).toBeGreaterThanOrEqual(0);
      expect(child.y).toBeGreaterThanOrEqual(0);
      expect(child.x + child.width <= main.x + 8 || child.x >= main.x + main.width - 8).toBe(true);
      expect(child.y + child.height).toBeLessThanOrEqual(445);
      expect((await trigger.boundingBox())!.y + (await trigger.boundingBox())!.height).toBeLessThanOrEqual(main.y + main.height);
      await page.keyboard.press("ArrowLeft");
      await popup.waitFor({ state: "detached", timeout: 5000 });
      await trigger.and(page.locator(":focus")).waitFor({ timeout: 5000 });
      await settled(page);
      expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
      // This submenu opens to the side. The parent stays put while the pointer takes over again.
      expect((await parent.boundingBox())!.y).toBe(main.y);
      expect(main.y + main.height).toBeLessThanOrEqual(445);
      const archive = parent.getByRole("menuitem", { name: "Archivieren", exact: true });
      await archive.hover();
      await archive.and(page.locator(":focus")).waitFor({ timeout: 5000 });
      await page.mouse.move(1, 1);
      await parent.and(page.locator(":focus")).waitFor({ timeout: 5000 });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Copy opens beside the reader menu and copies only a permalink, the newest message or its reference", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&withReference=1`);
    try {
      await page.evaluate(() => {
        const copied: string[] = [];
        Object.assign(window, { copied });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value: string) => {
              copied.push(value);
            },
          },
        });
      });
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-slot="head"]');
      const parent = page.locator(".k2-menu").first();
      const popup = page.locator(".k2-menu").nth(1);
      for (const [index, name] of ["Link kopieren", "Nachricht kopieren", "Referenz kopieren"].entries()) {
        await head.getByRole("button", { name: "Weitere Aktionen" }).click();
        const trigger = parent.getByRole("menuitem", { name: "Kopieren", exact: true });
        await trigger.click({ timeout: 5000 });
        await popup.waitFor({ timeout: 5000 });
        await settled(page);
        const box = (await parent.boundingBox())!;
        const child = (await popup.boundingBox())!;
        expect(child.x + child.width <= box.x + 8 || child.x >= box.x + box.width - 8).toBe(true);
        await popup.getByRole("menuitem", { name, exact: true }).click({ timeout: 5000 });
        await page.waitForFunction((n) => Reflect.get(window, "copied").length === n, index + 1, { timeout: 5000 });
      }
      const values: string[] = await page.evaluate(() => Reflect.get(window, "copied"));
      expect(values[0]).toBe(new URL(`${MAIL_V2_PATH}?conversation=Demo01`, page.url()).href);
      expect(values[1]).toContain("die 14 Platten können wir in KW 49 liefern");
      expect(values[1]).not.toContain("wir brauchen 14 Eichenplatten");
      expect(values[2]).toBe("FW-1053");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("the reader's Later and More and each message's More offer v1's entries", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
      await head.getByRole("button", { name: "Erinnere mich" }).click();
      await page.getByRole("menuitem", { name: "Erinnere mich", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: /^Als (un)?gelesen markieren$/ }).waitFor();
      await page.getByRole("menuitem", { name: "Unterhaltung", exact: true }).click();
      await page.getByRole("menuitem", { name: "Aktivität anzeigen" }).waitFor();
      // "…" holds the rare deeds: what the head shows as a button is not repeated there.
      expect(await page.getByRole("menuitem", { name: "Archivieren" }).count()).toBe(1);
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
      // The reply editor keeps disabled editing commands in its hidden menus. Check the workspace actions.
      expect(await page.locator("[data-k2-workspace] button[disabled]:not([data-mail-reply-box-frame] *)").count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("on the phone the editor starts at the top as on desktop and the overflow menu keeps Archive and Later", async () => {
    const phone = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      await startReply(phone);
      expect(await phone.getByRole("toolbar", { name: "Antworten" }).count()).toBe(0);
      expect(await phone.getByRole("link", { name: "Neu" }).count()).toBe(0);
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
      expect(await inMore("more-writing-light-390")).toEqual({ archive: 1, later: 1 });
      expect(errorsOf.get(phone)).toEqual([]);
    } finally {
      await phone.close();
    }
    const wide = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440);
    try {
      await startReply(wide);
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

  // At 1024 px the sidebar is a drawer, at 1440 px a column (#4123), and opening or closing a mail never changes that.
  // With no mail open the list takes the reader's room and each row stands on one line (mail v3, V3); an open mail
  // gives the reader its room back and the rows their three lines; closing it brings the wide list back as it was.
  for (const width of [1024, 1440])
    test(`at ${width} px opening and closing a mail keeps the sidebar, and the list is wide only while no mail is open`, async () => {
      const page = await open(MAIL_V2_PATH, width);
      try {
        const place = () =>
          page.evaluate(() => {
            const row = document
              .querySelector('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]')!
              .getBoundingClientRect();
            const nav = document.querySelector('[data-k2-workspace] [data-k2-part="Nav"]')?.getBoundingClientRect();
            return {
              rowLeft: Math.round(row.left),
              rowWidth: Math.round(row.width),
              rowHeight: Math.round(row.height),
              sidebar: Boolean(nav && nav.width > 0),
            };
          });
        await rowLink(page, "Holzwerk Brandt").waitFor();
        await settled(page);
        if (process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/list-wide-light-${width}.png` });
        const before = await place();
        // a column at 1440 px, a closed drawer at 1024 px: the comparison is of a sidebar that is there or not by design
        expect(before.sidebar).toBe(width === 1440);
        // no empty reader place: the list reaches the workspace's end and its rows stand on one line
        expect(await page.getByText("Nichts ausgewählt").count()).toBe(0);
        expect(before.rowHeight).toBeLessThan(50);
        const workspaceRight = await page.evaluate(() =>
          Math.round(document.querySelector("[data-k2-workspace]")!.getBoundingClientRect().right),
        );
        expect(before.rowLeft + before.rowWidth).toBeGreaterThan(workspaceRight - 2);
        await rowLink(page, "Holzwerk Brandt").click();
        await page.waitForURL(/conversation=Demo01/);
        await settled(page);
        const opened = await place();
        expect(opened.sidebar).toBe(before.sidebar);
        expect(opened.rowLeft).toBe(before.rowLeft);
        expect(opened.rowWidth).toBeLessThan(before.rowWidth);
        expect(opened.rowHeight).toBeGreaterThanOrEqual(72);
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
        if (request.method() === "GET")
          return route.fulfill({
            json: {
              items: [
                {
                  id: "Hist01",
                  conversationId: "Demo01",
                  body: "**Angebot** besprochen. ![Beleg](https://example.invalid/image.png)",
                  summary: { source: "person", generatedAt: "2026-03-05T12:00:00Z" },
                  author: { kind: "user", id: "user-ada", displayName: "Ada Renz", avatarHash: null },
                  revision: 2,
                  canEdit: false,
                  canDelete: false,
                  referencedMessageId: null,
                  editedAt: null,
                  deletedAt: null,
                  createdAt: "2026-03-05T12:00:00Z",
                  updatedAt: "2026-03-05T12:00:00Z",
                },
              ],
              nextCursor: null,
            },
          });
        return route.fallback();
      });
      const own = page.locator('[role="note"]', { hasText: "Ich rufe Brandt morgen früh an" });
      const other = page.locator('[role="note"]', { hasText: "zwei Tage zu spät" });
      expect(await other.getByRole("button").count()).toBe(0);
      expect(await other.locator("strong").innerText()).toBe("schriftlich");
      expect(await page.locator('[role="note"]', { hasText: "Notiz von Jonas Weber gelöscht" }).count()).toBe(1);

      // Wait for the resting editor to mount before interacting with the notes.
      await page
        .locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]')
        .first()
        .waitFor({ state: "attached" });
      await settled(page);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      await settled(page);
      expect(await own.getAttribute("data-mine")).toBe("");
      expect(await other.getAttribute("data-mine")).toBeNull();
      const bounds = await page.locator(".mail-letters").boundingBox();
      const bubble = await own.boundingBox();
      expect(Math.abs(bubble!.x + bubble!.width - bounds!.x - bounds!.width)).toBeLessThan(1);
      expect((await other.boundingBox())!.x).toBeLessThan(bubble!.x);
      await page.getByRole("button", { name: "Klassische Ansicht", exact: true }).first().click();
      await own.getByRole("button", { name: "Notiz bearbeiten" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("Ich rufe Brandt heute noch an.");
      const saved = page.waitForRequest((request) => request.method() === "PATCH" && request.url().includes("/comments/DemoNote2"));
      await dialog.getByRole("button", { name: "Speichern" }).click();
      expect((await saved).postData() ?? "").toContain("Ich rufe Brandt heute noch an.");

      await own.getByRole("button", { name: "Notiz löschen" }).click();
      const removed = page.waitForRequest((request) => request.method() === "DELETE" && request.url().includes("/comments/DemoNote2"));
      await page.getByRole("button", { name: "Kommentar löschen" }).click();
      await removed;

      const earlier = page.waitForRequest((request) => request.method() === "GET" && request.url().includes("/comments"));
      await page.getByRole("button", { name: "Frühere Notizen laden" }).click();
      expect((await earlier).url()).toContain("notes-earlier");
      expect(new URL((await earlier).url()).searchParams.get("includeSummaries")).toBe("true");
      const history = page.locator('.brief[role="note"]', { hasText: "Angebot besprochen" });
      await history.waitFor();
      expect(await history.locator("strong").innerText()).toBe("Angebot");
      expect(await history.locator("img").count()).toBe(0);
      expect(await history.getByRole("button").count()).toBe(1);
      expect(await history.getByRole("button", { name: "Als neue Zusammenfassung bearbeiten" }).count()).toBe(1);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("new replies keep the saved summary and its source without offering generation", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&summary=new`);
    try {
      const summary = page.locator('[role="note"][aria-label="Zusammenfassung"]');
      const text = await summary.innerText();
      expect(text).toContain("2 neue Nachrichten seit dieser Fassung");
      expect(text).toContain("Von einer Automation geschrieben");
      expect(text).not.toContain("Fortschreiben");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  });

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
      await window.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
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
          // the bar as the mockup: Signature right before Discard, then "Mehr"; Send at the end with its chevron (V8)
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
      expect(frame.tools).not.toContain("Kalendereinladung");
      expect(frame.tools).toContain("Entwurf verwerfen");
      expect(frame.tools.slice(-2)).toEqual(["Senden", "Weitere Sendeoptionen"]);
      expect(frame.tools).not.toContain("Später senden");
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
  // change waiting for its confirmation). Below 600 px of the composer's own width the save state shows its symbol alone
  // (its words stay its name). The composer measures itself, not the screen. Send is one button with a chevron; Send
  // later waits in its menu (cloud-dev/mail-v3-study v3, V8).
  test("a new message's window keeps Send whole at every width, also with the longest save state", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
    await waitForMailV2(page);
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
      const status = window.locator(".k2-composer-foot .mail-compose-window-status");
      expect(await status.textContent()).toBe("");
      // Ordinary saves stay silent. A lost connection renders the same icon and label as other blocking states.
      await page.evaluate(() => globalThis.dispatchEvent(new Event("offline")));
      await status.locator(".mail-compose-window-status-text").waitFor({ state: "attached" });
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
            const options = buttons.find((button) => button.getAttribute("aria-label") === "Weitere Sendeoptionen")!;
            const chevron = options.getBoundingClientRect();
            const status = foot.querySelector<HTMLElement>(".mail-compose-window-status")!.getBoundingClientRect();
            return {
              frameWidth: Math.round(box.width),
              sendInside: send.width > 0 && send.left >= box.left - 0.5 && chevron.right <= box.right + 0.5,
              chevronBesideSend: Math.round(chevron.left - send.right),
              statusBeforeSend: status.right <= send.left,
              sideways: foot.scrollWidth - foot.clientWidth,
              optionsWidth: Math.round(chevron.width),
              laterButton: buttons.some((button) => button.textContent?.includes("Später senden")),
              statusName: text.textContent,
              formatting: buttons.map((button) => button.getAttribute("aria-label")).slice(0, 4),
            };
          },
          { width, longest },
        );
      const smallest = await bar(null);
      expect(smallest.frameWidth).toBeLessThanOrEqual(420);
      expect(smallest.formatting).toEqual(["Fett", "Kursiv", "Aufzählung", "Link einfügen"]);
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
        expect(measured.statusName).toBe(longest);
        // one Send: its chevron joins it, Send later has no button of its own at any width
        expect({ width, beside: measured.chevronBesideSend, later: measured.laterButton }).toEqual({ width, beside: 1, later: false });
        expect(measured.optionsWidth).toBeLessThanOrEqual(32);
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

  // One Send (cloud-dev/mail-v3-study v3, V8): Tab goes from Send to its chevron, Enter opens "Später senden" with its
  // times, Escape gives the focus back, and a time chosen by keys sends the draft for then.
  test("a new message's Send carries Später senden in its menu, by keys too, and a chosen time sends for then", async () => {
    const page = await mailV2Page(browser, server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    const api = await answerReplyApi(page);
    // the new message goes to someone, so it can be sent
    await page.route("**/api/mail/mailboxes/Box001/draft-seeds/materialize", (route) => {
      const body = route.request().postDataJSON();
      return route.fallback({
        postData: JSON.stringify({ ...body, draft: { ...body.draft, to: [{ name: null, address: "lea@example.org" }] } }),
      });
    });
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
    await waitForMailV2(page);
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
      // a few words to send
      await window.locator('[contenteditable="true"]').first().click();
      await page.keyboard.type("Hallo Lea, anbei der Plan.");
      const foot = window.locator(".k2-composer-foot");
      expect(await foot.getByRole("button", { name: "Später senden" }).count()).toBe(0);
      await foot.getByRole("button", { name: "Senden", exact: true }).focus();
      await page.keyboard.press("Tab");
      const options = foot.getByRole("button", { name: "Weitere Sendeoptionen", exact: true });
      expect(await options.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: "Weitere Sendeoptionen" });
      await menu.waitFor();
      expect(await menu.textContent()).toContain("Später senden");
      expect(await menu.getByRole("menuitem").allTextContents()).toEqual([
        expect.stringContaining("Morgen früh"),
        expect.stringContaining("Montag früh"),
        expect.stringContaining("Zeitpunkt wählen"),
      ]);
      if (process.env.MAIL_V2_SCREENSHOTS)
        await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/compose-new-send-menu-light-1440.png` });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Weitere Sendeoptionen");
      await page.keyboard.press("Enter");
      await menu.waitFor();
      const sent = api.nextSend();
      await menu.getByRole("menuitem", { name: /Morgen früh/ }).focus();
      await page.keyboard.press("Enter");
      const command = (await sent) as { draftId?: string; scheduledAt?: string };
      expect(command.draftId).toBe("DrfNew");
      expect(Date.parse(command.scheduledAt ?? "")).toBeGreaterThan(Date.parse(MAIL_V2_NOW));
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
      await sheet.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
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

  test("setting up a missing sender hands the dialog over to the right mailbox", async () => {
    const page = await open(`${MAIL_V2_PATH}?compose=nosender`);
    const hold = Promise.withResolvers<void>();
    try {
      await page.route("**/settings-context", async (route) => {
        await hold.promise;
        await route.fulfill({ json: mailboxContext("admin") });
      });
      const request = page.waitForRequest("**/settings-context", { timeout: 10000 });
      const missing = page.getByRole("dialog", { name: "Absender fehlt" });
      await missing.getByRole("button", { name: "Absender einrichten" }).click({ timeout: 5000 });
      expect(new URL((await request).url()).pathname).toBe("/api/mail/mailboxes/Box003/settings-context");
      await missing.waitFor({ state: "hidden", timeout: 5000 });
      expect(await page.getByRole("dialog").count()).toBe(1);
      hold.resolve();
      const sender = page.getByRole("tab", { name: "Absender", selected: true });
      await sender.waitFor({ timeout: 5000 });
      expect(await page.getByRole("dialog").count()).toBe(1);
    } finally {
      hold.resolve();
      await page.close();
    }
  }, 60_000);

  // What keeps the draft from opening is the one thing that shows: a mailbox without a verified sender says so.
  test("`?compose` over a mailbox without a verified sender says so in a dialog; Cancel leaves the mailbox as it was", async () => {
    const page = await open(`${MAIL_V2_PATH}?compose=nosender`);
    try {
      const dialog = page.getByRole("dialog", { name: "Absender fehlt" });
      await dialog.waitFor({ timeout: 5000 });
      expect(await dialog.getByRole("combobox").count()).toBe(0);
      expect(await dialog.textContent()).toContain("Für „Personal“");
      await dialog.getByRole("button", { name: "Absender einrichten" }).waitFor({ timeout: 5000 });
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(new URL(page.url()).search).toBe("");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const folder of [null, "Drafts1"]) {
    test(`field filters narrow ${folder ?? "mail"} before Enter and survive reload until their chip is removed`, async () => {
      const page = await open(folder ? `${MAIL_V2_PATH}?folder=${folder}` : MAIL_V2_PATH);
      try {
        const head = page.locator('.k2-ws-main > [data-slot="head"]');
        const field = head.locator('input[type="search"]');
        const filters = head.getByRole("button", { name: /^Filter/ });
        await filters.click({ timeout: 5000 });
        await page.getByText("Betreff", { exact: true }).last().click({ timeout: 5000 });
        if (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
        const chip = page.getByRole("button", { name: "Betreff entfernen" });
        await chip.waitFor({ timeout: 5000 });
        await field.fill("Angebot");
        await field.press("Enter");
        await page.waitForURL((url) => url.searchParams.get("q") === "Angebot" && url.searchParams.get("qFields") === "subject", {
          timeout: 5000,
        });
        expect(new URL(page.url()).searchParams.get("folder")).toBe(folder);
        await page.reload();
        await waitForMailV2(page);
        expect(await field.inputValue()).toBe("Angebot");
        await chip.click({ timeout: 5000 });
        await page.waitForURL((url) => url.searchParams.get("q") === "Angebot" && !url.searchParams.has("qFields"), { timeout: 5000 });
        expect(new URL(page.url()).searchParams.get("folder")).toBe(folder);
        expect(await chip.count()).toBe(0);
        await field.press("Escape");
        await page.waitForURL((url) => !url.searchParams.has("q"), { timeout: 5000 });
        expect(new URL(page.url()).searchParams.get("folder")).toBe(folder);
        expect(await field.inputValue()).toBe("");
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  }

  // The search field shows the page's search: a folder opened after a search shows none, Back brings the search back.
  test("the search field follows the page: another folder clears it, Back brings the search back", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const length = await page.evaluate(() => history.length);
      const field = page.locator('[data-k2-workspace] [data-slot="head"] input[type="search"]');
      await field.fill("Angebot");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await settled(page);
      expect(await page.evaluate(() => history.length)).toBe(length);
      await page.locator('[data-k2-part="Nav"]').locator('a[href$="folder=Sent1"]').click();
      await page.waitForURL(/folder=Sent1/);
      await settled(page);
      expect(await field.inputValue()).toBe("");
      expect(await page.evaluate(() => history.length)).toBe(length + 1);
      await page.goBack();
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      await settled(page);
      expect(await field.inputValue()).toBe("Angebot");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // Mail v3, V6: a search says its hits in the list's one head row, for what and where, with the way back at its end;
  // the rows mark the words where they stand, and the mailbox stays marked in the sidebar.
  test("a search says its hits in the head row, marks them in the rows, keeps the mailbox marked, and its reset leads back", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const length = await page.evaluate(() => history.length);
      const field = page.locator('[data-k2-workspace] [data-slot="head"] input[type="search"]');
      await field.fill("ange");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "ange");
      expect(await page.evaluate(() => history.length)).toBe(length);
      await field.fill("angebot");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "angebot");
      await settled(page);
      expect(await page.evaluate(() => history.length)).toBe(length);
      const head = page.locator('[data-k2-part="Pane"]:not([data-detail]) > [data-slot="head"] .msearch');
      expect(await head.locator(".hits").textContent()).toBe("3 Treffer");
      expect(await head.locator(".scope").textContent()).toBe("für „angebot“ in Kontakt");
      // no figure and no status row: the hits are the list's one head row
      expect(await page.locator(".mhero:not(.msearch)").count()).toBe(0);
      expect(await page.locator('[data-k2-part="StatusRow"]').count()).toBe(0);
      expect(await page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]').count()).toBe(3);
      // each found word marked where it stands, in its own case
      const marked = await page.locator('[data-k2-part="VirtualList"] [data-k2-part="Hit"]').allTextContents();
      expect(marked.length).toBeGreaterThanOrEqual(3);
      expect(new Set(marked)).toEqual(new Set(["Angebot"]));
      expect(await page.locator('[data-k2-part="Nav"]').locator('a[href="/app/mail/Box001?inbox=1"]').getAttribute("href")).toContain(
        "inbox=1",
      );
      expect(await layoutProblems(page)).toEqual([]);
      if (process.env.MAIL_V2_SCREENSHOTS) await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/search-light-1440.png` });
      // the way back, from the keys: the list as it was, in place
      await head.locator(".reset").focus();
      await page.keyboard.press("Enter");
      await page.waitForURL((url) => !url.searchParams.has("q"));
      await settled(page);
      expect(await page.locator(".mhero:not(.msearch)").count()).toBe(0);
      expect(await page.locator('[data-k2-part="VirtualList"] [data-k2-part="Hit"]').count()).toBe(0);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(await page.evaluate(() => history.length)).toBe(length);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // The server sends the hits as the browser then shows them; without a match the row says none, in English too.
  test("the server sends the search's head row and its marks; no match says 0, and English says results", async () => {
    const html = await (await fetch(`${server.url}${MAIL_V2_PATH}?q=Angebot`)).text();
    expect(html).toContain("3 Treffer");
    expect(html).toContain('data-k2-part="Hit"');
    const none = await open(`${MAIL_V2_PATH}?q=Angebot%202027&inbox=empty`);
    try {
      expect(await none.locator(".msearch .hits").textContent()).toBe("0 Treffer");
      expect(await none.getByText("Nichts gefunden für „Angebot 2027“").count()).toBe(1);
      // one way back: the head row's link, which stands in the same place with hits or without; the empty place adds none
      expect(await none.getByRole("link", { name: "Suche zurücksetzen" }).count()).toBe(1);
      expect(await none.getByRole("button", { name: "Suche zurücksetzen" }).count()).toBe(0);
      expect(await none.locator(".msearch .reset").count()).toBe(1);
    } finally {
      await none.close();
    }
    const english = await open(`${MAIL_V2_PATH}?q=Angebot&locale=en`);
    try {
      expect(await english.locator(".msearch .hits").textContent()).toBe("3 results");
      expect(await english.locator(".msearch .scope").textContent()).toBe("for “Angebot” in Kontakt");
      expect(await english.locator(".msearch .reset").textContent()).toBe("Clear search");
    } finally {
      await english.close();
    }
  }, 60_000);

  // On the phone the hits' row stands under the head as the figure did, and nothing in it runs out of the column.
  test("on the phone the search's head row keeps its words and its way back within the column", async () => {
    const page = await open(`${MAIL_V2_PATH}?q=Angebot`, 390);
    try {
      await settled(page);
      const fits = await page.locator(".msearch").evaluate((row) => {
        const box = row.getBoundingClientRect();
        const reset = row.querySelector(".reset")!.getBoundingClientRect();
        return { height: Math.round(box.height), inside: reset.right <= box.right + 0.5, overflow: row.scrollWidth > row.clientWidth + 1 };
      });
      expect(fits).toEqual({ height: 52, inside: true, overflow: false });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // At 1024 px the views without room lead "Weitere", which counts them, and open in place like a tab.
  test("at 1024 px the tabs that have room show, and the first view without room leads the Weitere menu and opens in place", async () => {
    const page = await open(MAIL_V2_PATH, 1024);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      // the main action stands in the sidebar (HEAD RULE), so the head holds the four views and folds the rest
      await tabs.getByRole("link", { name: /^Warten/ }).waitFor({ state: "visible" });
      const more = tabs.getByRole("button", { name: /Weitere/ });
      expect(await more.textContent()).toContain("+5");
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

  // Fewer views (cloud-dev/mail-v3-study v3, V9): "Warten" is the tab's name; Recent activity sorts All and Kept filters
  // it from the filter menu; Events is a log in the mailbox's "…". The old view URLs stay what they were.
  test("V9: nine views, the sort and Kept in the filter menu by keys, Events in the mailbox's …, old view URLs keep working", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      const current = tabs.locator('[aria-current="page"]');
      await tabs.getByRole("link", { name: /^Warten/ }).waitFor({ state: "visible" });
      expect(await tabs.getByText("Wartet auf Antwort").count()).toBe(0);
      const more = tabs.getByRole("button", { name: /Weitere/ });
      expect(await more.textContent()).toContain("+5");
      await more.click();
      const further = (await page.getByRole("menuitem").allTextContents()).map((name) => name.replace(/\d+$/, "").trim());
      expect(further).toEqual(["Mir zugewiesen", "Nicht zugewiesen", "Später", "Wichtig", "Team"]);
      await page.keyboard.press("Escape");

      // the filter menu sorts All by last activity, by keys: the URL of old, All stays the current tab
      const filter = page.locator('[data-k2-workspace] [data-slot="head"] [data-k2-part="Input"]').getByRole("button", { name: "Filter" });
      await filter.focus();
      await page.keyboard.press("Enter");
      const newest = page.getByRole("menuitemcheckbox", { name: "Neueste Mail zuerst" });
      expect(await newest.getAttribute("aria-checked")).toBe("true");
      expect(await page.getByRole("menuitemcheckbox", { name: "Aufbewahrt" }).getAttribute("aria-checked")).toBe("false");
      await page.getByRole("menuitemcheckbox", { name: "Letzte Aktivität zuerst" }).focus();
      await page.keyboard.press("Enter");
      await page.waitForURL(/\?view=recently_active$/);
      await settled(page);
      expect(await current.textContent()).toContain("Alle");
      // a tick keeps the menu open, as the other filters do, and it follows the list it chose
      expect(await page.getByRole("menuitemcheckbox", { name: "Letzte Aktivität zuerst" }).getAttribute("aria-checked")).toBe("true");
      expect(await newest.getAttribute("aria-checked")).toBe("false");
      // Kept is a filter: it counts on the button, and Reset leads back to All
      await page.getByRole("menuitemcheckbox", { name: "Aufbewahrt" }).click();
      await page.waitForURL(/\?view=kept$/);
      await settled(page);
      expect(await current.textContent()).toContain("Alle");
      expect(await newest.getAttribute("aria-checked")).toBe("true");
      await page.keyboard.press("Escape");
      const active = page
        .locator('[data-k2-workspace] [data-slot="head"] [data-k2-part="Input"]')
        .getByRole("button", { name: "Filter, 1 aktiv" });
      await active.click();
      await page.getByRole("menuitem", { name: "Filter zurücksetzen" }).click();
      await page.waitForURL((url) => url.search === "");
      await settled(page);

      // Events opens from the mailbox's "…", in place
      await page.locator('[data-k2-workspace] .k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: /^Ereignisse/ }).click();
      await page.waitForURL(/\?view=events$/);
      await settled(page);
      expect(await current.count()).toBe(0);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
    // an old link to Kept, with whatever it carries, opens as it did, with All current and the filter counted
    const html = await (await fetch(`${server.url}${MAIL_V2_PATH}?view=kept&conversation=Demo01`)).text();
    expect(html).toContain("Filter, 1 aktiv");
    const kept = await open(`${MAIL_V2_PATH}?view=kept&conversation=Demo01`);
    try {
      await settled(kept);
      expect(
        await kept.locator('[data-k2-workspace] [data-slot="head"] [data-k2-part="Tabs"] [aria-current="page"]').textContent(),
      ).toContain("Alle");
      await kept.locator('[data-k2-part="Pane"][data-detail] article').first().waitFor();
      expect(kept.url()).toContain("?view=kept&conversation=Demo01");
      expect(errorsOf.get(kept)).toEqual([]);
    } finally {
      await kept.close();
    }
  }, 90_000);

  // v1's sidebar deeds: archive, bin and spam fold under "Mehr"; the group's "…" holds a new mailbox and the deleted
  // ones; each mailbox's "…" pins or releases and hides it. The head's "Weitere" lists the views that wait behind it.
  test("the sidebar's Mehr, the group's and each mailbox's deeds, and the head's further views", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const nav = page.locator('[data-k2-workspace] [data-k2-part="Nav"]');
      const more = nav.getByRole("treeitem", { name: "Mehr", exact: true });
      expect(await more.getAttribute("aria-expanded")).toBe("false");
      expect(await nav.locator('a[href$="folder=Trash1"]').count()).toBe(0);
      await more.press("ArrowRight");
      await nav.locator('a[href$="folder=Trash1"]').click();
      await page.waitForURL(/folder=Trash1/);
      await settled(page);
      // the open folder keeps its fold open
      expect(await more.getAttribute("aria-expanded")).toBe("true");
      await nav.getByRole("button", { name: "Postfächer verwalten" }).click();
      await page.getByRole("menuitem", { name: "Neues Postfach" }).waitFor();
      await page.getByRole("menuitem", { name: "Gelöschte Postfächer" }).waitFor();

      await page.keyboard.press("Escape");
      await nav.getByRole("treeitem", { name: "Kontakt", exact: true }).press("Shift+F10");
      await page.getByRole("menuitem", { name: "Kontakt lösen" }).waitFor();
      await page.getByRole("menuitem", { name: "Kontakt ausblenden" }).waitFor();
      await page.keyboard.press("Escape");
      await page
        .locator('[data-k2-workspace] [data-k2-part="Tabs"]')
        .getByRole("link", { name: /^Erledigt/ })
        .click();
      await page.waitForURL(/view=done/);
      // a view from the menu opens in place, like a tab
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("mailbox arrows load folders independently and a lower mailbox keeps its place", async () => {
    const page = await open(MAIL_V2_PATH + "?manyMailboxes", 1440, 360);
    try {
      const tree = page.locator('[data-k2-part="Nav.Tree"]');
      const names = () => tree.locator(':scope > [role="treeitem"] > div > a').allTextContents();
      const first = await names();
      const box = tree.getByRole("treeitem", { name: "Rechnungen", exact: true });
      await page.route("**/Box002/folders", (route) =>
        route.fulfill({
          json: [
            {
              id: "Invoices1",
              role: "inbox",
              name: "INBOX",
              selectable: true,
              discoveryState: "active",
              display: "everywhere",
              parentId: null,
              unread: 0,
              total: 0,
            },
          ],
        }),
      );
      await box.press("ArrowRight");
      await tree.locator('a[href="/app/mail/Box002?folder=Invoices1"]').waitFor({ timeout: 5000 });
      expect(new URL(page.url()).pathname).toBe(MAIL_V2_PATH);
      await box.press("ArrowLeft");
      await box.press("ArrowRight");
      await tree.locator('a[href="/app/mail/Box002?folder=Invoices1"]').waitFor({ timeout: 5000 });
      const next = tree.locator('a[href="/app/mail/Box004?inbox=1"]');
      await next.click({ timeout: 5000 });
      await page.waitForURL(/Box004\?inbox=1$/, { timeout: 5000 });
      await settled(page);
      expect(first.length).toBeGreaterThan(35);
      expect(await names()).toEqual(first);
      expect(await tree.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      const rect = (await next.boundingBox())!;
      const visible = (await tree.boundingBox())!;
      expect(rect.y).toBeGreaterThanOrEqual(visible.y);
      expect(rect.y + rect.height).toBeLessThanOrEqual(visible.y + visible.height);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a folder switch leaves the new list clickable without a document transition", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        document.documentElement.dataset.mailTransitions = "0";
        Object.defineProperty(document, "startViewTransition", {
          configurable: true,
          value: (update: () => void | Promise<void>) => {
            document.documentElement.dataset.mailTransitions = "started";
            void update();
            return {};
          },
        });
      });
      const folder = page.locator('[data-k2-part="Nav"] a[href$="folder=Inbox1"]');
      await folder.click({ timeout: 5000 });
      await page.waitForURL(/folder=Inbox1/, { timeout: 5000 });
      expect(await page.locator("html").getAttribute("data-mail-transitions")).toBe("0");
      await rowLink(page, "Holzwerk Brandt").click({ trial: true, timeout: 5000 });
      await page.goBack();
      await page.waitForURL(`${server.url}${MAIL_V2_PATH}`, { timeout: 5000 });
      expect(await page.locator("html").getAttribute("data-mail-transitions")).toBe("0");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a mailbox opens its inbox, Sent omits status tabs and nested folders have their own links", async () => {
    const page = await open(`${MAIL_V2_PATH}?nested=1`);
    try {
      const nav = page.locator('[data-k2-part="Nav"]');
      const current = nav.locator('a[href="/app/mail/Box001?inbox=1"]');
      await settled(page);
      const top = (await current.boundingBox())!.y;
      const scroll = nav.locator('[data-k2-part="Nav.Tree"]');
      await scroll.evaluate((el) => {
        el.style.maxHeight = "170px";
        el.scrollTop = 90;
      });
      expect(await scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await settled(page);
      expect(Math.abs((await current.boundingBox())!.y - top)).toBeLessThanOrEqual(4);
      const parent = nav.getByRole("treeitem", { name: "Lieferanten", exact: true });
      await parent.focus({ timeout: 5000 });
      await page.keyboard.press("ArrowRight");
      await nav.locator('a[href$="folder=Child1"]').click({ timeout: 5000 });
      await page.waitForURL(/folder=Child1/, { timeout: 5000 });
      await nav.locator('a[href$="folder=Sent1"]').click({ timeout: 5000 });
      await page.waitForURL(/folder=Sent1/, { timeout: 5000 });
      expect(await page.locator('[data-k2-part="Tabs"]').count()).toBe(0);
      await nav.locator('a[href="/app/mail/Box001?inbox=1"]').click({ timeout: 5000 });
      await page.waitForURL(/inbox=1/, { timeout: 5000 });
      await nav.locator('[aria-current="page"] > div > a[href$="folder=Inbox1"]').waitFor({ timeout: 5000 });
      await page.reload();
      await waitForMailV2(page);
      expect(await nav.locator('[aria-current="page"] > div > a').getAttribute("href")).toBe(`${MAIL_V2_PATH}?folder=Inbox1`);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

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

  for (const width of [1440, 390, 320]) {
    test(`at ${width} px the single row of reply actions returns after folding and reopening preserves the draft`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        const api = await answerReplyApi(page);
        const start = page.locator(".mail-start");
        await settled(page);
        const actions = await start
          .getByRole("button")
          .evaluateAll((buttons) => buttons.map((b) => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2)));
        expect(actions.length).toBe(4);
        expect(new Set(actions).size).toBe(1);
        await startReply(page);
        const editor = page.locator(".mail-write [contenteditable=true]").first();
        await editor.fill("Hallo Herr Brandt");
        await page.getByRole("button", { name: "Eingabe einklappen", exact: true }).click();
        await editor.waitFor({ state: "hidden" });
        await startReply(page);
        expect(await editor.innerText()).toContain("Hallo Herr Brandt");
        expect(api.commands).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  }
  test("the narrow desktop reader keeps the two-line subject, tags and assignment above the V23 reply row", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&newsletter=1&extraTag=1`, 1024);
    try {
      const pane = page.locator('[data-k2-part="Pane"][data-detail]');
      const head = pane.locator('[data-k2-part="RecordHead"]');
      const reply = pane.locator(".mail-start").getByRole("button", { name: "Antworten", exact: true });
      await head.getByRole("button", { name: "Erledigt", exact: true }).waitFor();
      await settled(page);
      const title = await head.locator("h1").boundingBox();
      const bounds = await head.boundingBox();
      const button = await reply.boundingBox();
      expect(bounds!.height).toBe(102);
      expect(title!.x).toBe(button!.x);
      expect(button!.height).toBe(42);
      expect(button!.y - bounds!.y - bounds!.height).toBe(12);
      await head.getByRole("button", { name: "Mira Solberg" }).waitFor();
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Angebot 4471 prüfen", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      const latest = pane.locator('[data-letter="DemoMsg3"]');
      await latest.locator(".addr").getByRole("button", { name: "an mich" }).click();
      const envelope = page.locator('[data-k2-part="Popover"]');
      await envelope.getByText("einkauf@holzwerk-brandt.example", { exact: true }).waitFor();
      await envelope.getByText("kontakt@solberg-kramer.example", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await latest.locator(".mh .end").getByRole("button").last().click();
      await page.getByRole("menuitem", { name: "Alle herunterladen", exact: true }).waitFor();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("at 320 px one button opens both copy fields and leaves the first recipient on one line", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 320);
    try {
      await answerReplyApi(page);
      await startReply(page);
      await page.locator(".mail-address-toggle button").click();
      const fields = page.locator(".mail-addresses");
      const copies = fields.getByRole("button", { name: "Cc und Bcc einblenden" });
      await copies.waitFor();
      await settled(page);
      expect((await fields.locator(".mail-address").first().boundingBox())!.height).toBe(44);
      await copies.click();
      expect(await fields.locator(".mail-recipient-control").count()).toBe(3);
      expect(await copies.count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("a phone keeps wrapped To, Cc and Bcc chips inside their own outlined rows", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      await answerReplyApi(page);
      await startReply(page);
      await page.locator(".mail-address-toggle button").click();
      const fields = page.locator(".mail-addresses");
      await settled(page);
      expect((await fields.locator(".mail-address").first().boundingBox())!.height).toBe(44);
      for (const name of ["Cc", "Bcc"]) await fields.getByRole("button", { name, exact: true }).click();
      const controls = fields.locator(".mail-recipient-control");
      expect(await controls.count()).toBe(3);
      for (let i = 0; i < 3; i++) {
        const input = controls.nth(i).locator("input").last();
        for (const address of ["anna@example.org", "jonas@example.org"]) {
          await input.fill(address);
          await input.press("Enter");
        }
      }
      await settled(page);
      const chips = fields.locator(".mail-recipient-pill-shell");
      expect(await chips.count()).toBe(7);
      expect(
        await chips.evaluateAll((items) =>
          items.every((chip) => {
            const row = chip.closest(".mail-address,.mail-copy")!.getBoundingClientRect();
            const box = chip.getBoundingClientRect();
            // A 36 px chip has 3 px of padding plus the outline on each side in the classic composer.
            return box.top >= row.top + 4 && box.bottom <= row.bottom - 4 && box.left >= row.left && box.right <= row.right;
          }),
        ),
      ).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  test("a wide reader puts frequent actions in reach and opens the completion menu from its status", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1920);
    try {
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
      const flag = head.getByRole("button", { name: /^Markieren$|^Markierung entfernen$/ });
      await flag.waitFor({ timeout: 5000 });
      const read = head.getByRole("button", { name: /^Als (un)?gelesen markieren$/ });
      const chat = head.getByRole("button", { name: "Chatansicht", exact: true });
      expect((await flag.boundingBox())!.x).toBeLessThan((await read.boundingBox())!.x);
      expect((await read.boundingBox())!.x).toBeLessThan((await chat.boundingBox())!.x);
      expect(await head.getByRole("button", { name: "Weiterleiten", exact: true }).count()).toBe(0);
      await page.locator(".mail-start").getByRole("button", { name: "Weiterleiten", exact: true }).waitFor();
      await head.getByRole("button", { name: /^Stand.*Wartet auf Antwort/ }).click({ timeout: 5000 });
      await page.getByRole("menuitem", { name: "Erledigt", exact: true }).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("Forward in the reader's More opens a forward in a window and leaves all three actions in place", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
      await head.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Weiterleiten" }).click();
      await page.locator('[data-mail-compose-window="DrfNew"] [contenteditable="true"]').first().waitFor({ timeout: 8000 });
      const start = page.locator(".mail-start");
      for (const label of ["Antworten", "Weiterleiten", "Interne Notiz"])
        await start.getByRole("button", { name: label, exact: true }).waitFor({ state: "visible" });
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
      // Measure the same content on both sides of the scroll. The reply and its two-line signature load separately.
      await answerReplyApi(page);
      await startReply(page);
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      await page.locator(`${pane} [data-mail-draft-signature]`).getByText("Tischlerei Solberg & Kramer").waitFor();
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
      await page.evaluate((pane) => {
        document.querySelector<HTMLElement>(`${pane} > .k2-scroll`)!.scrollTop = 0;
      }, pane);
      await settled(page);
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
            const foot = band.querySelector<HTMLElement>(".mail-foot")!.getBoundingClientRect();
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

  // The subject and facts scroll away. Back, the view switch, reply history and actions stay in one row.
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
            facts: names(`${scope} [data-k2-part="RecordHead"] .k2-chip[data-kind=tag] a`),
            // the head and its way back, not the reader's foot (where Later and Archive stand on purpose)
            deeds: names(`${scope} > .k2-pane-back .k2-btn, ${scope} [data-slot="head"] .k2-btn`).filter((name) => name.length > 0),
          };
        }, scope);
      const top = await shown(pane);
      // the head keeps where it stands and its tags; Zuständig and Verknüpft wait in "…"
      expect(top.facts).toEqual(["Angebot"]);
      expect(top.deeds).toContain("Antwortverlauf");
      expect(top.deeds).not.toContain("Erinnere mich");
      expect(top.deeds.filter((name) => ["Erledigt", "Weitere Aktionen"].includes(name))).toEqual(["Erledigt", "Weitere Aktionen"]);
      expect(top.deeds.filter((name) => ["Archivieren", "Später", "Löschen"].includes(name))).toEqual([]);

      // Scrolling only leaves the line with Back and its actions.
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

      const history = page.locator(`${pane} .k2-ohead-line-end`).getByRole("button", { name: "Antwortverlauf" });
      await history.click();
      await page.locator(".mail-history[open] button").first().waitFor();
      await history.click();
      await page.locator(".mail-history[open]").waitFor({ state: "hidden" });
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

  // Who else reads along stands as faces at the start of the head's deeds (cloud-dev/mail-v3-study v3, V4), no row of
  // its own: a reader who comes or goes changes neither the head's size nor where its deeds stand, so the thread does
  // not move. The phone's head keeps only Erledigt and "…". The server counts this person too.
  for (const width of [1440, 390])
    test(`at ${width} px someone who starts or stops reading along moves nothing in the head`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        const head = page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]');
        await head.waitFor();
        await settled(page);
        // the head's height, where Erledigt stands, and the faces of who reads along with their name
        const size = () =>
          head.evaluate((element) => {
            const done = [...element.querySelectorAll<HTMLElement>(".k2-btn")].find((button) => button.textContent?.trim() === "Erledigt");
            const faces = element.querySelector<HTMLElement>('[data-k2-part="Avatar.Stack"]');
            return {
              height: Math.round(element.getBoundingClientRect().height),
              done: done?.checkVisibility() ? Math.round(done.getBoundingClientRect().x) : null,
              reading: faces?.checkVisibility() ? faces.getAttribute("aria-label") : null,
            };
          });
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
        expect(alone.reading).toBeNull();
        // no row of its own: the facts are where it stands, who has it, what is linked and the tags
        expect(await head.locator(".k2-ohead-fact > dt").allTextContents()).not.toContain("Liest mit");
        await beat();
        expect(await size()).toEqual({ ...alone, reading: width < 1024 ? null : "Ada Renz liest mit" });
        others = [];
        await beat();
        expect(await size()).toEqual(alone);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a quoted reply starts with just its source, opens in place and can be omitted and restored", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 390);
    try {
      await answerReplyApi(page);
      await startReply(page);
      const card = page.locator("[data-mail-quote-card]");
      const toggle = card.getByRole("button", { name: /Ursprüngliche Nachricht von Holzwerk Brandt/ });
      await toggle.waitFor();
      // In V23 the sender fits beside the remove control, even on a 390 px phone.
      await settled(page);
      expect(await toggle.locator("span").evaluate((name) => name.scrollWidth <= name.clientWidth)).toBe(true);
      const quote = card.locator(".mail-quote-card-text");
      await quote.waitFor({ state: "hidden" });
      await toggle.click();
      expect(await quote.innerText()).toContain("Guten Tag");
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
      await card.locator(".mail-quote-card-remove").click();
      const add = page.locator("[data-mail-quote-add]");
      await add.waitFor();
      expect(await card.count()).toBe(0);
      await add.click();
      await toggle.waitFor();
      await quote.waitFor({ state: "hidden" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  for (const chat of [false, true])
    test(`a collaborator's first-line name fits above the reply, chat=${chat}`, async () => {
      const page = await open(MAIL_V2_PATH + "?conversation=Demo01");
      try {
        await answerReplyApi(page);
        if (chat) await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
        await startReply(page);
        const editor = page.locator(".mail-write .cm-content").first();
        await editor.click();
        await settled(page);
        // Reproduce y-codemirror's widget at the first character without a second socket.
        const clipped = await editor
          .locator(".cm-line")
          .first()
          .evaluate((line) => {
            const cursor = document.createElement("span");
            cursor.className = "cm-ySelectionCaret";
            const label = document.createElement("span");
            label.className = "cm-ySelectionInfo";
            label.textContent = "Ada";
            cursor.append(label);
            line.prepend(cursor);
            const box = label.getBoundingClientRect();
            const cut = [];
            for (let parent = cursor.parentElement; parent; parent = parent.parentElement) {
              const rect = parent.getBoundingClientRect();
              if (getComputedStyle(parent).overflowY !== "visible" && (rect.top > box.top + 0.5 || rect.bottom < box.bottom - 0.5))
                cut.push([parent.className, rect.top - box.top]);
            }
            cursor.remove();
            return cut;
          });
        expect(clipped).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);

  test("the editor is ready without stealing focus or creating an empty draft when reading", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const api = await answerReplyApi(page);
      // A slow signature list must not delay the request for the reply's recipients and quote.
      const releaseDefaults = Promise.withResolvers<void>();
      await page.route("**/Box001/compose-signature-defaults", async (route) => {
        await releaseDefaults.promise;
        await route.fulfill({ json: [] });
      });
      try {
        await Promise.all([page.waitForRequest("**/Box001/draft-seeds"), rowLink(page, "Holzwerk Brandt").click()]);
      } finally {
        releaseDefaults.resolve();
      }
      const composer = page.locator(".mail-write");
      await composer.waitFor({ state: "attached" });
      await composer.waitFor({ state: "hidden" });
      expect(await composer.count()).toBe(1);
      expect(await composer.evaluate((el) => el.contains(document.activeElement))).toBe(false);
      expect(api.calls).not.toContain("POST /draft-seeds/materialize");
      await startReply(page);
      await page.waitForFunction(() => document.activeElement?.matches(".mail-write [contenteditable=true]"));
      expect(api.calls).not.toContain("POST /draft-seeds/materialize");
      expect(await page.locator(".mail-reply-modes").innerText()).toContain("Interne Notiz");
      expect(await page.locator('[data-k2-part="Canvas"] .mail-write').count()).toBe(1);
      const send = composer.getByRole("button", { name: "Senden", exact: true });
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
  for (const width of [1440, 1024, 768, 390, 320]) {
    test(`Chat at ${width} px keeps one editor, its selection, the signature gap and the first tap on a note`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&branch=1`, width);
      try {
        const api = await answerReplyApi(page);
        await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
        const room = page.locator(".mail-write");
        const editor = room.locator("[contenteditable=true]").first();
        const fields = room.locator(".mail-addresses");
        const signature = room.locator("[data-mail-draft-signature]");
        await editor.waitFor({ timeout: 8000 });
        await signature.waitFor({ state: "attached" });
        await fields.waitFor({ state: "hidden" });
        await signature.waitFor({ state: "hidden" });
        const restHeight = (await room.boundingBox())!.height;
        const frame = page.locator(".mail-reply-box-frame");
        await settled(page);
        // The active chat view is tinted both beside the subject and in the phone's Back row.
        const toggle = page.getByRole("button", { name: "Klassische Ansicht", exact: true }).first();
        expect(await toggle.evaluate((button) => getComputedStyle(button).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        const outer = (await frame.boundingBox())!;
        // V23 at the 844px and 900px viewport heights in this test.
        expect(Math.round(outer.height)).toBe(width < 1024 ? 147 : 149);
        // A 768px tablet has more room for tools than the split reader in a 1024px window.
        const tools = room.locator(".mail-tools");
        expect(await tools.getByRole("button", { name: /^Signatur/ }).count()).toBe(width === 1440 || width === 768 ? 1 : 0);
        const method = (await frame.locator(".mail-method").boundingBox())!;
        const to = (await frame.locator(".mail-target").boundingBox())!;
        expect(to.y).toBe(method.y);
        expect(to.x).toBeGreaterThanOrEqual(method.x + method.width);
        expect(to.width).toBeGreaterThan(32);
        expect(method.x - outer.x).toBe(method.y - outer.y);
        expect(Math.round(outer.y + outer.height - (await frame.locator(".mail-foot").boundingBox())!.y)).toBe(48);
        await editor.click();
        await signature.waitFor({ timeout: 3000 });
        expect(await editor.evaluate((el) => document.activeElement === el)).toBe(true);
        const area = page.locator(".mail-reply-frame-body");
        const distance = async () => {
          await settled(page);
          return await room.evaluate(
            (el) =>
              el.querySelector("[data-mail-draft-signature]")!.getBoundingClientRect().top -
              el.querySelector(".cm-content")!.getBoundingClientRect().top,
          );
        };
        const gap = await distance();
        const pane = await page.locator('[data-k2-part="Pane"][data-detail]').boundingBox();
        const writingHeight = Math.floor(pane!.height / 3) - 5;
        expect(Math.round((await frame.boundingBox())!.height)).toBe(writingHeight);
        expect(await area.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true);
        expect(gap).toBeGreaterThanOrEqual(40);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Backspace");
        expect(await distance()).toBe(gap);
        await page.keyboard.press("Backspace");
        expect(await distance()).toBe(gap);
        await page.keyboard.type("Hallo Welt");
        await page.keyboard.press("ArrowLeft");
        await settled(page);
        const height = (await area.boundingBox())!.height;
        for (const label of ["Empfänger und Betreff bearbeiten", "Adressfelder einklappen"]) {
          await room.getByRole("button", { name: label }).click();
          await settled(page);
          expect(await editor.evaluate((el) => document.activeElement === el)).toBe(true);
          expect((await area.boundingBox())!.height).toBe(height);
          await signature.waitFor({ state: "visible" });
          const unfolded = label === "Empfänger und Betreff bearbeiten";
          await fields.waitFor({ state: unfolded ? "visible" : "hidden" });
          if (unfolded) {
            const row = await fields.locator(".mail-address").first().boundingBox();
            const mode = await page.locator(".mail-reply-modes").boundingBox();
            expect(row!.x).toBe(mode!.x);
            const starts = await fields.evaluate((group) => {
              const contentStart = (selector: string) => {
                const control = group.querySelector(selector)!;
                const css = getComputedStyle(control);
                return control.getBoundingClientRect().left + parseFloat(css.borderLeftWidth) + parseFloat(css.paddingLeft);
              };
              return [
                group.querySelector(".mail-recipient-pill-shell")!.getBoundingClientRect().left,
                contentStart(".mail-inline-draft-subject input"),
                contentStart(".mail-sender-row button"),
              ];
            });
            expect(Math.max(...starts) - Math.min(...starts)).toBeLessThanOrEqual(1);
            expect(Math.round((await frame.boundingBox())!.height)).toBe(
              writingHeight + Math.round((await fields.boundingBox())!.height) + 6,
            );
          }
        }
        await page.keyboard.type("!");
        expect(await editor.innerText()).toContain("Hallo Wel!t");
        const modes = page.locator(".mail-reply-modes [role=radio], .mail-chat-method > button");
        await modes.first().click();
        await page.getByRole("menuitemradio", { name: "Weiterleiten" }).waitFor({ timeout: 4000 });
        await page.keyboard.press("Escape");
        await modes.nth(1).click();
        const note = page.locator('[data-mail-reply-box="note"] textarea');
        await note.waitFor({ timeout: 3000 });
        await note.fill("Nur intern");
        await note.selectText();
        await page.locator(".mail-reply-box-note-foot").getByRole("button", { name: /Fett/ }).click();
        expect(await note.inputValue()).toBe("**Nur intern**");
        const foot = page.locator(".mail-reply-box-note-foot");
        if (width < 1024) {
          await foot.getByRole("button", { name: "Weitere", exact: true }).click();
          await page.getByRole("menuitem", { name: "Verwerfen" }).waitFor({ timeout: 4000 });
          await page.keyboard.press("Escape");
        } else {
          expect(await foot.getByRole("button", { name: "Verwerfen" }).count()).toBe(1);
        }
        await modes.nth(2).click();
        expect(await note.inputValue()).toBe("**Nur intern**");
        expect(await page.locator(".mail-reply-box-frame[data-summary]").count()).toBe(1);
        await modes.first().click();
        expect(await editor.innerText()).toContain("Hallo Wel!t");
        const stream = page.locator(".mail-stream");
        await stream.dispatchEvent("wheel", { deltaY: -150 });
        await settled(page);
        expect((await room.boundingBox())!.height).toBe(restHeight);
        await signature.waitFor({ state: "hidden" });
        expect(api.commands).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  }
  test("a signature change in chat keeps the editor, text selection and undo history", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      const room = page.locator(".mail-write");
      const editor = room.locator("[contenteditable=true]").first();
      await editor.click();
      await page.keyboard.type("Hallo");
      await page.keyboard.press("Shift+ArrowLeft");
      const choose = room.locator(".mail-tools").getByRole("button", { name: /^Signatur/ });
      await choose.click();
      await page.getByRole("menuitemradio", { name: /Keine Signatur/ }).click({ timeout: 4000 });
      await settled(page);
      expect(await editor.evaluate((el) => document.activeElement === el)).toBe(true);
      expect(await page.evaluate(() => getSelection()?.toString())).toBe("o");
      await page.keyboard.type("e");
      expect(await editor.innerText()).toContain("Halle");
      await page.keyboard.press("Control+z");
      expect(await editor.innerText()).toContain("Hallo");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("chat previews a photo inline and keeps the reading position while the composer shrinks", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&newsletter=1&photo=1`, 390);
    try {
      await answerReplyApi(page);
      await page.route("**/messages/DemoMsg3/attachments/DemoAtt1?inline=true", (route) =>
        route.fulfill({
          contentType: "image/png",
          body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
        }),
      );
      const preview = page.locator(".att .file img");
      expect(await preview.count()).toBe(0);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      await preview.waitFor({ timeout: 6000 });
      await preview.evaluate((img: HTMLImageElement) => img.decode());
      await preview.waitFor({ state: "visible" });
      const editor = page.locator(".mail-write [contenteditable=true]").first();
      await editor.click();
      const stream = page.locator(".mail-stream");
      await settled(page);
      await stream.evaluate((el) => {
        el.scrollTop = 70;
      });
      await settled(page);
      const position = await stream.evaluate((el) => el.scrollTop);
      expect(position).toBe(70);
      await stream.dispatchEvent("wheel", { deltaY: -150 });
      await settled(page);
      expect(await stream.evaluate((el) => el.scrollTop)).toBe(position);
      await page.locator(".mail-write [data-mail-draft-signature]").waitFor({ state: "hidden" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("Chat shows the author, only indirect references and the jump to an older message in both views", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&branch=1`);
    try {
      const letters = page.locator("article[data-letter]");
      const order = () => letters.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-letter")));
      expect(await order()).toEqual(["DemoMsg3", "DemoMsg2", "DemoMsg1"]);
      expect(await letters.locator(".mail-reference").count()).toBe(2);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      expect(await order()).toEqual(["DemoMsg1", "DemoMsg2", "DemoMsg3"]);
      expect(await letters.locator(".mail-reference").count()).toBe(1);
      expect(await page.locator(".msg[data-mine]").getAttribute("data-letter")).toBe("DemoMsg2");
      expect(await letters.last().locator(".nm").innerText()).toContain("Ada Renz");
      expect(await letters.last().locator(".mail-team").innerText()).toBe("Team");
      expect(await page.locator(".mail-day").last().innerText()).toBe("Heute");
      expect(await letters.last().locator(".body iframe[sandbox]").count()).toBe(1);
      await letters.last().locator(".mail-reference").click();
      expect(await page.locator("article[data-highlight]").getAttribute("data-letter")).toBe("DemoMsg1");
      await page.getByRole("button", { name: "Klassische Ansicht" }).first().click();
      await page.locator(".mail-history summary").click();
      const jumps = page.locator(".mail-history button");
      expect(await jumps.count()).toBe(3);
      await jumps.nth(1).click();
      expect(await page.locator("article[data-highlight]").getAttribute("data-letter")).toBe("DemoMsg2");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("a message attachment opens in place and leaves modified clicks to the browser", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const initial = page.url();
      const file = page.locator('[data-letter="DemoMsg3"] a.file[href$="/attachments/DemoAtt2"]');
      await file.waitFor({ state: "visible" });
      const native = await file.evaluate((link) => {
        let kept = false;
        document.addEventListener(
          "click",
          (event) => {
            kept = !event.defaultPrevented;
            event.preventDefault();
          },
          { once: true },
        );
        link.dispatchEvent(new MouseEvent("click", { ctrlKey: true, cancelable: true, bubbles: true }));
        return kept;
      });
      expect(native).toBe(true);
      expect(await page.getByRole("dialog").count()).toBe(0);
      await page.route("**/messages/DemoMsg3/attachments/*", (route) => route.fulfill({ status: 404 }));
      const request = page.waitForRequest("**/messages/DemoMsg3/attachments/DemoAtt2?inline=true", { timeout: 12000 });
      await file.press("Enter");
      await request;
      await page.getByRole("dialog").last().waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").last().waitFor({ state: "hidden" });
      expect(page.url()).toBe(initial);
      expect(await file.evaluate((link) => link === document.activeElement)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("Chat and classic keep the newsletter isolated and the file counter opens the selected attachment", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&newsletter=1`);
    try {
      const latest = page.locator('[data-letter="DemoMsg3"]');
      const body = latest.frameLocator("iframe[sandbox]");
      await body.getByText("Ihre Lieferung").waitFor();
      const reference = latest.getByRole("button", { name: /^Zur Bezugsnachricht springen Du/ });
      expect(
        await reference
          .locator(":scope > span")
          .first()
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      await body.getByText("Ihre Lieferung").waitFor();
      expect(await body.getByRole("cell", { name: /Eiche Natur/ }).count()).toBe(1);
      expect(await latest.locator(".body table").count()).toBe(0);
      const head = page.locator('[data-k2-part="RecordHead"]');
      await head.getByRole("button", { name: /Anhänge.*2/ }).click({ timeout: 4000 });
      const request = page.waitForRequest("**/messages/DemoMsg3/attachments/DemoAtt2?inline=true", { timeout: 12000 });
      await page.route("**/messages/DemoMsg3/attachments/*", (route) => route.fulfill({ status: 404 }));
      await page.getByRole("menuitem", { name: /Lieferbedingungen/ }).click();
      await request;
      await page.getByRole("dialog").last().waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".mail-rp.thread").waitFor();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("Reply to an older message uses its own seed and keeps a started draft on its original source", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&forwarded=1`);
    try {
      const api = await answerReplyApi(page);
      const latest = page.locator('[data-letter="DemoMsg3"]');
      const editor = page.locator(".mail-write [contenteditable=true]").first();
      await editor.waitFor({ state: "attached" });
      const start = page.waitForRequest((request) => request.url().endsWith("/draft-seeds") && request.method() === "POST", {
        timeout: 8000,
      });
      await latest.getByRole("button", { name: "Nachrichtenaktionen" }).click();
      await page.getByRole("menuitem", { name: "Ursprünglichem Absender antworten" }).click({ timeout: 4000 });
      const input = (await start).postDataJSON().origin.input;
      expect(input.sourceMessageId).toBe("DemoMsg1");
      expect(input.intent).toBe("reply");
      expect(input.subject).not.toContain("WG:");
      await editor.waitFor();
      await editor.click();
      await page.keyboard.type("An Henrik");
      await page.locator('[data-letter="DemoMsg2"]').getByRole("button", { name: "Nachrichtenaktionen" }).click();
      await page.getByRole("menuitem", { name: "Antworten", exact: true }).click();
      await page.locator("[data-mail-reply-switch-failed]").waitFor({ timeout: 5000 });
      expect(await editor.innerText()).toContain("An Henrik");
      expect(api.commands).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);
  test("the header filters by tag and removes only the chosen tag from the current revision", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&extraTag`);
    try {
      const head = page.locator('[data-k2-part="RecordHead"]');
      const filter = head.getByRole("link", { name: "Angebot", exact: true });
      const href = await filter.getAttribute("href");
      expect(decodeURIComponent(href!)).toContain("Tag001");
      const requests: unknown[] = [];
      await page.route("**/conversations/Demo01/local-tags", (route) => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({
          json: { conversationId: "Demo01", conversationRevision: 3, tags: [{ id: "Tag002", name: "Rechnung", color: "#b45309" }] },
        });
      });
      await head.getByRole("button", { name: "Angebot entfernen" }).click();
      await filter.waitFor({ state: "detached", timeout: 4000 });
      expect(requests).toEqual([{ expectedRevision: 2, tagIds: ["Tag002"] }]);
      expect(await head.getByRole("link", { name: "Rechnung", exact: true }).count()).toBe(1);
      expect(await row(page, "Holzwerk Brandt").locator('[data-kind="tag"]').innerText()).toBe("Rechnung");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

  /** Opens the reply of the first conversation and types into Mail's editor in the frame. */
  const openReply = async (page: Page, text: string) => {
    await startReply(page);
    const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
    await editor.waitFor();
    await editor.click();
    await page.keyboard.type(text);
    return page.locator('[data-k2-part="Canvas"] .mail-write');
  };

  for (const width of [320, 390, 1440]) {
    test(`at ${width} px the HTML signature fits below the editable text and both send actions stay in reach`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&calendar`, width, undefined, async (page) => {
        await page.route("**/compose-signature", (route) =>
          route.fulfill({
            json: {
              text: "Mira Solberg",
              mailHtml:
                '<div class="mail-signature"><table><tr><td style="background:#0f766e;color:white;padding:10px">SK</td><td style="padding-left:12px"><strong>Mira Solberg</strong><br>Tischlerei Solberg &amp; Kramer<br><a href="mailto:mira@example.test">mira@example.test</a></td></tr></table></div>',
              html: null,
            },
          }),
        );
      });
      try {
        await answerReplyApi(page);
        await startReply(page);
        const composer = page.locator('[data-k2-part="Canvas"] .mail-write');
        const frame = composer.frameLocator("[data-mail-signature-frame]");
        await frame.getByText("Mira Solberg", { exact: true }).waitFor({ timeout: 8000 });
        await page.waitForFunction(() => (document.querySelector("[data-mail-signature-frame]")?.clientHeight ?? 0) > 40);
        expect(await frame.locator("body").evaluate((body) => body.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        const foot = composer.locator(".mail-foot");
        await foot.scrollIntoViewIfNeeded();
        await settled(page);
        const send = foot.getByRole("button", { name: "Senden", exact: true });
        const later = foot.getByRole("button", { name: "Weitere Sendeoptionen" });
        for (const button of [send, later]) {
          const box = (await button.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
        }
        if (process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/signature-light-${width}.png` });
        await foot.getByRole("button", { name: "Mehr", exact: true }).click();
        await page.getByRole("menuitem", { name: "Link einfügen" }).first().waitFor({ timeout: 5000 });
        expect(await page.getByText("Kalendereinladung", { exact: true }).count()).toBe(0);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  }

  test("the open reply sends what was typed through Mail's own send, from the frame's Send", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const api = await answerReplyApi(page);
      const composer = await openReply(page, "Danke, KW 49 passt uns.");
      const sent = api.nextSend();
      await composer.getByRole("button", { name: "Senden", exact: true }).click();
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
      const send = composer.getByRole("button", { name: "Senden", exact: true });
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
      // The failure's toast keeps 8 px from Send, never on it, so Send stays in reach for the next try (above it where
      // the foot holds at the window's bottom, below it where the band ends higher); and the stack stays folded with no
      // close button fading in while the page settles, since no pointer came to it.
      const sendBox = (await send.boundingBox())!;
      const toastBox = (await page.locator(".k2b-toast").first().boundingBox())!;
      const apart = toastBox.y + toastBox.height + 8 <= sendBox.y + 0.5 || toastBox.y >= sendBox.y + sendBox.height + 8 - 0.5;
      expect(apart).toBe(true);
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
        const phone = width < 1024;
        if (phone) {
          await startReply(page);
          const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
          await editor.waitFor();
          await editor.click();
          await page.keyboard.type("Danke, KW 49 passt uns.");
        } else await openReply(page, "Danke, KW 49 passt uns.");
        const reply = page.locator('[data-k2-part="Canvas"] .mail-write');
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
          await reply.getByRole("button", { name: "Mehr", exact: true }).click();
          const large = page.getByRole("menuitem", { name: "Groß schreiben" });
          await large.press("Enter");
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

  // Forward starts the reply box as a forward, and R
  // answers from the keyboard; a letter typed in a text field or in an open menu stays there.
  test("Weiterleiten forwards, and R focuses the reply where no field or menu takes the key", async () => {
    const mode = (target: Page) => target.locator('[data-mail-reply-box="mail"]').getAttribute("data-intent");
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      await startReply(page);
      await page.locator(".mail-write").getByRole("button", { name: "Mehr" }).click();
      await page.getByRole("menuitemradio", { name: "Weiterleiten" }).click();
      await page.locator('[data-mail-reply-box="mail"][data-intent="forward"]').waitFor();
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      expect(await mode(page)).toBe("forward");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
    const keys = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(keys);
      const editor = keys.locator('[data-mail-reply-box="mail"] [contenteditable="true"]').first();
      await editor.waitFor({ state: "attached" });
      // an open menu keeps its keys: R there answers nothing
      await keys
        .locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]')
        .getByRole("button", { name: "Weitere Aktionen" })
        .first()
        .click();
      await keys.getByRole("menu").first().waitFor();
      await keys.keyboard.press("r");
      await settled(keys);
      expect(await editor.evaluate((el) => el === document.activeElement)).toBe(false);
      await keys.keyboard.press("Escape");
      await keys.getByRole("menu").first().waitFor({ state: "detached" });
      await settled(keys);
      await keys.keyboard.press("r");
      await keys.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      expect(await mode(keys)).toBe("reply");
      await keys.waitForFunction(() => document.activeElement?.matches('[data-mail-reply-box="mail"] [contenteditable="true"]'));
      expect(errorsOf.get(keys)).toEqual([]);
    } finally {
      await keys.close();
    }
  }, 60_000);

  test("switching back from a note preserves the reply fields and their positions", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      await answerReplyApi(page);
      await startReply(page);
      await page.locator(".mail-address-toggle button").click();
      const row = () =>
        page.evaluate(() => {
          const composer = document.querySelector(".mail-write")!;
          const head = composer.querySelector(".mail-addresses")!;
          const x = (element: Element | null | undefined) => (element ? Math.round(element.getBoundingClientRect().x * 10) / 10 : null);
          const name = head.querySelector(".mail-recipient-pill");
          const from = head.querySelector(".mail-address:last-child button[aria-haspopup]");
          const words = composer.querySelector(".cm-placeholder");
          const style = words ? getComputedStyle(words) : null;
          return {
            mode: x(document.querySelector(".mail-reply-modes [role=radiogroup]")),
            to: x(head.querySelector(".mail-address")),
            name: x(name),
            nameText: name?.textContent?.trim(),
            from: x(from),
            fromMenu: from?.getAttribute("aria-haspopup"),
            placeholder: style && { size: style.fontSize, line: style.lineHeight, family: style.fontFamily, color: style.color },
          };
        });
      await settled(page);
      await page.locator('[data-k2-part="Canvas"] .cm-placeholder').waitFor();
      const resting = await row();
      const modes = page.locator(".mail-reply-modes");
      await modes.getByText("Interne Notiz").click();
      await page.locator('[data-mail-reply-box="note"]').waitFor();
      await modes.getByText("Antworten").click();
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first().waitFor();
      await page.locator('[data-k2-part="Canvas"] .cm-placeholder').waitFor();
      await settled(page);
      const opened = await row();
      // the open head has every part, so equal places compare numbers, not two missing parts
      for (const [part, value] of Object.entries(opened)) expect(value, part).not.toBeNull();
      for (const [part, value] of Object.entries(opened)) expect(value, part).not.toBeUndefined();
      // The reply draft stays in place while writing a note.
      expect(opened).toEqual(resting);
      expect(opened.mode).toBe(opened.to);
      // The name alone, whole while there is room; the address is the chip's hint.
      const chip = page.locator('[data-k2-part="Canvas"] .mail-recipient-pill');
      expect(await chip.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await chip.getAttribute("title")).toContain("einkauf@holzwerk-brandt.example");
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("internal notes match the conversation and chat composer in both themes", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&newsletter=1`, 390);
    try {
      await answerReplyApi(page);
      await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
      await page.locator(".mail-chat-method > button").nth(1).click();
      const frame = page.locator('.mail-reply-box-frame[data-mode="note"]');
      const saved = page.locator(".note[data-mine]").first();
      await frame.waitFor();
      await saved.waitFor({ state: "attached" });
      for (const dark of [false, true]) {
        await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
        await settled(page);
        const bubble = dark ? "rgb(48, 46, 32)" : "rgb(255, 253, 233)";
        expect(await saved.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(bubble);
        expect(await frame.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(bubble);
      }
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("an internal note grows with its text and can become a summary without sending a reply", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const writes: unknown[] = [];
      await answerReplyApi(page);
      await page.route("**/api/mail/mailboxes/Box001/conversations/Demo01/summary", async (route) => {
        writes.push(route.request().postDataJSON());
        await route.fulfill({ json: summaryState({ summary: "Neue Zusammenfassung", summaryRevision: 2 }) });
      });
      await page.locator(".mail-start").getByText("Interne Notiz").click();
      const note = page.locator('[data-mail-reply-box="note"]');
      const field = note.getByRole("textbox");
      await field.fill("Eine **interne** Notiz.\n".repeat(50));
      await settled(page);
      expect(await field.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      await field.fill("Neue Zusammenfassung");
      await page.locator(".mail-reply-modes").getByText("Zusammenfassung").click();
      await note.getByRole("button", { name: "Zusammenfassung speichern" }).click();
      await note.waitFor({ state: "hidden" });
      expect(writes).toEqual([{ summary: "Neue Zusammenfassung", expectedSummaryRevision: 1 }]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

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
      await page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"]').waitFor({ state: "hidden" });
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
      await composer.getByRole("button", { name: "Cc / Bcc", exact: true }).click();
      await composer.locator(".mail-inline-draft-rows").first().waitFor();
      expect(await composer.locator(".mail-inline-draft-rows input").count()).toBe(2);
      // Cc and Bcc have their rows now; the head no longer offers them.
      expect(await composer.getByRole("button", { name: "Cc / Bcc", exact: true }).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  // As in v1: a list scrolled down holds the focused row in place; at the very top the new mail shows above.
  test("a live mail keeps the focused row focused and a scrolled list where it was", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, 560);
    try {
      const list = page.locator('[data-k2-part="Pane"] > [data-scroll-preserve^="mail-list-"]');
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
      const draft = page.locator('[data-k2-part="List"] [data-k2-part="Row"]').filter({ hasText: "Re: Treppe Haus am Hang" });
      await draft.locator(":scope > a[href]").click();
      await page.waitForURL(/draftView=Drf001/);
      await detail.locator(".mail-rp.ohead h1", { hasText: "Re: Treppe Haus am Hang" }).waitFor();
      const shown = async () => ({
        current: await draft.getAttribute("aria-current"),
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
          factRows: width < 1024 ? 1 : Math.min(measured.factRows, 2),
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
      const page = await mailV2Page(browser, server, { viewport: { width, height: width < 1024 ? 844 : 900 } });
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
        const cc = draftWindow.locator(".mail-recipient-control").nth(1);
        const field = cc.locator("input");
        await field.fill("a@b.de, c@d.de");
        await field.press("Enter");
        const pills = cc.locator(".mail-recipient-pill");
        await pills.nth(1).waitFor({ timeout: 5000 });
        const measure = () =>
          cc.evaluate((control) => {
            const last = control.querySelector(".mail-recipient-pill-shell:last-of-type")!.getBoundingClientRect();
            const row = control.getBoundingClientRect();
            return [row.height, last.left, last.top - row.top, last.width];
          });
        await settled(page);
        const before = await measure();
        expect(
          await cc
            .locator(".mail-recipient-pill-shell")
            .first()
            .evaluate((el) => getComputedStyle(el).backgroundColor),
        ).not.toBe("rgba(0, 0, 0, 0)");
        await pills.first().click();
        await cc.locator(".mail-recipient-edit").waitFor({ timeout: 5000 });
        await settled(page);
        expect(await measure()).toEqual(before);
        expect(await field.inputValue()).toBe("a@b.de");
        await field.fill("invalid@");
        await field.press("Tab");
        await cc.locator('input[aria-invalid="true"]').waitFor({ timeout: 5000 });
        expect(await cc.locator("input").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  test("a reader sees the summary author without controls to change or delete the text", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&reader`, 390);
    try {
      const current = page.locator('[role="note"][aria-label="Zusammenfassung"]');
      await current.locator(".by .bm").waitFor();
      expect(await current.getByRole("button", { name: /Zusammenfassung (bearbeiten|löschen)/ }).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const width of [1440, 390] as const)
    test(`at ${width} px the grey summary aligns with the reply, folds, and keeps the attribution below the text`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        await startReply(page);
        const brief = page.locator("details.brief");
        const author = brief.locator(".by .bm");
        expect(await author.innerText()).toBe("Von einer Automation geschrieben");
        for (const name of ["Zusammenfassung bearbeiten", "Zusammenfassung löschen"])
          await brief.getByRole("button", { name }).waitFor({ state: "visible" });
        await settled(page);
        const area = await brief.evaluate((element) => {
          const reply = document.querySelector(".mail-reply-box-frame")!.getBoundingClientRect();
          const box = element.getBoundingClientRect();
          const probe = document.createElement("span");
          probe.style.background = "var(--k2-n50)";
          element.append(probe);
          const grey = getComputedStyle(element).backgroundColor === getComputedStyle(probe).backgroundColor;
          probe.remove();
          return {
            grey,
            edges: [box.x - reply.x, box.width - reply.width],
            gap: box.top - reply.bottom,
            rounded: getComputedStyle(element).borderRadius,
            footer:
              element.querySelector(".by")!.getBoundingClientRect().top >= element.querySelector(".bt")!.getBoundingClientRect().bottom,
          };
        });
        expect(await brief.locator(".ti-notes").count()).toBe(1);
        expect(area).toEqual({ grey: true, rounded: "10px", edges: [0, 0], gap: 16, footer: true });
        await brief.locator("summary").click();
        await author.waitFor({ state: "hidden" });
        await brief.locator("summary").click();
        await author.waitFor({ state: "visible" });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  // Composer v4 (cloud-dev/mail-composer-v4 v2): the reply is a band across the reader with no frame; it grows with
  // its text, the reader scrolls, and the foot with Send stays at the bottom of the view with only a 1 px line.
  // `MAIL_V2_SCREENSHOTS=<dir>` keeps light pictures for review.
  for (const width of [1440, 390] as const)
    test(`at ${width} px the reply is a band across the reader that grows with its text, its foot at the bottom of the view`, async () => {
      const phone = width < 1024;
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width, undefined, async (page) => {
        if (!phone) return;
        // A phone's keyboard (iOS) shrinks only the visual viewport; this page's stands in for it, so the test can
        // open a keyboard of a given height (`keyboard(px)`) before the reply's band starts watching it.
        await page.addInitScript(() => {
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
      });
      const shots = process.env.MAIL_V2_SCREENSHOTS;
      try {
        await answerReplyApi(page);
        if (phone) {
          await startReply(page);
          const editor = page.locator('[data-k2-part="Canvas"] [data-mail-reply-box="mail"] [contenteditable="true"]').first();
          await editor.waitFor();
          await editor.click();
          await page.keyboard.type("Guten Tag Herr Brandt,");
        } else {
          await startReply(page);
          if (shots) {
            await page.locator(".mail-write [contenteditable=true]").waitFor();
            await settled(page);
            await page.screenshot({ path: `${shots}/band-rest-light-${width}.png` });
          }
          await openReply(page, "Guten Tag Herr Brandt,");
        }
        const composer = '[data-k2-part="Canvas"] .mail-write';
        await page.locator(`${composer} [data-mail-draft-signature]`).getByText("Tischlerei Solberg & Kramer").waitFor();
        // the phone's foot gives way to the reply's own foot while the reply is written
        if (phone) await page.getByRole("toolbar", { name: "Antworten" }).waitFor({ state: "hidden" });
        await settled(page);
        if (shots) await page.screenshot({ path: `${shots}/band-light-${width}.png` });
        const send = page.locator(composer).getByRole("button", { name: "Senden", exact: true });
        await send.waitFor({ timeout: 5000 });
        const foot = page.locator(composer).locator(".mail-foot");
        expect(
          await foot.evaluate((bar) => {
            const box = bar.getBoundingClientRect();
            return [...bar.querySelectorAll("button")].every((button) => {
              const rect = button.getBoundingClientRect();
              return rect.width === 0 || (rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom);
            });
          }),
        ).toBe(true);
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
        const inset = 16 + 12; // reader edge and composer padding
        expect(band).toEqual({ left: inset, width: -2 * inset, radius: "0px", side: "0px", under: "0px" });

        // the whole writing room takes a click: the empty room under the text and the band's edge focus the text with
        // the caret at its end; nothing gets selected and nothing moves
        for (const where of ["under the text", "at the edge"] as const) {
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await settled(page);
          const spot = await page.evaluate(
            ({ selector, where }) => {
              const element = document.querySelector(selector)!;
              const write = element.querySelector(".mail-reply-frame-body")!.getBoundingClientRect();
              const signature = element.querySelector("[data-mail-draft-signature]")!.getBoundingClientRect();
              return { x: where === "at the edge" ? write.left + 6 : write.left + write.width / 2, y: signature.top - 10 };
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
          const foot = element.querySelector(".mail-foot")!.getBoundingClientRect();
          const selection = getSelection();
          const caret = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
          return {
            innerScroll: inner.length,
            footAtBottom: Math.abs(foot.bottom - bottom) <= 1,
            line: getComputedStyle(element.querySelector(".mail-foot")!).borderTopWidth,
            shadow: getComputedStyle(element.querySelector(".mail-foot")!).boxShadow,
            caretAboveFoot: caret !== null && caret.bottom <= foot.top + 1,
            // no mask or fade lies over the foot: none on the band or any element around it
            masked: (() => {
              const found: string[] = [];
              for (let node: HTMLElement | null = element.querySelector(".mail-foot"); node; node = node.parentElement) {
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
            const foot = document.querySelector(`${selector} .mail-foot`)!.getBoundingClientRect();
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

  test("the open composer spans the thread and draws no second line", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, 1440, 2200);
    try {
      await startReply(page);
      const line = page.locator(".mail-reply-modes");
      await line.waitFor();
      await page.locator('[data-k2-part="Canvas"] [contenteditable="true"]').first().waitFor();
      // The seed carries the sender's signature, as the server derives it; the open frame shows it once it loaded.
      await page.locator('[data-k2-part="Canvas"] [data-mail-draft-signature]').getByText("Tischlerei Solberg & Kramer").waitFor();
      await settled(page);
      const open = await page.locator('[data-k2-part="Canvas"] .mail-write').boundingBox();
      const tabs = await line.boundingBox();
      expect(open?.x).toBe(tabs?.x);
      expect(open?.width).toBe(tabs?.width);
      expect(open?.y).toBe((tabs?.y ?? 0) + (tabs?.height ?? 0));
      const parts = (scope: string) =>
        page.evaluate((selector) => {
          const composer = document.querySelector(selector)!;
          const height = (part: string) => composer.querySelector(part)!.getBoundingClientRect().height;
          return { head: height(".mail-destination"), foot: height(".mail-foot") };
        }, scope);
      // V23 has one divider, a 12px gap and a 36px send action.
      expect(await parts('[data-k2-part="Canvas"] .mail-write')).toEqual({ head: 45, foot: 49 });
      expect(await layoutProblems(page)).toEqual([]);
      expect(await linesInsideMessages(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  const selectionKeepsLayout = async (width: number) => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
    try {
      await selectAll(page);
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
        document.querySelectorAll('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"] .k2-row-l1'),
      ))
        if (line.getBoundingClientRect().height > 20.5) found.push(`"${line.textContent?.trim()}" wraps in its row`);
      return found;
    });
  const cutAt = async (width: number, select: boolean) => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
    try {
      if (select) await selectAll(page);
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

describe("Mailbox actions and settings", () => {
  const headMenu = (page: Page) => page.locator('.k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" });
  const sidebarMenu = (page: Page, name: string) =>
    page.locator("[data-k2-part=Nav]").getByRole("treeitem", { name, exact: true }).press("Shift+F10");
  const actions = (page: Page) => page.getByRole("menuitem").allTextContents();
  test("the head and sidebar offer the same mailbox actions and use the selected mailbox's access", async () => {
    const page = await open(MAIL_V2_PATH + "?permission=assigned-only");
    try {
      await headMenu(page).click();
      await page.getByRole("menuitem", { name: "Kontakt lösen" }).waitFor();
      const limited = await actions(page);
      expect(limited).toHaveLength(2);
      await page.keyboard.press("Escape");
      await sidebarMenu(page, "Kontakt");
      await page.getByRole("menuitem", { name: "Kontakt lösen" }).waitFor();
      expect(await actions(page)).toEqual(limited);
      await page.keyboard.press("Escape");
      await sidebarMenu(page, "Rechnungen");
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      expect(await actions(page)).toHaveLength(4);
      expect(await page.getByRole("menuitem", { name: /^Ereignisse/ }).getAttribute("href")).toBe("/app/mail/Box002?view=events");
      await page.route("**/Box002/settings-context", (route) => {
        const context = mailboxContext("read");
        return route.fulfill({ json: { ...context, mailbox: { ...context.mailbox, id: "Box002", name: "Rechnungen" } } });
      });
      await page.route("**/Box002/details", (route) =>
        route.fulfill({ json: { permission: "read", account: null, access: [], hiddenAccessCount: 0, lastSyncAt: null } }),
      );
      await page.route("**/Box002/folders", (route) => route.fulfill({ json: [] }));
      await page.getByRole("menuitem", { name: "Einstellungen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("rechnung@solberg-kramer.example", { exact: true }).first().waitFor();
      expect(await dialog.getByRole("tab", { name: /Status|Geteilte Anhänge/ }).count()).toBe(0);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 40000);
  test("one dialog manages links from the overview, cancels and confirms revocation, then sets up email links", async () => {
    let revoked = 0;
    const page = await open(MAIL_V2_PATH + "?permission=admin", 1440, 900, async (page) => {
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "registerProtocolHandler", {
          value: (protocol: string) => (document.body.dataset.protocol = protocol),
        }),
      );
      await page.route("**/Box001/settings-context", (route) => {
        const context = mailboxContext("admin");
        return route.fulfill({ json: { ...context, mailbox: { ...context.mailbox, id: "Box001", name: "Kontakt" } } });
      });
      await page.route("**/Box001/health", (route) => route.fulfill({ json: { ...health, mailboxId: "Box001" } }));
      await page.route("**/Box001/operations?*", (route) => route.fulfill({ json: { ...operations, mailboxId: "Box001" } }));
      await page.route("**/Box001/commands", (route) => route.fulfill({ json: {} }));
      await page.route("**/Box001/details", (route) =>
        route.fulfill({
          json: {
            permission: "admin",
            account: { email: "kontakt@example.org", server: "example.org" },
            access: [],
            hiddenAccessCount: 0,
            lastSyncAt: null,
            activeLinks: revoked ? 0 : 1,
          },
        }),
      );
      await page.route("**/Box001/attachment-links?*", (route) =>
        route.fulfill({
          json: {
            items: [
              {
                id: "Lnk001",
                filename: "Preisliste.pdf",
                contentType: "application/pdf",
                downloadCount: 2,
                maxDownloads: 5,
                expiresAt: "2026-12-24T10:00:00Z",
                revokedAt: revoked ? MAIL_V2_NOW : null,
                passwordProtected: false,
              },
              {
                id: "Lnk002",
                filename: "Lieferschein.pdf",
                contentType: "application/pdf",
                downloadCount: 1,
                maxDownloads: null,
                expiresAt: "2026-11-24T10:00:00Z",
                revokedAt: null,
                passwordProtected: false,
              },
            ],
            nextCursor: null,
          },
        }),
      );
      await page.route("**/Box001/attachment-links/Lnk001", async (route) => {
        expect(route.request().method()).toBe("DELETE");
        revoked++;
        await route.fulfill({ json: {} });
      });
    });
    try {
      await headMenu(page).click();
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      const full = await actions(page);
      expect(full).toHaveLength(4);
      await page.keyboard.press("Escape");
      await sidebarMenu(page, "Kontakt");
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      expect(await actions(page)).toEqual(full);
      await page.getByRole("menuitem", { name: "Einstellungen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("1 aktiver Link").waitFor();
      await dialog.getByRole("button", { name: "Status ansehen" }).click();
      const request = page.waitForRequest("**/Box001/commands");
      const refreshed = page.waitForResponse("**/Box001/health");
      await dialog.getByRole("button", { name: "Jetzt abrufen", exact: true }).click();
      expect((await request).postDataJSON()).toMatchObject({ kind: "sync_mailbox" });
      await refreshed;
      await dialog.getByRole("tab", { name: "Postfach", exact: true }).click();
      await dialog.getByRole("button", { name: "Verwalten", exact: true }).click();
      await dialog.getByText("Preisliste.pdf").waitFor();
      expect(await dialog.getByRole("tab", { name: "Geteilte Anhänge" }).evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await dialog.getByRole("heading", { level: 3 }).allTextContents()).toEqual(["Öffentliche Links zu Anhängen"]);
      await dialog.getByText(/Abgelaufen/).waitFor();
      const revoke = dialog.getByRole("button", { name: "Widerrufen", exact: true });
      await revoke.click();
      expect(await dialog.count()).toBe(1);
      await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
      expect(revoked).toBe(0);
      await revoke.click();
      await dialog.getByRole("button", { name: "Link widerrufen", exact: true }).click();
      await revoke.waitFor({ state: "hidden" });
      expect(revoked).toBe(1);
      await dialog.getByRole("tab", { name: "Postfach", exact: true }).click();
      await dialog.getByText("Kein aktiver Link").waitFor();
      await dialog.getByRole("tab", { name: "E-Mail-Links" }).click();
      expect(await dialog.getByRole("heading", { level: 3 }).allTextContents()).toEqual(["E-Mail-Adressen mit Cloud Mail öffnen"]);
      await dialog.getByRole("button", { name: "Im Browser einrichten" }).click();
      expect(await page.locator("body").getAttribute("data-protocol")).toBe("mailto");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 40000);
});
