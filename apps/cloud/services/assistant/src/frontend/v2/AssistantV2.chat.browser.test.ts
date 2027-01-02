import { describe, expect, test } from "bun:test";
import type { AiInvalidation } from "@k2b/cloud/ai/live-events";
import { visibleCount } from "@k2b/ui/v2/testing";
import { hoverInPlace, settled, storedCookie } from "../../../../../../../packages/ui/test/browser";
import { pdfFixture } from "../../../../../../../packages/ui/test/pdf-fixture";
import { checkSmallViewer } from "../../../../../../../scripts/fixtures/small-viewer";
import { FIXTURE_NOW as APPS_NOW } from "../code-overview.fixture";
import {
  contextOf,
  FIXTURE_DRAFT_TEXT,
  FIXTURE_QUEUE,
  FIXTURE_SKILLS,
  layoutProblems,
  narrow,
  ORIGIN,
  open,
  openChatMenu,
  openDetail,
  panelViews,
  phone,
  shoot,
  tab,
  until,
  wide,
} from "./AssistantV2.browser.test-fixture";
import { FIXTURE_MESSAGES, FIXTURE_NOW, FIXTURE_OPEN_ID, fixtureConversations } from "./assistant-v2.fixture";

describe("Assistant on v2", () => {
  for (const view of [wide, narrow, phone])
    for (const state of ["usual", "worst", "empty"] as const)
      test(`${view.name} ${state}: the page keeps the v2 rules and shows no loading on its first picture`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { state });
        try {
          await shoot(page, `${view.name}-${state}`);
          expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
          // At 1024 an open chat's path and the head's actions share the head, and v2's path does not give way
          // before a button yet, so "Neuer Chat" is cut; #4392 lets a bar's start give way. Its own case below.
          if (view !== narrow || state === "empty") expect(await layoutProblems(page)).toEqual([]);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  // Mockup v2-assistant v2: a chat that delivered something holds it beside the timeline, its result and its files.
  for (const view of [wide, phone])
    test(`${view.name}: a chat with a result and files keeps the v2 rules, and its result is named`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { results: true });
      try {
        await shoot(page, `${view.name}-chat-results`);
        expect(await page.locator('[data-k2-part="Loading"]').count()).toBe(0);
        if (view === wide) {
          await page.getByText("Rückfrage an Berger Küchen").first().waitFor();
          // The compact overview is permanent. A second tab replaces the last detail.
          const panel = page.getByRole("complementary", { name: "Seitenpanel" });
          expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          expect(await panel.locator(".gv-feedgrp").allTextContents()).toEqual(["Zuletzt hinzugefügt", "Verwendeter Kontext", "Wecker"]);
          const frame = await panel.evaluate((element) => {
            const place = element.getBoundingClientRect();
            const timeline = element.closest(".assistant-chat-layout")!.querySelector(".assistant-chat-messages")!.getBoundingClientRect();
            return {
              width: place.width,
              height: place.height,
              layout: element.closest(".assistant-chat-layout")!.getBoundingClientRect().height,
              timelineEnd: timeline.right,
              start: place.left,
            };
          });
          expect(frame.width).toBe(288);
          expect(await panel.locator(".k2-tab[data-overflow], .k2-tab[data-k2-more]:not([hidden])").count()).toBe(0);
          expect(frame.height).toBeLessThanOrEqual(frame.layout - 32);
          // The alarm stands once: under "Wecker" in the panel, not again in a row above the field (QA 29).
          await page.locator(".assistant-wakeups").waitFor({ state: "attached" });
          await page.locator(".assistant-wakeups").waitFor({ state: "hidden" });
          expect(frame.timelineEnd).toBeLessThanOrEqual(frame.start);
          // Files shows the chat's files as pages, its way to add more, and Gustav's working files with the room used.
          await panel.getByRole("button", { name: "Alle Dateien anzeigen" }).click();
          await panel.locator('.k2-tab[aria-current="page"]', { hasText: "Dateien" }).waitFor();
          expect(await panel.locator(".gv-tile .gv-nm").allTextContents()).toEqual(["Rechnung-2026-118.pdf", "Angebot-2026-031.pdf"]);
          await panel.getByRole("button", { name: "Dateien zur nächsten Nachricht hinzufügen" }).waitFor({ state: "visible" });
          expect(await panel.locator(".gv-working h3").textContent()).toBe("Arbeitsdateien2");
          await shoot(page, `${view.name}-chat-panel-files`);
          // Alarms and Sources, as in the mockup's "Normal" state.
          await openDetail(panel, "Wecker");
          await settled(page);
          expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual(["Antwort von Berger prüfen"]);
          // The alarm's lone date at the row's end ("Mo., 30.11. 09:00") sets proportional figures: tabular ones give
          // each "1" a full figure's width, which read as "30.1 1.".
          const date = panel.locator(".gv-pbody .gv-r__end").first();
          expect(await date.textContent()).toContain("30.11.");
          expect(await date.evaluate((end) => getComputedStyle(end).fontVariantNumeric)).toBe("normal");
          await shoot(page, `${view.name}-chat-panel-alarms-normal`);
          await openDetail(panel, "Quellen");
          expect(await panel.locator(".gv-feedgrp").allTextContents()).toEqual(["Aus deiner Cloud"]);
          expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual([
            "Angebot 2026-031 · Berger Küchen",
            "Berger Küchen GmbH",
            "Buchhaltung 2026 / Belege November",
          ]);
          await shoot(page, `${view.name}-chat-panel-sources`);
          // A click leaves no focus ring on the tab: v2's ring shows on keyboard focus only.
          await settled(page);
          expect(await tab(panel, "Quellen").evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");
        } else {
          // The chat's way back leads to its Project and stands alone: the chat's own row names the chat, once.
          expect(await page.locator('[data-k2-part="Back"]').textContent()).toContain("Buchhaltung 2026");
          expect(await page.locator(".gv-phead__title").count()).toBe(0);
          // No room beside the chat: its row names it and opens the same tabs as a sheet.
          // On the phone no panel names the alarm, so its row above the field stays.
          await page.locator(".assistant-wakeups").waitFor({ state: "visible" });
          const open = page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" });
          expect(await open.textContent()).not.toMatch(/\d/);
          // One quiet symbol among the row's symbols: no frame of its own.
          expect(await open.getAttribute("data-variant")).toBe("ghost");
          await open.click();
          const sheet = page.locator(".gv-sheet");
          await sheet.locator('.k2-tab[aria-current="page"]', { hasText: "In diesem Chat" }).waitFor();
          expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
          expect(await sheet.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          expect(await sheet.locator(".k2-tab[data-overflow], .k2-tab[data-k2-more]:not([hidden])").count()).toBe(0);
          await openDetail(sheet, "Dateien");
          await sheet.getByRole("button", { name: "Tab schließen" }).click();
          expect(await sheet.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
          await shoot(page, `${view.name}-chat-panel-sheet`);
          // In the sheet a result unfolds as in the column.
          const draft = sheet.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" });
          await draft.click();
          await sheet
            .getByRole("listitem", { name: "Vorschau von Rückfrage an Berger Küchen" })
            .getByText("Abweichung von 123,00 €", { exact: false })
            .waitFor();
          await shoot(page, `${view.name}-chat-panel-sheet-unfold`);
          await draft.click();
          expect(await draft.getAttribute("aria-expanded")).toBe("false");
          await sheet.getByRole("button", { name: "Schließen" }).click();
          await sheet.waitFor({ state: "detached" });
        }
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("a busy chat keeps both blocked actions inside its menu", async () => {
    const { page, context } = await open(wide, "/app/assistant", { busy: true });
    try {
      await openChatMenu(page);
      const menu = page.getByRole("menu").filter({ hasText: "Chatdetails" });
      await menu.waitFor();
      expect(await menu.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      expect(await menu.getByRole("menuitem", { name: /Archivieren/ }).count()).toBe(1);
      for (const name of [/Archivieren/, /Chat als fertig markieren/]) {
        expect(await menu.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
      }
    } finally {
      await context.close();
    }
  }, 60000);
  test("chat details link to the selected chat's files and disambiguate duplicate names", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      await page.route("**/preview", (route) =>
        route.fulfill({
          json: { model: null, files: ["/a/Plan.pdf", "/b/Plan.pdf", "/c/Liste.pdf", "/1", "/2", "/3"].map((path) => ({ path })) },
        }),
      );
      await openChatMenu(page);
      await page.getByRole("menuitem", { name: "Chatdetails" }).click();
      const dialog = page.getByRole("dialog");
      const first = dialog.getByRole("link", { name: "/a/Plan.pdf", exact: true });
      const href = new URL((await first.getAttribute("href"))!, page.url());
      expect(href.searchParams.get("conversation")).toBe(FIXTURE_OPEN_ID);
      expect(href.searchParams.get("artifact")).toBe("/a/Plan.pdf");
      expect(await dialog.getByText("/c/Liste.pdf").count()).toBe(0);
      const all = dialog.getByRole("link", { name: "Alle Dateien" });
      expect(new URL((await all.getAttribute("href"))!, page.url()).searchParams.get("artifact")).toBe("/");
    } finally {
      await context.close();
    }
  }, 60000);
  for (const view of [wide, narrow, phone, { ...phone, width: 320, name: "320" }])
    test(`${view.name}: chat chapter markers stay beside the text and jump back to an earlier turn`, async () => {
      const { page, context, errors } = await open(view, "/app/assistant", { chapters: 8, results: true });
      try {
        const rail = page.getByRole("navigation", { name: "Im Chat springen" });
        await rail.waitFor({ state: "visible" });
        const first = rail.getByRole("button", { name: "Nachricht: Frage 1", exact: true });
        const seen = await rail.evaluate((nav) => {
          const text = document.querySelector(".k2b-chat-timeline__content")!;
          const marks = [...nav.querySelectorAll("button")].map((mark) => mark.getBoundingClientRect());
          return {
            right: Math.max(...marks.map((mark) => mark.right)),
            text: text.getBoundingClientRect().left + parseFloat(getComputedStyle(text).paddingLeft),
            // One continuous surface: a mark starts where the one before ends.
            gaps: marks.slice(1).map((mark, index) => Math.round((mark.top - marks[index]!.bottom) * 10) / 10),
            height: nav.getBoundingClientRect().height,
          };
        });
        expect(seen.right).toBeLessThanOrEqual(seen.text);
        expect(seen.gaps).toEqual(Array.from({ length: 7 }, () => 0));
        expect(seen.height).toBe(80);
        if (view.touch) await first.tap();
        else {
          await first.focus();
          await rail.getByText("Antwort zum Angebot").waitFor();
          await first.press("Escape");
          expect(await rail.getByText("Antwort zum Angebot").count()).toBe(0);
          await first.press("Enter");
        }
        await page.waitForFunction(() => document.querySelector(".k2b-chat-timeline__viewport")!.scrollTop < 40);
        expect(await first.getAttribute("aria-current")).toBe("location");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30000);
  for (const view of [wide, phone])
    test(`${view.name}: 126 chapters take at most half of the chat, in its middle and clear of every other part`, async () => {
      const { page, context, errors } = await open(view, "/app/assistant", { chapters: 126, results: true });
      try {
        const rail = page.getByRole("navigation", { name: "Im Chat springen" });
        await rail.waitFor({ state: "visible" });
        await settled(page);
        const seen = await rail.evaluate((nav) => {
          const box = nav.getBoundingClientRect();
          const area = document.querySelector(".k2b-chat-timeline__viewport")!.getBoundingClientRect();
          // What lies on top at the marks' own places: nothing but the marks.
          const foreign = [0.02, 0.25, 0.5, 0.75, 0.98]
            .map((part) => document.elementFromPoint(box.left + 12, box.top + box.height * part))
            .filter((element) => !nav.contains(element));
          return {
            share: box.height / area.height,
            above: box.top - area.top,
            below: area.bottom - box.bottom,
            foreign: foreign.length,
            field: document.querySelector("textarea")!.getBoundingClientRect().top - box.bottom,
          };
        });
        expect(seen.share).toBeLessThanOrEqual(0.5);
        expect(seen.share).toBeGreaterThan(0.45);
        expect(Math.abs(seen.above - seen.below)).toBeLessThanOrEqual(1);
        expect(seen.foreign).toBe(0);
        expect(seen.field).toBeGreaterThan(0);
        await shoot(page, `${view.name}-chapters-126`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30000);
  test("keyboard focus on chat history remains visible inside the viewport", async () => {
    const { page, context } = await open(wide, "/app/assistant");
    try {
      const history = page.locator(".k2b-chat-timeline__viewport").first();
      const ringOf = () =>
        history.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            style: style.outlineStyle,
            width: parseFloat(style.outlineWidth),
            offset: parseFloat(style.outlineOffset),
            color: style.outlineColor,
            radius: parseFloat(style.borderRadius),
            shadow: style.boxShadow,
          };
        });
      // A click into the history draws no ring: the reading surface gets no box.
      await history.click({ position: { x: 40, y: 40 } });
      await settled(page);
      expect((await ringOf()).style).toBe("none");
      await page.keyboard.press("Tab");
      await history.focus();
      await settled(page);
      // The keyboard's focus: 1 px plum inside, rounded, with a soft ring inside it, never a hard square 2 px box.
      const ring = await ringOf();
      expect(ring.style).toBe("solid");
      expect(ring.width).toBe(1);
      expect(ring.offset).toBe(-1);
      expect(ring.color).toBe("rgb(142, 27, 111)");
      expect(ring.radius).toBeGreaterThan(0);
      expect(ring.shadow).toContain("inset");
    } finally {
      await context.close();
    }
  }, 60000);
  test("1440: the side panel keeps the width the person left it at, folds away and comes back, and remembers both", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", {
      results: true,
      panel: { width: 460, collapsed: false },
    });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      expect(await panel.evaluate((element) => element.getBoundingClientRect().width)).toBe(460);
      // The grip says its width and moves it with the keys; Enter puts it back to 288.
      const grip = panel.getByRole("separator", { name: "Breite des Seitenpanels" });
      await grip.focus();
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(() => document.querySelector(".gv-pnl")?.getBoundingClientRect().width === 468);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => {
        const width = document.querySelector(".gv-pnl")?.getBoundingClientRect().width ?? 0;
        return width === 288 && document.cookie.includes("assistant_chat_panel=288");
      });
      // The grip says the width the panel has, once it measured it again.
      await page.waitForFunction(() => {
        const element = document.querySelector(".gv-pnl");
        return (
          element !== null &&
          element.querySelector('[role="separator"]')?.getAttribute("aria-valuenow") === String(element.getBoundingClientRect().width)
        );
      });
      // Hide folds it into a button at the chat's top end. Ctrl+Alt+B brings it back.
      await panel.getByRole("button", { name: "Seitenpanel ausblenden (Strg+Alt+B)" }).click();
      const show = page.locator(".gv-edgebtn").getByRole("button", { name: "In diesem Chat" });
      expect(await show.textContent()).not.toMatch(/\d/);
      // Folded away, the panel names no alarm: the row above the field says it again.
      await page.locator(".assistant-wakeups").waitFor({ state: "visible" });
      const cookie = async () => (await storedCookie(page, "assistant_chat_panel"))?.value;
      expect(await cookie()).toBe("288.c");
      await page.keyboard.press("Control+Alt+KeyB");
      await panel.waitFor();
      expect(await cookie()).toBe("288");
      // Beside the chat the panel names the alarm under "Wecker": the row above the field gives way (QA 29).
      await page.locator(".assistant-wakeups").waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  test("1440: a missed alarm needs the person under Now and catches up from there; Alarms lists every one", async () => {
    const { context, page, errors, unanswered, posted } = await open(wide, "/app/assistant", { alarms: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
      const needs = panel.getByRole("region", { name: "Braucht dich" });
      expect(await needs.locator(".gv-nm").allTextContents()).toEqual(["Skontofrist Berger nachhaken"]);
      expect(await panel.getByRole("region", { name: "Wecker" }).locator(".gv-nm").allTextContents()).toEqual([
        "Antwort von Berger prüfen",
      ]);
      await shoot(page, "1440-chat-panel-alarms");
      const caughtUp = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/catch-up"));
      await needs.getByRole("button", { name: "Nachholen" }).click();
      await caughtUp;
      expect(posted.filter((entry) => entry.path.endsWith("/catch-up"))).toHaveLength(1);
      await openDetail(panel, "Wecker");
      expect(await panel.locator(".gv-pbody .gv-nm").allTextContents()).toEqual([
        "Antwort von Berger prüfen",
        "Skontofrist Berger nachhaken",
      ]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  test("an open preview survives a context refresh and reads a new delivery of the same file", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", { results: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      const snapshot = contextOf(FIXTURE_OPEN_ID, true);
      let reads = 0;
      let draft = FIXTURE_DRAFT_TEXT;
      await page.route(`${ORIGIN}/api/assistant/workspace/conversations/${FIXTURE_OPEN_ID}/context`, (route) =>
        route.fulfill({ json: snapshot }),
      );
      await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}/files/content**`, (route) => {
        reads++;
        return route.fulfill({ contentType: "text/plain; charset=utf-8", body: draft });
      });
      const refresh = (domain: "conversation-sources" | "conversation-files") =>
        page.evaluate((event) => window.assistantV2Invalidate(event), {
          type: "ai.invalidated",
          changeId: "6aa295df-11bb-4a31-9c89-7676238e2824",
          domains: [domain],
          conversationId: FIXTURE_OPEN_ID,
          projectId: null,
          at: FIXTURE_NOW,
        } satisfies AiInvalidation);

      await panel.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" }).click();
      const body = panel.locator(".gv-mailv__bd");
      const original = await body.elementHandle();
      expect(reads).toBe(1);
      const leavePanel = async () => {
        await page.mouse.move(0, 0);
        await page.locator(".assistant-chat-composer__column textarea").first().focus();
      };
      // Outside the panel, changes apply immediately. The draft moves below the updated PDF.
      await leavePanel();
      snapshot.memories[0]!.content = "Anfahrt getrennt ausweisen";
      snapshot.files[0]!.updatedAt = FIXTURE_NOW;
      await refresh("conversation-sources");
      await panel.getByText("Anfahrt getrennt ausweisen", { exact: true }).waitFor();
      expect(await panel.locator(".gv-r .gv-nm").first().textContent()).toBe("Rechnung-2026-118.pdf");
      expect(await original.evaluate((element) => element.isConnected)).toBe(true);
      expect(reads).toBe(1);

      draft = draft.replace("123,00 €", "456,00 €");
      snapshot.results[0]!.deliveredAt = FIXTURE_NOW;
      await refresh("conversation-files");
      await body.filter({ hasText: "Abweichung von 456,00 €" }).waitFor();
      expect(reads).toBe(2);
      await panel.getByRole("button", { name: "Alle Dateien anzeigen" }).click();
      await leavePanel();
      await refresh("conversation-sources");
      expect(await panel.locator('.k2-tab[aria-current="page"]').textContent()).toBe("Dateien");

      // A different chat has a file at the very same path. It starts with its own closed rows.
      await page.locator('[data-k2-part="Nav"]').getByText("Urlaubsplanung Dezember", { exact: true }).click();
      await page.waitForURL(/conversation=Yes001/);
      await panel.getByText("Rückfrage an Berger Küchen", { exact: true }).waitFor();
      expect(await panel.locator(".k2-tab:not([hidden])").allTextContents()).toEqual(["In diesem Chat"]);
      expect(await panel.locator(".gv-inline").count()).toBe(0);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of [wide, phone])
    for (const theme of ["light", "dark"] as const)
      test(`${view.name} ${theme} small file viewer in an unfolded result and its tab`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", { results: true, theme });
        try {
          await page.route(`${ORIGIN}/api/ai/conversations/${FIXTURE_OPEN_ID}/files/content**`, (route) =>
            route.fulfill({ contentType: "application/pdf", body: Buffer.from(pdfFixture(2)) }),
          );
          if (view.touch) await page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" }).click();
          const panel = view.touch ? page.locator(".gv-sheet") : page.getByRole("complementary", { name: "Seitenpanel" });
          await panel.locator(".gv-r__main", { hasText: "Rechnung-2026-118.pdf" }).click();
          const expand = { name: "Große Vorschau öffnen" };
          await checkSmallViewer(page, panel.locator(".gv-inline__file"), panel.getByRole("button", expand));
          await shoot(page, `result-${theme}-${view.name}`);
          await panel.getByRole("button", { name: "Im Tab öffnen" }).click();
          const workspace = page.locator(".artifact-workspace");
          await checkSmallViewer(page, workspace, workspace.getByRole("button", expand));
          await shoot(page, `tab-${theme}-${view.name}`);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  for (const view of [wide, phone])
    for (const theme of ["light", "dark"] as const)
      test(`${view.name} ${theme} small file viewer in the project dialog`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant?project=Prj03", { open: false, theme });
        try {
          await page.route("**/projects/*/files/fi1", (route) =>
            route.fulfill({
              json: { file: { mediaType: "application/pdf" }, encoding: "base64", content: Buffer.from(pdfFixture(2)).toString("base64") },
            }),
          );
          if (view.touch)
            await page
              .getByRole("button", { name: /^Kontext/ })
              .first()
              .click();
          await page.getByRole("button", { name: "Oktober.pdf" }).first().click();
          const dialog = page.locator(".k2b-content-file-browser");
          await checkSmallViewer(page, dialog, dialog.getByRole("button", { name: /Große Vorschau öffnen|Open large preview/ }));
          await shoot(page, `project-${theme}-${view.name}`);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);
  test("1440: a result under Now unfolds in place with its preview, opens large and downloads from there, and folds again", async () => {
    const { context, page, errors, unanswered } = await open(wide, "/app/assistant", { results: true });
    try {
      const panel = page.getByRole("complementary", { name: "Seitenpanel" });
      const row = panel.locator(".gv-r__main", { hasText: "Rückfrage an Berger Küchen" });
      expect(await row.getAttribute("aria-expanded")).toBe("false");
      await row.click();
      expect(await row.getAttribute("aria-expanded")).toBe("true");
      const unfolded = panel.getByRole("listitem", { name: "Vorschau von Rückfrage an Berger Küchen" });
      expect(await row.getAttribute("aria-controls")).toBe(await unfolded.getAttribute("id"));
      // The preview is the file itself, loaded once the row unfolds: a mail draft reads as a mail.
      await unfolded.getByText("Abweichung von 123,00 €", { exact: false }).waitFor();
      // The whole draft stands there, greeting and closing included: what would go out, without opening it large.
      expect(await unfolded.locator(".gv-mailv__bd").textContent()).toBe(FIXTURE_DRAFT_TEXT.split("\n\n").slice(1).join("\n\n").trim());
      expect(await unfolded.locator(".gv-mailv__f").allTextContents()).toEqual([
        "Aneinkauf@berger-kuechen.example",
        "BetreffRückfrage zu Rechnung 2026-118",
      ]);
      const download = unfolded.getByRole("link", { name: "Herunterladen" });
      expect(await download.getAttribute("download")).toBe("Rueckfrage-Berger-Kuechen.eml");
      expect(await download.getAttribute("href")).toContain("Rueckfrage-Berger-Kuechen.eml");
      await settled(page);
      await shoot(page, "1440-chat-panel-unfold");
      expect(await layoutProblems(page)).toEqual([]);
      // A second click folds it again; unfolded again, "Groß öffnen" is the way a click on the row went before: the file
      // opens as a tab beside the chat.
      await row.click();
      expect(await row.getAttribute("aria-expanded")).toBe("false");
      expect(await unfolded.count()).toBe(0);
      await row.click();
      await unfolded.getByRole("button", { name: "Groß öffnen" }).click();
      await until(() => (new URL(page.url()).searchParams.get("workspace") ?? "").includes("Rueckfrage-Berger-Kuechen.eml"));
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of [wide, phone])
    test(`${view.name}: Gustav's plan and the waiting messages stand above the field`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant", { busy: true });
      try {
        await page.locator(".k2b-chat-task").getByText("Belege zählen", { exact: true }).waitFor();
        const queue = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        await queue.getByText("Und schick mir die Summe je Kostenstelle als Tabelle.").waitFor();
        // As in the mockup: the plan, then the queue, then the field, one under the other in the field's column.
        const tops = await page.evaluate(() =>
          [
            ".k2b-chat-tasks",
            ".gq",
            ".assistant-chat-composer__column [data-k2b-chat-composer], .assistant-chat-composer__column textarea",
          ].map((selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1),
        );
        expect(tops.every((top) => top >= 0)).toBe(true);
        expect(tops[0]! < tops[1]! && tops[1]! < tops[2]!).toBe(true);
        expect(await page.locator(".k2b-chat-tasks__count").textContent()).toBe("2 von 5");
        // While Gustav works the current task turns and stands out, and the bar fills in Gustav's colour (mockup).
        const current = page.locator('.k2b-chat-task[data-status="in_progress"]');
        expect(await current.textContent()).toContain("Belege zählen");
        expect(Number(await current.evaluate((element) => getComputedStyle(element).fontWeight))).toBeGreaterThanOrEqual(500);
        expect(await page.locator(".k2b-chat-tasks").getAttribute("data-paused")).toBeNull();
        await settled(page);
        await shoot(page, `${view.name}-chat-busy`);
        // One grid, one step: the head is a row like the others, as high as the
        // plan's head (34 px, 44 px on the phone), and keeps its height when it opens, so nothing below moves.
        const step = view.width > 480 ? 34 : 44;
        const side = view.width > 480 ? 28 : 44;
        const head = queue.locator(".gq-head");
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await queue.locator(".gq-count").textContent()).toBe("2");
        expect(Math.round((await head.boundingBox())!.height)).toBe(step);
        expect(Math.round((await page.locator(".k2b-chat-tasks__header").boundingBox())!.height)).toBe(step);
        await head.click();
        await settled(page);
        expect(await head.getAttribute("aria-expanded")).toBe("true");
        expect(Math.round((await head.boundingBox())!.height)).toBe(step);
        const list = await queue.locator(".gq-list").boundingBox();
        const box = await queue.boundingBox();
        expect(list!.width).toBeGreaterThan(box!.width * 0.9);
        expect(await queue.locator(".gq-item__text > span").allTextContents()).toEqual([
          "Und schick mir die Summe je Kostenstelle als Tabelle.",
          "Belege der Woche zählen",
        ]);
        // Every entry's deeds are plain symbols named by their deed: a pencil for one's own,
        // an x and an arrow; the head has no deed of its own, and no text button is left.
        expect(await queue.getByRole("button", { name: "Entfernen" }).count()).toBe(2);
        expect(await queue.getByRole("button", { name: "Jetzt senden" }).count()).toBe(2);
        expect(await queue.locator(".gq-head .gq-deed").count()).toBe(0);
        const grid = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>(".gq")!;
          const frame = element.getBoundingClientRect();
          const field = document.querySelector<HTMLElement>(".assistant-chat-composer__column textarea")!;
          const center = (rect: DOMRect) => rect.left + rect.width / 2;
          const items = [...element.querySelectorAll<HTMLElement>(".gq-item")];
          const chevron = element.querySelector(".gq-head > .ti")!.getBoundingClientRect();
          const styles = new Set(
            [...element.querySelectorAll<HTMLElement>(".gq-label, .gq-count, .gq-text, .gq-item__text > span")].map((text) => {
              const style = getComputedStyle(text);
              return `${style.fontSize} ${style.fontWeight}`;
            }),
          );
          return {
            fieldEdge: Math.round(field.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(field).paddingLeft)),
            headEdge: Math.round(element.querySelector(".gq-head__start > .ti")!.getBoundingClientRect().left),
            chevron: Math.round(center(chevron)),
            plan: [
              Math.round(document.querySelector(".k2b-chat-tasks__title")!.getBoundingClientRect().left),
              Math.round(center(document.querySelector(".k2b-chat-tasks__header > .ti")!.getBoundingClientRect())),
            ],
            styles: [...styles],
            lines: [element.querySelector(".gq-list")!, ...items].map((part) => getComputedStyle(part).borderTopWidth),
            rows: items.map((item) => {
              const text = item.querySelector<HTMLElement>(".gq-item__text > span")!;
              const words = text.getBoundingClientRect();
              const start = item.querySelector(".gq-item__text")!.firstElementChild!.getBoundingClientRect();
              return {
                edge: Math.round(start.left),
                height: Math.round(item.getBoundingClientRect().height),
                lines: Math.round(words.height / 18),
                wrap: getComputedStyle(text).whiteSpace,
                title: text.title,
                symbols: [...item.querySelectorAll<HTMLElement>(":scope > .gq-deed")].map((button) => {
                  const rect = button.getBoundingClientRect();
                  return {
                    icon: button.querySelector(".ti")?.className.match(/\bti-([\w-]+)/)?.[1] ?? "",
                    glyph: getComputedStyle(button.querySelector(".ti")!).fontSize,
                    variant: button.getAttribute("data-variant"),
                    words: button.textContent?.trim() ?? "",
                    center: Math.round(center(rect)),
                    // the symbol's middle on the middle of the line of words
                    middle: Math.round(rect.top + rect.height / 2 - (words.top + words.height / 2)),
                    side: [Math.round(rect.width), Math.round(rect.height)],
                    radius: getComputedStyle(button).borderTopRightRadius,
                    end: Math.round(frame.right - 1 - rect.right),
                    bottom: Math.round(frame.bottom - 1 - rect.bottom),
                  };
                }),
              };
            }),
          };
        });
        // every row starts on the field's text edge, under the head's sign (with its words or its origin's sign)
        expect(grid.rows.map((row) => row.edge)).toEqual([grid.fieldEdge, grid.fieldEdge]);
        expect(grid.headEdge).toBe(grid.fieldEdge);
        // every row is exactly one step and one line of words; no line inside the box
        expect(grid.rows.map((row) => [row.height, row.lines, row.wrap])).toEqual(grid.rows.map(() => [step, 1, "nowrap"]));
        expect(grid.lines.every((width) => width === "0px")).toBe(true);
        // the symbols' column is fixed: the arrow stands under the head's chevron, the x above the x, the pencil only
        // in one's own row; each is the same size and centred on its row's first line
        const [own, other] = grid.rows;
        expect(own!.symbols.map((symbol) => symbol.icon)).toEqual(["pencil", "x", "arrow-up"]);
        expect(other!.symbols.map((symbol) => symbol.icon)).toEqual(["x", "arrow-up"]);
        expect(own!.symbols.slice(1).map((symbol) => symbol.center)).toEqual(other!.symbols.map((symbol) => symbol.center));
        expect(Math.abs(own!.symbols[2]!.center - grid.chevron)).toBeLessThanOrEqual(1);
        const symbols = grid.rows.flatMap((row) => row.symbols);
        expect(symbols.every((symbol) => symbol.variant === "ghost" && symbol.words === "")).toBe(true);
        expect(symbols.every((symbol) => symbol.side[0] === side && symbol.side[1] === side && symbol.glyph === "16px")).toBe(true);
        expect(symbols.every((symbol) => Math.abs(symbol.middle) <= 1)).toBe(true);
        // the last symbol keeps 4 px to the box's edges, so its 8 px corner is concentric with the box's 12 px
        const last = other!.symbols.at(-1)!;
        expect([last.end, last.bottom, last.radius]).toEqual([4, 4, "8px"]);
        // the plan above keeps the same grid: its words on the same edge, its chevron over the same column
        expect(grid.plan[0]).toBe(grid.fieldEdge);
        expect(Math.abs(grid.plan[1]! - grid.chevron)).toBeLessThanOrEqual(1);
        // two type styles in the whole queue; every message keeps its words whole in its title
        expect(grid.styles.length).toBeLessThanOrEqual(2);
        expect(grid.rows.map((row) => row.title)).toEqual([
          "Und schick mir die Summe je Kostenstelle als Tabelle.",
          "Belege der Woche zählen",
        ]);
        // an alarm's entry has no second line: a small alarm clock before its words names where it came from
        const sign = queue.locator(".gq-item").nth(1).locator(".gq-sign");
        expect(await sign.getAttribute("class")).toContain("ti-alarm");
        expect(await sign.getAttribute("title")).toBe("Wecker „Belege der Woche zählen“");
        expect(await sign.textContent()).toBe("Wecker „Belege der Woche zählen“");
        expect(await queue.locator(".gq-item").first().locator(".gq-sign").count()).toBe(0);
        expect(await visibleCount(queue.locator(".gq-item small"))).toBe(0);
        expect(await visibleCount(queue.getByRole("button", { name: "Bearbeiten" }))).toBe(1);
        // The order speaks for itself: no closing line under the list.
        expect(await queue.getByText("Der Reihe nach.").count()).toBe(0);
        // A symbol shows its name under the pointer, and the rows' buttons are told apart by their message.
        const send = queue.getByRole("button", { name: "Jetzt senden" }).first();
        expect(await send.getAttribute("aria-label")).toBe("Jetzt senden");
        await hoverInPlace(send);
        await page.locator(":popover-open").filter({ hasText: "Jetzt senden" }).waitFor();
        await page.mouse.move(0, 0);
        expect(
          await send.evaluate((button) =>
            (button.getAttribute("aria-labelledby") ?? "")
              .split(" ")
              .map((id) => document.getElementById(id)?.textContent || document.getElementById(id)?.getAttribute("aria-label"))
              .join(" "),
          ),
        ).toBe("Jetzt senden Und schick mir die Summe je Kostenstelle als Tabelle.");
        await shoot(page, `${view.name}-chat-busy-queue`);
        // A failed message and a long one stay one line too. Closed, the head shows the failure as a
        // red sign before the next message; open, the failed row's retry symbol is red and names the failure, and the
        // long message ends in an ellipsis with its words whole in its title.
        const long =
          "Bitte prüfe danach alle offenen Rechnungen vom November gegen die Angebote und schreib mir zu jeder Abweichung einen kurzen Satz mit dem Betrag.";
        const [mine, alarm] = FIXTURE_QUEUE;
        await page.route("**/queue", (route) =>
          route.fulfill({
            json: [
              { ...mine!, state: "failed", error: "dispatch_failed" },
              { ...mine!, id: "5b0c1c52-4a0f-4f3e-9a51-6f1d2c3b4a11", text: long, content: [{ type: "text", text: long }] },
              alarm!,
            ],
          }),
        );
        await page.reload();
        await queue.locator(".gq-count").getByText("3", { exact: true }).waitFor();
        const reason = "Start fehlgeschlagen. Bitte erneut versuchen oder entfernen.";
        expect(await head.getAttribute("aria-expanded")).toBe("false");
        expect(await head.locator(".gq-sign[data-bad]").getAttribute("title")).toBe(reason);
        expect(Math.round((await queue.boundingBox())!.height)).toBe(step + 2);
        await head.click();
        await settled(page);
        const retry = queue.getByRole("button", { name: `${reason} Erneut senden` });
        expect(await retry.getAttribute("aria-label")).toBe(`${reason} Erneut senden`);
        expect(await retry.locator(".ti").getAttribute("class")).toContain("ti-refresh");
        const hard = await page.evaluate(() => {
          const element = document.querySelector<HTMLElement>(".gq")!;
          const bad = getComputedStyle(element).getPropertyValue("--k2-bad").trim();
          const probe = document.createElement("i");
          probe.style.color = bad;
          element.append(probe);
          const red = getComputedStyle(probe).color;
          probe.remove();
          return {
            heights: [...element.querySelectorAll(".gq-item")].map((item) => Math.round(item.getBoundingClientRect().height)),
            red: [red, getComputedStyle(element.querySelector(".gq-item[data-state=failed] > .gq-deed--send")!).color],
            long: [...element.querySelectorAll<HTMLElement>(".gq-item__text > span")].map((text) => ({
              cut: text.scrollWidth > text.clientWidth,
              title: text.title,
            }))[1],
          };
        });
        expect(hard.heights).toEqual([step, step, step]);
        expect(hard.red[1]).toBe(hard.red[0]);
        expect(hard.long).toEqual({ cut: true, title: long });
        await settled(page);
        await shoot(page, `${view.name}-chat-busy-queue-failed`);
        expect(await layoutProblems(page)).toEqual([]);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("a failed recording upload stays in Gustav's side panel until discarded", async () => {
    const { context, page, errors, unanswered } = await open(panelViews[1]!, "/app/assistant/panel", { recording: true });
    const canLeave = () =>
      page.evaluate(() => {
        const detail = { allowed: true };
        window.dispatchEvent(new CustomEvent("cloud.panel.before-leave", { detail }));
        return detail.allowed;
      });
    const canReload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    let attempts = 0;
    await page.route("**/dictations", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      attempts++;
      return route.fulfill({ status: 503 });
    });
    await page.route("**/dictations/discard", (route) => route.fulfill({ json: { disposition: "discarded" } }));
    try {
      expect(await canLeave()).toBe(true);
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll<HTMLElement>(".assistant-recording-wave [style]")).some(
          (bar) => Number(bar.style.getPropertyValue("--audio-scale")) > 0.12,
        ),
      );
      expect(await canLeave()).toBe(false);
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      const retry = page.locator(".assistant-dictation-error");
      await retry.waitFor();
      expect(attempts).toBe(1);
      const failure = page.getByRole("alert").filter({ hasText: "Upload fehlgeschlagen" });
      await failure.waitFor();
      await retry.click();
      const second = page.waitForResponse((response) => response.url().endsWith("/dictations") && response.request().method() === "POST");
      await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
      expect((await second).status()).toBe(503);
      await failure.waitFor();
      expect(attempts).toBe(2);
      expect(await canReload()).toBe(false);
      expect(await canLeave()).toBe(false);
      await retry.click();
      await page.getByRole("menuitem", { name: "Diktat verwerfen" }).click();
      await retry.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Diktieren" }).waitFor();
      expect(await canLeave()).toBe(true);
      expect(await canReload()).toBe(true);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: Gustav's side panel draws the chat as the phone's page: its row, the sheet, the plan and the queue`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel", { results: true, busy: true });
      try {
        // No sidebar and no shell: the panel is one column beside the app.
        expect(await page.locator('[data-k2-part="Nav"]').count()).toBe(0);
        const queue = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        await queue.waitFor();
        // The chat's own row names it and opens what it holds, once (mockup v2-assistant-panel-tabs, the phone's `.chead`).
        expect(await page.locator(".gv-phead__title").count()).toBe(0);
        expect(await page.locator(".assistant-context-head").count()).toBe(0);
        const tops = await page.evaluate(() =>
          [".k2b-chat-tasks", ".gq", ".assistant-chat-composer__column textarea", ".assistant-panel-row"].map(
            (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1,
          ),
        );
        expect(tops.every((top, index) => top >= 0 && (index === 0 || top > tops[index - 1]!))).toBe(true);
        await settled(page);
        await shoot(page, `${view.name}-chat`);
        expect(await layoutProblems(page)).toEqual([]);
        await page.locator(".gv-phead").getByRole("button", { name: "In diesem Chat" }).click();
        const sheet = page.locator(".gv-sheet");
        await sheet.locator('.k2-tab[aria-current="page"]', { hasText: "In diesem Chat" }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-sheet`);
        await sheet.getByRole("button", { name: "Schließen" }).click();
        await sheet.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  test("panel-390: a new chat in the side panel has no layout problem", async () => {
    const { context, page, errors, unanswered } = await open(panelViews[1]!, "/app/assistant/panel", { open: false });
    try {
      await page.locator(".assistant-panel-row-end").waitFor();
      await settled(page);
      await shoot(page, "panel-390-new");
      expect(await layoutProblems(page)).toEqual([]);
      await page.getByRole("button", { name: "Alle Chats", exact: true }).click();
      const history = page.getByRole("dialog", { name: "Alle Chats" });
      const chat = history.locator("a.gc-r__main").first();
      await chat.waitFor();
      const href = await chat.getAttribute("href");
      expect(href).toContain("/app/assistant/panel?");
      await chat.click();
      await history.waitFor({ state: "detached" });
      await page.waitForURL(new URL(href!, page.url()).href);
      await page.locator(".k2b-chat-composer").waitFor();
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: "Waiting for you" takes the chat's place in the side panel and leads back to a chat`, async () => {
      const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel?approvals=1", { waiting: true });
      try {
        const pane = page.locator('[data-k2-part="Pane"][aria-label="Wartet auf dich"]');
        await pane.getByText("Secrets", { exact: true }).waitFor();
        await settled(page);
        await shoot(page, `${view.name}-waiting`);
        expect(await layoutProblems(page)).toEqual([]);
        // The approval keeps its whole height: nothing after it starts above its end.
        await settled(page);
        const [card, secrets] = await Promise.all([
          pane.locator("article.cloud-approval").first().boundingBox(),
          pane.getByText("Secrets", { exact: true }).boundingBox(),
        ]);
        expect(card).not.toBeNull();
        expect(secrets!.y).toBeGreaterThanOrEqual(card!.y + card!.height);
        // "New chat" and "All chats" end the view, as they stand under the chat.
        await pane.getByRole("link", { name: "In Gustav öffnen" }).scrollIntoViewIfNeeded();
        await settled(page);
        await shoot(page, `${view.name}-waiting-end`);
        expect(await pane.getByRole("link", { name: "In Gustav öffnen" }).getAttribute("href")).toBe("/app/assistant?approvals=1");
        expect(await pane.getByRole("button", { name: "Neuer Chat" }).count()).toBe(1);
        const back = page.locator('[data-k2-part="Back"]');
        await back.waitFor({ state: "visible" });
        await back.getByRole("link").click();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await pane.count()).toBe(0);
        expect(new URL(page.url()).searchParams.has("approvals")).toBe(false);
        expect(errors).toEqual([]);
        expect(unanswered).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The views take the chat's place beside the tabs, and leave the panel's history as the page's: Back and forward and
  // a reload show the same. A file edited in a tab keeps its draft through all of it.
  for (const [view, path] of [...panelViews.map((each) => [each, "/app/assistant/panel"] as const), [wide, "/app/assistant"] as const])
    test(`${view.name}: an edited file keeps its draft while Waiting for you and Code are open, and the way back shows it`, async () => {
      const { context, page, errors } = await open(view, path, { tabs: "file", waiting: true });
      try {
        const tabs = page.locator('[data-k2-part="Pane"][aria-label="Offene Tabs des Chats"]');
        const editor = tabs.locator(".k2b-content-file-view__editor textarea");
        await editor.waitFor({ state: "attached" });
        await editor.evaluate((field: HTMLTextAreaElement) => {
          field.value = "Noch nicht gespeichert";
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const draft = async () => editor.inputValue();
        expect(await draft()).toBe("Noch nicht gespeichert");
        const toView = async (search: string, pane: string) => {
          await page.evaluate((href) => {
            history.pushState(null, "", href);
            dispatchEvent(new PopStateEvent("popstate"));
          }, `${path}${search}`);
          await page.locator(`[data-k2-part="Pane"][aria-label="${pane}"]`).waitFor();
          // The view is in front; the tabs give way. In the panel they stay in the page, where the draft can be read.
          if (path.endsWith("/panel")) expect(await draft()).toBe("Noch nicht gespeichert");
          await tabs.waitFor({ state: path.endsWith("/panel") ? "hidden" : "detached" });
        };
        await toView("?approvals=1", "Wartet auf dich");
        await page.goBack();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await draft()).toBe("Noch nicht gespeichert");
        await toView("?code=1", "Code");
        if (path.endsWith("/panel")) await page.locator('[data-k2-part="Back"]').getByRole("link").click();
        else await page.goBack();
        await page.locator(".k2b-chat-composer").waitFor();
        expect(await draft()).toBe("Noch nicht gespeichert");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  for (const view of panelViews)
    test(`${view.name}: the panel's views stand on a reload, and Back and forward move between them and the chat`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant/panel", { waiting: true });
      try {
        const chat = page.locator(".k2b-chat-composer");
        const pane = (name: string) => page.locator(`[data-k2-part="Pane"][aria-label="${name}"]`);
        await chat.waitFor();
        await page.goto(`${ORIGIN}/app/assistant/panel?code=1`);
        await pane("Code").waitFor();
        await page.goto(`${ORIGIN}/app/assistant/panel?approvals=1`);
        await pane("Wartet auf dich").waitFor();
        await page.reload();
        await pane("Wartet auf dich").waitFor();
        await page.goBack();
        await pane("Code").waitFor();
        await page.reload();
        await pane("Code").waitFor();
        await page.goForward();
        await pane("Wartet auf dich").waitFor();
        await page.goBack();
        await page.goBack();
        await chat.waitFor();
        expect(await pane("Code").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // A Skill's Cloud link opens that Skill's editor in Gustav's settings: on the page as a view of the Skills tab, named
  // in the address; the side panel, which has no settings, opens it on the page.
  for (const [view, path] of [
    [wide, "/app/assistant"],
    [panelViews[1]!, "/app/assistant/panel"],
  ] as const)
    test(`${view.name}: a Skill's link opens that Skill's editor in the settings, named in the address`, async () => {
      const { context, page, errors } = await open(view, `${path}?skill=skill-0`, {});
      try {
        await page.waitForURL(
          (url) =>
            url.pathname === "/app/assistant" && url.searchParams.get("prefs") === "skills" && url.searchParams.get("skill") === "skill-0",
        );
        await page.getByRole("heading", { level: 1, name: "Gustav-Einstellungen" }).waitFor();
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  for (const view of [wide, phone])
    test(`${view.name}: Skill access opens in the editor and shares its save with content`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?prefs=skills", {});
      const skill = ORIGIN + "/api/ai/skills/skill-0";
      const entries = ["Ella Bender", "Jonas Weber"].map((displayName, i) => ({
        id: "00000000-0000-4000-8000-00000000000" + i,
        principal: { type: "user", userId: "10000000-0000-4000-8000-00000000000" + i },
        permission: i ? "read" : "admin",
        displayName,
        createdAt: FIXTURE_NOW,
      }));
      let saves = 0;
      let updates = 0;
      try {
        await page.route(skill + "/access", (route) => route.fulfill({ json: { access: entries } }));
        await page.route(skill + "/access/" + entries[1]!.id, (route) => {
          expect(route.request().method()).toBe("PATCH");
          expect(route.request().postDataJSON()).toEqual({ permission: "write" });
          updates++;
          if (view === wide && updates === 1) return route.fulfill({ status: 503, json: { message: "offline" } });
          entries[1]!.permission = "write";
          return route.fulfill({ json: {} });
        });
        await page.route(skill, (route) => {
          if (route.request().method() !== "PUT") return route.fallback();
          saves++;
          return route.fulfill({
            json: { skill: { ...FIXTURE_SKILLS[0], ...route.request().postDataJSON(), revision: 2, references: [] } },
          });
        });
        await page.getByRole("button", { name: /Aktionen für angebote-pruefen/ }).click();
        await page.getByRole("menuitem", { name: "Zugriff verwalten" }).click();
        const access = page.getByRole("region", { name: "Zugriff verwalten" });
        const person = access.locator('[data-k2-part="Row"]').filter({ hasText: "Jonas Weber" });
        await person.waitFor();
        await settled(page);
        expect(await page.getByRole("dialog").count()).toBe(0);
        expect(await access.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        await shoot(page, `${view.name}-skill-access`);
        await person.getByRole("button", { name: /^Ansehen/ }).click();
        await page.getByRole("menuitemradio", { name: /Bearbeiten/ }).click();
        await page.locator("textarea").first().fill("Angebote sorgfältig lesen.");
        const bar = page.locator('[data-k2-part="UnsavedBar"]');
        await bar.getByRole("button", { name: "Speichern" }).click();
        if (view === wide) {
          const retry = bar.getByRole("button", { name: "Erneut versuchen" });
          await retry.waitFor();
          expect([saves, updates]).toEqual([1, 1]);
          await retry.click();
        }
        await bar.waitFor({ state: "hidden" });
        expect([saves, updates]).toEqual([1, view === wide ? 2 : 1]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  // The editor is a view of the Skills tab: a change counts in the bar, the tab leads back to the list after asking, and
  // Back returns to the editor.
  for (const view of [wide, phone])
    test(`${view.name}: a Skill's editor saves with the bar, and the Skills tab leads back to the list`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant?prefs=skills&skill=skill-0", {});
      try {
        let saves = 0;
        let saved: Record<string, unknown> | undefined;
        await page.route(`${ORIGIN}/api/ai/skills/skill-0`, (route) => {
          if (route.request().method() === "PUT") {
            saves++;
            saved = { ...FIXTURE_SKILLS[0], ...route.request().postDataJSON(), revision: 2, references: [] };
          }
          return saved ? route.fulfill({ json: { skill: saved } }) : route.fallback();
        });
        const description = page.locator("textarea").first();
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        await settled(page);
        // The name and its metadata need at most one line each, even beside Back and the icon picker.
        const header = await page.locator(".gs-skill-line").evaluate((line) => ({
          height: line.getBoundingClientRect().height,
          overflow: line.scrollWidth - line.clientWidth,
        }));
        expect(header.height).toBeLessThanOrEqual(88);
        expect(header.overflow).toBeLessThanOrEqual(1);
        await shoot(page, `${view.name}-skill-editor`);
        const symbol = page.getByRole("button", { name: "Skill-Symbol" });
        await symbol.click();
        await page.getByRole("menuitemradio", { name: "Mail", exact: true }).click();
        await description.fill("Prüft jedes Angebot vor dem Versand.");
        const bar = page.locator('[data-k2-part="UnsavedBar"]');
        await bar.getByRole("button", { name: "Speichern" }).click();
        await page.getByText("Skill gespeichert").first().waitFor();
        expect(saves).toBe(1);
        expect(saved?.extraFrontmatter).toEqual({ "cloud-icon": "mail" });
        await page.getByRole("button", { name: "Zurück zu Skills" }).click();
        await page.waitForURL((url) => url.searchParams.get("prefs") === "skills" && !url.searchParams.has("skill"));
        await page.getByText("rechnung-ablegen").first().waitFor();
        await page.goBack();
        await page.waitForURL((url) => url.searchParams.get("skill") === "skill-0");
        await symbol.click();
        expect(await page.getByRole("menuitemradio", { name: "Mail", exact: true }).getAttribute("aria-checked")).toBe("true");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLInputElement>("input")].some((field) => field.value === "angebote-pruefen"),
        );
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The way back leads to a chat that still loads; the person goes elsewhere before it is there.
  for (const outcome of ["loads", "fails"] as const)
    test(`the panel stays where the person went when the chat behind the way back ${outcome} late`, async () => {
      const { context, page, errors } = await open(panelViews[0]!, "/app/assistant/panel", { waiting: true });
      try {
        await page.locator(".k2b-chat-composer").waitFor();
        const slow = fixtureConversations("usual").find((chat) => chat.id !== FIXTURE_OPEN_ID)!.id;
        let complete!: () => void;
        const gate = new Promise<void>((resolve) => {
          complete = resolve;
        });
        let asked = 0;
        await page.route(`**/api/ai/conversations/${slow}`, async (route) => {
          asked++;
          await gate;
          return outcome === "fails" ? route.fulfill({ status: 500, json: { error: "offline" } }) : route.fallback();
        });
        const go = (search: string) =>
          page.evaluate((href) => {
            history.pushState(null, "", href);
            dispatchEvent(new PopStateEvent("popstate"));
          }, `/app/assistant/panel${search}`);
        const pane = (name: string) => page.locator(`[data-k2-part="Pane"][aria-label="${name}"]`);
        await go(`?conversation=${slow}`);
        await go("?code=1");
        await pane("Code").waitFor();
        await page.locator('[data-k2-part="Back"]').getByRole("link").click();
        await pane("Code").waitFor({ state: "detached" });
        await go("?approvals=1");
        await pane("Wartet auf dich").waitFor();
        await page.evaluate(() => document.body.setAttribute("data-same-page", ""));
        expect(asked).toBe(2);
        const answered = page.waitForResponse((response) => response.url().endsWith(`/api/ai/conversations/${slow}`));
        complete();
        await answered;
        // Long enough for a page load that should not come.
        await page.waitForTimeout(500);
        expect(await page.locator("body[data-same-page]").count()).toBe(1);
        expect(new URL(page.url()).search).toBe("?approvals=1");
        await pane("Wartet auf dich").waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // A link to a Skill that is gone, or that the person may not see: the editor says it could not load, with its retry.
  test("a Skill's link that cannot load says so in the editor's place and offers to read again", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant?skill=gone01", {});
    try {
      await page.getByText("Der Skill konnte nicht geladen werden.").first().waitFor();
      await page.getByRole("button", { name: "Erneut versuchen" }).first().waitFor();
      await page
        .locator(".gp-tabs")
        .getByRole("link", { name: /^Skills/ })
        .click();
      await page.getByText("angebote-pruefen").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  for (const view of panelViews)
    for (const state of ["usual", "empty"] as const)
      test(`${view.name} ${state}: Code takes the chat's place in the side panel and leads back to a chat`, async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant/panel?code=1", { state, now: APPS_NOW });
        try {
          const pane = page.locator('[data-k2-part="Pane"][aria-label="Code"]');
          await pane.getByRole("button", { name: "Anlegen", exact: true }).waitFor();
          await settled(page);
          await shoot(page, `${view.name}-code-${state}`);
          expect(await layoutProblems(page)).toEqual([]);
          const links = pane.getByRole("link", { name: "In Gustav öffnen" });
          await links.scrollIntoViewIfNeeded();
          await settled(page);
          await shoot(page, `${view.name}-code-${state}-end`);
          expect(await links.getAttribute("href")).toBe("/app/assistant?code=1");
          // With an open chat the way back is that chat, without one the panel's start.
          await page.locator('[data-k2-part="Back"]').getByRole("link").click();
          await page.locator(".k2b-chat-composer").waitFor();
          expect(await pane.count()).toBe(0);
          // The address follows the chat: a reload opens it, not Code.
          await page.waitForURL((url) => !url.searchParams.has("code"));
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  // The dialogs of a message's actions are Cloud's v2 dialogs on Gustav's v2 frames; the phone app keeps the v1 ones.
  for (const view of [wide, phone])
    test(`${view.name}: a message's dialogs are v2, keep a failed send open with a way to try again, and give the focus back`, async () => {
      const { context, page, errors } = await open(view, "/app/assistant", {});
      try {
        let feedbackCalls = 0;
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/feedback`, (route) =>
          ++feedbackCalls === 1
            ? route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } })
            : route.fulfill({ json: { feedback: { rating: "down", reasons: ["incomplete"], comment: null, updatedAt: FIXTURE_NOW } } }),
        );
        let forkCalls = 0;
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/fork`, (route) => {
          forkCalls++;
          return route.fulfill({ status: 503, json: { code: "BUSY", message: "busy" } });
        });
        // Sending a message again answers with the new message, which replaces the one that opened the dialog.
        await page.route(`${ORIGIN}/api/ai/conversations/*/messages/*/retry`, (route) =>
          route.fulfill({
            json: {
              turn: { id: "turn-again", status: "running" },
              message: {
                ...FIXTURE_MESSAGES[0]!,
                id: "again1",
                shortId: "again1",
                seq: 1,
                message: { role: "user", content: [{ type: "text", text: "Bitte prüfe die Rechnung 2026-118 noch einmal." }] },
              },
            },
          }),
        );
        // The server's words and codes ("busy", "BUSY") never stand as text; the dialog says the failure once.
        const rawCode = () => page.getByText(/^busy$/i).count();
        const dialog = page.locator('[data-k2-part="Dialog"]');
        const shownAndFocused = async (title: string) => {
          await dialog.getByRole("heading", { name: title }).waitFor();
          expect(await dialog.count()).toBe(1);
          expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
          expect(await page.locator(".k2b-panel-dialog, [data-panel-dialog]").count()).toBe(0);
        };
        const answer = page.locator(".k2b-chat-message").filter({ hasText: "Rechnung und Angebot verglichen" }).first();
        await answer.hover();

        // "Verbesserungswürdig": the send fails first, the dialog stays with the reason and tries again with its primary.
        const improve = answer.getByRole("button", { name: "Verbesserungswürdig", exact: true });
        await improve.focus();
        await page.keyboard.press("Enter");
        await shownAndFocused("Feedback zur Antwort");
        const send = dialog.getByRole("button", { name: "Feedback senden" });
        expect(await send.isDisabled()).toBe(true);
        await dialog.getByText("Unvollständig", { exact: true }).click();
        await send.click();
        await dialog.locator('[data-k2-part="Notice"]').waitFor();
        await settled(page);
        expect(await rawCode()).toBe(0);
        await shoot(page, `${view.name}-message-feedback-failed`);
        await dialog.getByRole("button", { name: "Noch einmal versuchen" }).click();
        await dialog.waitFor({ state: "detached" });
        expect(feedbackCalls).toBe(2);
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.startsWith("Negative Bewertung") ?? false);

        // "Details zur Antwort" from the menu "Mehr": its facts in sections; Escape gives the focus back to the menu.
        const more = answer.getByRole("button", { name: "Mehr", exact: true });
        await more.click();
        await page.getByRole("menuitem", { name: "Details zur Antwort" }).click();
        await shownAndFocused("Details zur Antwort");
        expect(await dialog.locator('[data-k2-part="Facts"]').count()).toBeGreaterThan(1);
        await settled(page);
        await shoot(page, `${view.name}-message-info`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Mehr");

        // "In neuem Chat fortsetzen": a proposed name; a failed start says so at the field and keeps it.
        await more.click();
        await page.getByRole("menuitem", { name: "In neuem Chat fortsetzen" }).click();
        await shownAndFocused("In neuem Chat fortsetzen");
        const name = dialog.getByRole("textbox", { name: "Name des Chats" });
        expect(await name.inputValue()).not.toBe("");
        await dialog.getByRole("button", { name: "Chat erstellen" }).click();
        await dialog.locator('[data-k2-part="Notice"]').getByText("Der neue Chat konnte nicht erstellt werden.").waitFor();
        await settled(page);
        expect(await rawCode()).toBe(0);
        // The server failed, not the name: the field stays as it was.
        expect(await name.getAttribute("aria-invalid")).not.toBe("true");
        await shoot(page, `${view.name}-message-fork-failed`);
        // Enter with an emptied name sends nothing, as the disabled button does.
        const before = forkCalls;
        await name.fill("");
        await name.press("Enter");
        await page.waitForTimeout(200);
        expect(forkCalls).toBe(before);
        expect(
          await dialog
            .getByRole("button", { name: "Noch einmal versuchen" })
            .or(dialog.getByRole("button", { name: "Chat erstellen" }))
            .isDisabled(),
        ).toBe(true);
        await dialog.getByRole("button", { name: "Abbrechen" }).click();
        await dialog.waitFor({ state: "detached" });

        // "Bearbeiten und neu senden" on the person's message: its words to change.
        const own = page.locator(".k2b-chat-message").filter({ hasText: "Bitte prüfe die Rechnung 2026-118" }).first();
        await own.hover();
        await own.getByRole("button", { name: "Bearbeiten und neu senden", exact: true }).click();
        await shownAndFocused("Bearbeiten und neu senden");
        expect(await dialog.getByRole("textbox", { name: "Nachricht" }).inputValue()).toContain("Rechnung 2026-118");
        await settled(page);
        await shoot(page, `${view.name}-message-edit`);
        // Sent again: the old message gives way, and the focus goes to the new message's action, never to the page.
        await dialog.getByRole("textbox", { name: "Nachricht" }).fill("Bitte prüfe die Rechnung 2026-118 noch einmal.");
        await dialog.getByRole("button", { name: "Neu senden" }).click();
        // Two messages follow the answer: the question takes the dialog's place, and agreeing sends the changed words.
        const question = page.getByRole("alertdialog");
        await question.getByText("2 Nachrichten löschen?").waitFor();
        expect(await dialog.count()).toBe(1);
        await question.getByRole("button", { name: "Löschen" }).click();
        await page.locator(".k2b-chat-message").filter({ hasText: "Bitte prüfe die Rechnung 2026-118 noch einmal." }).waitFor();
        await dialog.waitFor({ state: "detached" });
        await page.waitForFunction(() => {
          const now = document.activeElement;
          return (
            now !== document.body &&
            (now?.getAttribute("aria-label") === "Bearbeiten und neu senden" || now?.closest(".k2b-chat-composer") !== null)
          );
        });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  // The file of an import arrives late, as its code does on a slow line. What the person does meanwhile stays.
  for (const view of [wide, phone])
    for (const meanwhile of [
      "waits",
      "writes in another Skill",
      "opens another tab",
      ...(view === wide ? (["goes to a chat"] as const) : []),
    ] as const)
      test(`${view.name}: a slow Skill import while the person ${meanwhile}`, async () => {
        const { context, page, errors } = await open(view, "/app/assistant?prefs=skills", {});
        try {
          await page.evaluate(() => {
            const read = File.prototype.arrayBuffer;
            const gate = new Promise<void>((resolve) => Object.assign(window, { fileArrives: resolve }));
            File.prototype.arrayBuffer = async function () {
              await gate;
              return read.call(this);
            };
          });
          await page.getByRole("button", { name: "Hinzufügen" }).click();
          const chooser = page.waitForEvent("filechooser");
          await page.getByRole("menuitem", { name: "Skill importieren" }).click();
          await (await chooser).setFiles({
            name: "SKILL.md",
            mimeType: "text/markdown",
            buffer: Buffer.from("---\nname: wochenbericht\ndescription: Fasst die Woche zusammen.\n---\n\nNenne Erfolge.\n"),
          });
          const waiting = page.getByRole("button", { name: "Skill importieren" });
          await waiting.waitFor();
          expect(await waiting.getAttribute("aria-busy")).toBe("true");
          await settled(page);
          await shoot(page, `${view.name}-skill-import-waits`);
          const named = (name: string) =>
            page.waitForFunction((value) => [...document.querySelectorAll("input")].some((field) => field.value === value), name);
          const arrive = () => page.evaluate(() => Reflect.get(window, "fileArrives")());
          if (meanwhile === "waits") {
            await arrive();
            await page.waitForURL((url) => url.searchParams.get("skill") === "new");
            await named("wochenbericht");
          } else {
            const notice = page.getByText("Skill nicht importiert, weil du die Liste verlassen hast.");
            if (meanwhile === "opens another tab") {
              await page.getByRole("link", { name: "System-Prompt" }).click();
              await page.waitForURL((url) => url.searchParams.get("prefs") === "system-prompt");
              await arrive();
              await notice.first().waitFor();
              expect(new URL(page.url()).searchParams.get("prefs")).toBe("system-prompt");
            } else if (meanwhile === "goes to a chat") {
              await page.locator('[data-k2-part="Nav"]').getByText("Urlaubsplanung Dezember", { exact: true }).click();
              await page.waitForURL(/conversation=Yes001/);
              await page.locator(".k2b-chat-composer").waitFor();
              await arrive();
              await notice.first().waitFor();
              expect(new URL(page.url()).searchParams.get("conversation")).toBe("Yes001");
              await page.locator(".k2b-chat-composer").waitFor({ state: "visible" });
            } else {
              await page.getByRole("button", { name: "angebote-pruefen", exact: true }).click();
              await named("angebote-pruefen");
              await page.locator("textarea").first().fill("Noch nicht gespeichert.");
              await arrive();
              await notice.first().waitFor();
              expect(new URL(page.url()).searchParams.get("skill")).toBe("skill-0");
              expect(await page.locator("textarea").first().inputValue()).toBe("Noch nicht gespeichert.");
              await settled(page);
              await shoot(page, `${view.name}-skill-import-left`);
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  test("1440: a Skill's download shows in its menu that it waits, and is asked for once", async () => {
    const { context, page, errors } = await open(wide, "/app/assistant?prefs=skills", {});
    try {
      const gate = Promise.withResolvers<void>();
      let reads = 0;
      await page.route(`${ORIGIN}/api/ai/skills/skill-0`, async (route) => {
        reads++;
        await gate.promise;
        return route.fallback();
      });
      await page.getByRole("button", { name: /Aktionen für angebote-pruefen/ }).click();
      const entry = page.getByRole("menuitem", { name: "SKILL.md herunterladen" });
      await entry.click();
      await page.locator(".k2-mi[data-pending]").waitFor();
      await settled(page);
      await shoot(page, "1440-skill-download-waits");
      // The person presses the waiting entry again.
      await entry.click({ force: true });
      const saved = page.waitForEvent("download");
      gate.resolve();
      expect((await saved).suggestedFilename()).toBe("SKILL.md");
      await entry.waitFor({ state: "hidden" });
      expect(reads).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
  test("1440 and 390: a chat with nothing to show has no panel and no row above it", async () => {
    for (const view of [wide, phone]) {
      const { context, page } = await open(view, "/app/assistant", {});
      try {
        expect(await page.locator(".gv-pnl, .gv-edgebtn, .gv-phead").count()).toBe(0);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
  for (const state of ["usual", "worst"] as const)
    test.todo(`1024 ${state}: an open chat's head keeps "Neuer Chat" whole beside its path (#4392)`, async () => {
      const { context, page } = await open(narrow, "/app/assistant", { state });
      try {
        expect(await layoutProblems(page)).toEqual([]);
      } finally {
        await context.close();
      }
    });
});
