import { describe, expect, test } from "bun:test";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Locator, Page, Route } from "playwright";
import { browserName, hoverInPlace, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { publishedDetails } from "../../../../../../scripts/fixtures/panel-references";
import { health, operations } from "./_components/mail-operations.test-fixture";
import { context as mailboxContext } from "./_components/mailbox-settings.test-fixture";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";
import { answerReplyApi, focusedRow, MAIL_V2_PATH, mailV2Suite, row, rowLink, startReply } from "./mail-v2-suite.test-fixture";

// Mail's mailbox on the @k2b/ui v2: the real island and controller with the mockup's data. The boxes of its
// parts are the numbers measured in the approved mockup (mail.html, the same frame as the Fibel screen tests), and
// the behaviour is v1's: rows open in place, Escape returns to the row, a live mail keeps the focus and the scroll.
const suite = mailV2Suite();
const { open, errorsOf } = suite;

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

/**
 * What `measureV2Layout` finds on the workspace, without one rule the mailbox's port leaves on purpose: the first lines
 * of the list and the reader need not meet across the seam. The approved mockup (cloud-dev/m-mail-v2 v2) gives the list
 * its figure and the reader its taller head with facts, so their lines stand at different heights there too.
 */
const layoutProblems = async (page: Page) =>
  (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems.filter((problem) => !problem.includes("meet across the seam"));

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
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height: 820 } });
      try {
        // Hold the island imports, leaving document loading and WebKit's font readiness free to finish.
        await page.addInitScript(() => {
          Object.assign(window, {
            mailV2Hydration: new Promise<void>((resolve) => window.addEventListener("hydrate-mail", () => resolve())),
          });
        });
        await page.goto(suite.server.url + path);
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
      await page.locator("[data-k2b-toast-container]").getByText("Senden rückgängig gemacht.").waitFor({ state: "visible" });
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
    const html = await (await fetch(`${suite.server.url}${MAIL_V2_PATH}`)).text();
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

  test("Enter keeps the search fields, folder and original selection until the search is cleared", async () => {
    const state = {
      expression: {
        type: "and",
        expressions: [
          { type: "folder_id", folderId: "Filed1" },
          { type: "text", field: "subject", query: "Holz", match: "words" },
        ],
      },
      sort: "newest",
    };
    const query = new URLSearchParams({
      q: "Holz",
      qFields: "subject",
      search: JSON.stringify(state),
      searchFrom: "folder=Filed1&conversation=Demo01",
    });
    const page = await open(MAIL_V2_PATH + "?" + query);
    try {
      const field = page.locator('[data-k2-workspace] [data-slot="head"] input[type="search"]');
      await field.fill("Angebot");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("q") === "Angebot");
      const params = new URL(page.url()).searchParams;
      expect(params.get("qFields")).toBe("subject");
      expect(JSON.parse(params.get("search") ?? "null")).toMatchObject({
        expression: { expressions: [{ folderId: "Filed1" }, { query: "Angebot", field: "subject" }] },
      });
      await field.fill("");
      await field.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("folder") === "Filed1" && url.searchParams.get("conversation") === "Demo01");
    } finally {
      await page.close();
    }
  }, 30_000);

  test("a search that could not be loaded keeps the list, says so and offers a retry", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      const asked: string[] = [];
      await page.route(/\/Box001\/workspace-(route|list)\?/, (route) => {
        const href = new URL(route.request().url()).searchParams.get("href") ?? "";
        if (!href.includes("q=zzzz")) return route.continue();
        asked.push(href);
        return asked.length === 1 ? route.fulfill({ status: 503 }) : route.continue();
      });
      const field = page.locator('[data-k2-workspace] [data-slot="head"] input[type="search"]');
      await field.fill("zzzz");
      await field.press("Enter");
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor({ timeout: 5000 });
      await page.locator("[data-k2b-toast-container]").getByText("Die Postfachansicht konnte nicht geöffnet werden.").waitFor();
      await row(page, "Holzwerk Brandt").waitFor({ state: "visible" });
      expect(new URL(page.url()).searchParams.has("q")).toBe(false);
      await retry.click();
      await page.waitForURL((url) => url.searchParams.get("q") === "zzzz");
      await retry.waitFor({ state: "detached" });
      expect(asked).toHaveLength(2);
      expect(await field.inputValue()).toBe("zzzz");
      expect(documents).toEqual([]);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  test("send problems stay reachable beside the outbox and the open mailbox is excluded from Hidden", async () => {
    const page = await open(MAIL_V2_PATH + "?sendProblems=1&hiddenOpen=1");
    try {
      const nav = page.locator('[data-k2-part="Nav"]');
      await nav.getByRole("button", { name: "Ausgeblendet (1)" }).waitFor();
      await nav.getByRole("link", { name: /Versandprobleme/ }).click();
      await page.waitForURL(/view=send_problems/);
      const quiet = await open(MAIL_V2_PATH);
      try {
        await quiet.locator('[data-k2-part="Nav"] a[href$="scheduled=1"]').first().waitFor();
        expect(
          await quiet
            .locator('[data-k2-part="Nav"]')
            .getByRole("link", { name: /Versandprobleme/ })
            .count(),
        ).toBe(0);
      } finally {
        await quiet.close();
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  test("the mailbox menu switches list mode and offers a way back", async () => {
    const page = await open(MAIL_V2_PATH);
    try {
      const choose = async () => {
        await page.locator('.k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Darstellung" }).click();
      };
      await choose();
      const sent = page.waitForRequest((req) => new URL(req.url()).searchParams.get("listMode") === "messages");
      await page.getByText("Nachrichtenansicht", { exact: true }).click();
      await sent;
      await settled(page);
      await choose();
      await page.getByText("Unterhaltungsansicht", { exact: true }).waitFor();
    } finally {
      await page.close();
    }
  }, 30_000);

  test("on the phone the mailbox menu is a sheet, and the list mode is its next step inside the window", async () => {
    const page = await open(MAIL_V2_PATH, 390);
    try {
      await page.locator('.k2-ws-main > [data-slot="head"]').getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.locator('.k2-menu[data-presentation="sheet"]').waitFor();
      await page.getByRole("menuitem", { name: "Darstellung" }).click();
      const choices = page.getByRole("menuitemradio");
      await choices.first().waitFor();
      await settled(page);
      expect(await choices.allTextContents()).toEqual(["Unterhaltungsansicht", "Nachrichtenansicht"]);
      for (const choice of await choices.all()) {
        const place = (await choice.boundingBox())!;
        expect(place.x).toBeGreaterThanOrEqual(0);
        expect(place.x + place.width).toBeLessThanOrEqual(390);
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  // One page per test: a whole Mail page boots in about 2 s in WebKit, so two in one test left no room in its 5 s (#5595).
  test("a failed list says what failed in words and offers to try again", async () => {
    const failed = await open(`${MAIL_V2_PATH}?listError=load_failed`);
    try {
      const notice = failed.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await notice.waitFor({ state: "visible" });
      expect(await notice.textContent()).toContain("Die Unterhaltungen konnten nicht geladen werden.");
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
      expect(page.url()).toBe(suite.server.url + second);
      await list("Box002").waitFor({ state: "visible" });
      await retry.click();
      await list("Box001").waitFor({ timeout: 5000 });
      expect(page.url()).toBe(suite.server.url + MAIL_V2_PATH);
      await page.goForward();
      await list("Box002").waitFor({ timeout: 5000 });
      expect(page.url()).toBe(suite.server.url + second);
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
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
    const errors = pageErrors(page);
    const save = Promise.withResolvers<void>();
    try {
      await answerReplyApi(page);
      await page.route("**/Box001/drafts/DrfNew", async (route) => {
        if (route.request().method() === "PUT") await save.promise;
        await route.fallback();
      });
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      await page.goto(`${suite.server.url}${MAIL_V2_PATH}?compose=choose&permission=admin`);
      await waitForMailV2(page);
      const draft = page.locator('[data-mail-compose-window="DrfNew"]');
      const subject = draft.locator(".k2-composer-field").nth(2).locator("input");
      await subject.fill("Liefertermin");
      const code = page.locator('[data-k2-part="Nav"] a[href="/app/mail/Box001/code"]');
      await code.click({ timeout: 5000 });
      await page
        .locator("[data-k2b-toast-container]")
        .getByText("Speichere oder schließe den Entwurf vor dem Seitenwechsel.")
        .waitFor({ timeout: 5000 });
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
    test(`at ${width} px the reader keeps its subject whole and its actions in its head`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        const pane = page.locator('[data-k2-part="Pane"][data-detail]');
        const title = pane.locator('[data-k2-part="RecordHead"] h1');
        await title.waitFor();
        await settled(page);
        // whole beside the actions, or at the start of the row under the head
        const cut = await title.evaluate((node) => node.scrollHeight > node.clientHeight + 8 || node.scrollWidth > node.clientWidth + 1);
        if (cut) expect(await pane.locator(".k2-ohead-whole > b").innerText()).toBe((await title.textContent())!);
        const controls = pane.locator(".k2-ohead-end button:visible");
        expect(await controls.count()).toBeGreaterThan(0);
        const edge = (await title.boundingBox())!;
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

  test("two message hits count as a single conversation for Select all and Later", async () => {
    const page = await open(MAIL_V2_PATH + "?sameConversation=1");
    try {
      const changes: string[] = [];
      await page.route("**/conversations/*/collaboration", (route) => {
        changes.push(route.request().url());
        return route.fulfill({ json: { snoozedUntil: "2026-12-10T08:00:00.000Z", revision: 2 } });
      });
      await startSelection(page);
      const status = page.locator('[data-k2-part="StatusRow"][data-selecting]');
      expect(await status.getByRole("checkbox").isChecked()).toBe(true);
      expect(await status.textContent()).toContain("1 ausgewählt");
      await status.getByRole("button", { name: /^Später: Morgen/ }).click();
      await status.waitFor({ state: "detached" });
      expect(changes).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);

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
      // what deletes is red in the bar, its neighbours are not
      expect(await status.getByRole("button", { name: "Löschen", exact: true }).getAttribute("data-danger")).toBe("");
      expect(await status.getByRole("button", { name: "Archivieren", exact: true }).getAttribute("data-danger")).toBeNull();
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
      await page.getByRole("menu").getByRole("menuitem", { name: "Antworten" }).waitFor();
      if (process.env.MAIL_V2_SCREENSHOTS) await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/mail-row-light-1440.png` });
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
      if (folded.length > 7) expect(await page.getByRole("menu").getByRole("group", { name: "Markieren" }).count()).toBe(1);
      if (process.env.MAIL_V2_SCREENSHOTS)
        await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/mail-selection-light-1440.png` });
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
        if (process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/mail-reader-light-${width}.png` });
        expect(await menu.getByRole("group", { name: "Schreiben" }).count()).toBe(0);
        for (const name of ["Markieren", "Organisieren"]) expect(await menu.getByRole("group", { name }).count()).toBe(1);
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
      if (process.env.MAIL_V2_SCREENSHOTS)
        await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/mail-message-light-1440.png` });
      await page.getByRole("menu").getByRole("menuitem", { name: "Antworten" }).waitFor();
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
        await phone.locator('[data-k2-part="Pane"][data-detail] .k2-ohead-end').getByRole("button", { name: "Weitere Aktionen" }).click();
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

  const ownNote = {
    id: "DemoNote2",
    conversationId: "Demo01",
    body: "Zwischenstand",
    revision: 3,
    canEdit: true,
    canDelete: true,
    author: { kind: "user", id: "user-mira", displayName: "Mira Solberg", avatarHash: null },
    createdAt: MAIL_V2_NOW,
    updatedAt: MAIL_V2_NOW,
    deletedAt: null,
    editedAt: null,
    referencedMessageId: null,
  };

  test("a note keeps its text in the dialog until it is saved, and a newer version is replaced only by choice", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`);
    try {
      const revisions: number[] = [];
      await page.route("**/Demo01/comments**", (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: { items: [ownNote], nextCursor: null } });
        const edit = route.request().postDataJSON();
        revisions.push(edit.expectedRevision);
        return revisions.length === 1
          ? route.fulfill({ status: 503, json: { message: "Offline" } })
          : revisions.length === 2
            ? route.fulfill({ status: 409, json: { message: "Conflict" } })
            : route.fulfill({ json: { ...ownNote, revision: 4, body: edit.body } });
      });
      await settled(page);
      // the message beside it keeps its frame while the note changes
      const frame = await page.locator('[data-letter="DemoMsg3"] iframe').first().elementHandle();
      await page.locator('[role="note"]', { hasText: "Ich rufe Brandt" }).getByRole("button", { name: "Notiz bearbeiten" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("Meine Fassung");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByRole("alert").waitFor();
      expect(await dialog.getByRole("textbox").inputValue()).toBe("Meine Fassung");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByText("Zwischenstand").waitFor();
      expect(await dialog.getByRole("textbox").inputValue()).toBe("Meine Fassung");
      await dialog.getByRole("button", { name: "Meine Version übernehmen" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(revisions).toEqual([2, 2, 3]);
      await page.locator('[role="note"]', { hasText: "Meine Fassung" }).waitFor();
      expect(await frame!.evaluate((element) => element.isConnected)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("parts that failed to load are named once with a retry, and an empty message differs from one whose text failed", async () => {
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&partial=1`);
    try {
      const failed = page.locator('[data-k2-part="Notice"]').filter({ hasText: "Interne Notizen" });
      expect(await failed.count()).toBe(1);
      for (const name of ["Zusammenfassung", "Entwürfe"]) expect(await failed.textContent()).toContain(name);
      expect(await failed.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
      expect(await page.locator("article.msg").count()).toBe(3);
      await page
        .locator(`[data-letter="DemoMsg2"] [data-k2-part="Empty"][data-quiet]`, { hasText: "Diese Nachricht hat keinen Inhalt." })
        .waitFor();
      const asked = page.waitForRequest("**/DemoMsg1/body-request");
      await page.locator('[data-letter="DemoMsg1"]').getByRole("button", { name: "Erneut versuchen" }).click();
      expect((await asked).postDataJSON()).toEqual({ retry: true });
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a message without its text asks the mailbox for it once it is in view, and says when the mailbox cannot answer", async () => {
    const asked: unknown[] = [];
    const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&message=DemoMsg1&pendingText=1`, 390, 844, async (page) => {
      await page.route("**/DemoMsg1/body-request", (route) => {
        asked.push(route.request().postDataJSON());
        return route.fulfill({ json: { state: "unavailable", waitedMs: 0 } });
      });
    });
    try {
      const message = page.locator('[data-letter="DemoMsg1"]');
      // one quiet line in the place of the text, with its retry in the sentence and no box
      const unavailable = message.locator(`[data-k2-part="Failed"][data-quiet]`, {
        hasText: "Mail kann den Inhalt gerade nicht vom Postfach laden.",
      });
      await unavailable.waitFor();
      expect(await message.locator(`[data-k2-part="Notice"]`, { hasText: "Postfach" }).count()).toBe(0);
      expect(asked).toEqual([{}]);
      const answered = page.waitForResponse("**/DemoMsg1/body-request");
      await message.getByRole("button", { name: "Erneut versuchen" }).click();
      await answered;
      await unavailable.waitFor();
      expect(asked).toEqual([{}, { retry: true }]);
    } finally {
      await page.close();
    }
  }, 60_000);

  for (const width of [1440, 390]) {
    test(`${width}: a link to an older message brings it into view and leaves the focus alone`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&message=DemoMsg1`, width);
      try {
        await page.waitForFunction(() => {
          const box = document.querySelector('[data-letter="DemoMsg1"]')?.getBoundingClientRect();
          return box && box.top >= 0 && box.bottom <= innerHeight;
        });
        expect(await page.evaluate(() => document.activeElement?.closest("[data-letter]") ?? null)).toBeNull();
      } finally {
        await page.close();
      }
    }, 60_000);
  }

  for (const view of ["classic", "chat"])
    test(`${view}: an older message opened from the list stays in view until the reader scrolls`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01&sameConversation=1`, 1440, 480);
      try {
        await settled(page);
        if (view === "chat") await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
        // Scrolls without an event the page could hear first, as a wheel over a mail's own frame does.
        const scrolled = (by: number) =>
          page.locator('[data-letter="DemoMsg1"]').evaluate((node, by) => {
            let scroller = node.parentElement!;
            while (!["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement!;
            scroller.scrollTop += by;
            return node.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          }, by);
        // The message between the oldest and the newest takes its height late.
        const grow = async (px: number) => {
          await page.locator('[data-letter="DemoMsg2"]').evaluate((node, px) => {
            node.style.paddingBottom = `${px}px`;
          }, px);
          await settled(page);
        };
        await page.locator('[data-k2-part="VirtualList"] a[href*="message=DemoMsg1"]').click();
        await page.waitForURL(/message=DemoMsg1/);
        await settled(page);
        await grow(300);
        const held = await scrolled(0);
        expect(held).toBeGreaterThan(-2);
        expect(held).toBeLessThan(400);
        await scrolled(view === "chat" ? 150 : -150);
        await settled(page);
        await grow(340);
        expect(Math.abs((await scrolled(0)) - held)).toBeGreaterThan(100);
      } finally {
        await page.close();
      }
    }, 60_000);

  test("a hit in an attachment names the file in its row", async () => {
    const page = await open(`${MAIL_V2_PATH}?attachmentHit=1`);
    try {
      expect(await row(page, "Holzwerk Brandt").first().textContent()).toContain("Angebot-4471.pdf");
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
        if (request.method() === "PATCH")
          return route.fulfill({ json: { ...ownNote, body: request.postDataJSON().body, revision: ownNote.revision } });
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
      // the dialog closes once the server has the text
      await dialog.waitFor({ state: "hidden" });

      await page
        .locator('[role="note"]', { hasText: "Ich rufe Brandt heute noch an." })
        .getByRole("button", { name: "Notiz löschen" })
        .click();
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

  // The server sends the hits as the browser then shows them; without a match only the empty place speaks.
  test("the server sends the search's head row and its marks; no match has no head row, and English says results", async () => {
    const html = await (await fetch(`${suite.server.url}${MAIL_V2_PATH}?q=Angebot`)).text();
    expect(html).toContain("3 Treffer");
    expect(html).toContain('data-k2-part="Hit"');
    const none = await open(`${MAIL_V2_PATH}?q=Angebot%202027&inbox=empty`);
    try {
      expect(await none.locator(".msearch").count()).toBe(0);
      expect(await none.getByText("Keine Treffer für „Angebot 2027“").count()).toBe(1);
      // one way back: the underlined word in the empty place's sentence
      expect(await none.getByRole("link", { name: "die Suche leeren" }).count()).toBe(1);
      expect(await none.getByRole("link", { name: "Suche zurücksetzen" }).count()).toBe(0);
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

  test("at 1024 px views under Weitere keep their links and open in place", async () => {
    const page = await open(MAIL_V2_PATH, 1024);
    try {
      await page.evaluate(() => Object.assign(window, { stayed: true }));
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      // the main action stands in the sidebar (HEAD RULE), so the head holds the four views and folds the rest
      await tabs.getByRole("link", { name: /^Warten/ }).waitFor({ state: "visible" });
      const more = tabs.getByRole("button", { name: /Weitere/ });
      expect(await more.textContent()).toContain("+5");
      await more.click();
      const entries = page.getByRole("menuitem");
      await entries.first().waitFor();
      expect(await entries.evaluateAll((items) => items.map((item) => item.getAttribute("href")))).toEqual([
        `${MAIL_V2_PATH}?view=mine`,
        `${MAIL_V2_PATH}?view=unassigned`,
        `${MAIL_V2_PATH}?view=snoozed`,
        `${MAIL_V2_PATH}?savedView=Saved1`,
        `${MAIL_V2_PATH}?savedView=Saved2`,
      ]);
      await entries.first().click();
      await page.waitForURL(/\?view=mine$/);
      await settled(page);
      expect(await tabs.locator('[aria-current="page"]').getAttribute("href")).toBe(`${MAIL_V2_PATH}?view=mine`);
      await page.goBack();
      await page.waitForURL(suite.server.url + MAIL_V2_PATH);
      await settled(page);
      expect(await page.evaluate(() => "stayed" in window)).toBe(true);
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("a saved view chosen by keyboard leaves More and its tab takes only plain clicks", async () => {
    const page = await open(MAIL_V2_PATH, 1920);
    try {
      const tabs = page.locator('[data-k2-workspace] [data-k2-part="Tabs"]');
      const more = tabs.getByRole("button", { name: /Weitere/ });
      const requests: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        // Until the live socket has caught up, a view change loads the full mailbox snapshot.
        if (url.pathname.endsWith("/workspace-list") || url.pathname.endsWith("/workspace-route")) {
          requests.push(url.searchParams.get("href") ?? "");
        }
      });
      await more.press("Enter");
      await page.getByRole("menuitem", { name: "Team", exact: true }).press("Enter");
      await page.waitForURL(/\?savedView=Saved2$/);
      const selected = tabs.getByRole("link", { name: "Team", exact: true });
      await selected.waitFor({ state: "visible" });
      expect(await selected.getAttribute("aria-current")).toBe("page");
      expect(await selected.getAttribute("href")).toBe(`${MAIL_V2_PATH}?savedView=Saved2`);
      await settled(page);
      expect(await more.textContent()).toContain("+4");
      await more.click();
      await page.getByRole("menuitem").first().waitFor();
      expect(await page.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getAttribute("href")))).toEqual([
        `${MAIL_V2_PATH}?view=mine`,
        `${MAIL_V2_PATH}?view=unassigned`,
        `${MAIL_V2_PATH}?view=snoozed`,
        `${MAIL_V2_PATH}?savedView=Saved1`,
      ]);
      await page.keyboard.press("Escape");
      // Capture what Mail left to the browser, then suppress the actual second tab or download in this test.
      const native = await selected.evaluate((link) => {
        if (!(link instanceof HTMLAnchorElement)) return false;
        const click = (element: Element, options: MouseEventInit) => {
          let allowed = false;
          document.addEventListener(
            "click",
            (event) => {
              allowed = !event.defaultPrevented;
              event.preventDefault();
            },
            { once: true },
          );
          element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...options }));
          return allowed;
        };
        const other = document.createElement("a");
        other.href = link.href;
        document.body.append(other);
        const unrelated = click(other, {});
        other.remove();
        const prevented = new MouseEvent("click", { bubbles: true, cancelable: true });
        prevented.preventDefault();
        link.dispatchEvent(prevented);
        return (
          unrelated &&
          [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }].every((keys) => click(link, keys))
        );
      });
      expect(native).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain("savedView=Saved2");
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
    const html = await (await fetch(`${suite.server.url}${MAIL_V2_PATH}?view=kept&conversation=Demo01`)).text();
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
      await settled(page);
      await page.evaluate(() => {
        document.documentElement.dataset.mailTransitions = "0";
        // Switching folders in one mailbox never moves its sticky root. Reading it here forces the new list to lay out.
        const tree = document.querySelector<HTMLElement>('[data-k2-part="Nav.Tree"]')!;
        const box = tree.getBoundingClientRect.bind(tree);
        tree.getBoundingClientRect = () => {
          document.documentElement.dataset.measuredMailbox = "yes";
          return box();
        };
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
      await page.waitForURL(`${suite.server.url}${MAIL_V2_PATH}`, { timeout: 5000 });
      expect(await page.locator("html").getAttribute("data-mail-transitions")).toBe("0");
      expect(await page.locator("html").getAttribute("data-measured-mailbox")).toBeNull();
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
      expect(limited).toHaveLength(3);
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
  const healthNotice = (page: Page, title: string) =>
    page.locator('[data-k2-workspace] [data-k2-part="Notice"]').filter({ has: page.getByText(title, { exact: true }) });
  test("a mail server that does not answer is said over the list, and an administrator reaches the status", async () => {
    const page = await open(MAIL_V2_PATH + "?permission=admin&health=degraded", 1440, 900, async (page) => {
      await page.route("**/Box001/settings-context", (route) => {
        const context = mailboxContext("admin");
        return route.fulfill({ json: { ...context, mailbox: { ...context.mailbox, id: "Box001", name: "Kontakt" } } });
      });
      await page.route("**/Box001/health", (route) => route.fulfill({ json: { ...health, mailboxId: "Box001" } }));
      await page.route("**/Box001/operations?*", (route) => route.fulfill({ json: { ...operations, mailboxId: "Box001" } }));
    });
    try {
      const notice = healthNotice(page, "Mailserver nicht erreichbar");
      await notice.waitFor();
      expect(await notice.textContent()).toContain("Das gespeicherte Konto bleibt verbunden.");
      // the list stays usable below the notice
      expect((await notice.boundingBox())!.y).toBeLessThan((await row(page, "Holzwerk Brandt").boundingBox())!.y);
      expect(await layoutProblems(page)).toEqual([]);
      await notice.getByRole("button", { name: "Status anzeigen", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("tab", { name: "Status", selected: true }).waitFor();
      expect(errorsOf.get(page)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 40_000);
  for (const width of [1440, 390])
    test(`a member without administration reads why mail is missing, with nothing to press, at ${width} px`, async () => {
      const page = await open(MAIL_V2_PATH + "?permission=write&health=auth_required", width);
      try {
        const notice = healthNotice(page, "Erneute Anmeldung erforderlich");
        await notice.waitFor();
        expect(await notice.getByRole("button").count()).toBe(0);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 40_000);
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
      const status = { ...operations, mailboxId: "Box001" };
      await page.route("**/Box001/operations?*", (route) => route.fulfill({ json: status }));
      await page.route("**/Box001/commands", (route) => {
        status.recentCommands = [
          {
            id: "00000000-0000-4000-8000-000000000001",
            kind: "sync_mailbox",
            state: "queued",
            errorCode: null,
            attempt: 1,
            providerEffectStarted: false,
            createdAt: MAIL_V2_NOW,
            updatedAt: MAIL_V2_NOW,
            actions: [],
          },
        ];
        return route.fulfill({ json: {} });
      });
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
      expect(full).toHaveLength(5);
      await page.keyboard.press("Escape");
      await sidebarMenu(page, "Kontakt");
      await page.getByRole("menuitem", { name: "Einstellungen" }).waitFor();
      expect(await actions(page)).toEqual(full);
      await page.getByRole("menuitem", { name: "Einstellungen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("1 aktiver Link").waitFor();
      await dialog.getByRole("button", { name: "Status ansehen" }).click();
      const recent = dialog.getByRole("list", { name: "Letzte Postfachaktivitäten" });
      await recent.getByText("Postfach synchronisiert").waitFor();
      expect(await recent.getAttribute("data-timeline")).toBe("");
      const request = page.waitForRequest("**/Box001/commands");
      const refreshed = page.waitForResponse("**/Box001/health");
      await dialog.getByRole("button", { name: "Jetzt abrufen", exact: true }).click();
      expect((await request).postDataJSON()).toMatchObject({ kind: "sync_mailbox" });
      await refreshed;
      await recent.getByText("Postfachsynchronisierung", { exact: true }).waitFor();
      expect(await visibleCount(recent.getByRole("listitem"))).toBe(1);
      expect(await recent.textContent()).toContain("Eingeplant");
      expect(await recent.locator("time").getAttribute("datetime")).toBe(MAIL_V2_NOW);
      await page.setViewportSize({ width: 390, height: 844 });
      await settled(page);
      expect(await visibleCount(recent.getByRole("listitem"))).toBe(1);
      expect(await recent.evaluate((element) => element.clientWidth > 0 && element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.setViewportSize({ width: 1440, height: 900 });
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
