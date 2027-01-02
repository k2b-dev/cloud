import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { marksOnceOver, missedByFinger, offLook, pageErrors, recordMarks, settled } from "../../../../../../packages/ui/test/browser";
import { mailSharedDraftMessages } from "../lib/draft-document-client";
import { summaryState } from "./_components/mail-summary-fixtures";
import { context as mailboxContext } from "./_components/mailbox-settings.test-fixture";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";
import { answerReplyApi, focusedRow, MAIL_V2_PATH, mailV2Suite, row, rowLink, startReply } from "./mail-v2-suite.test-fixture";

// The suite loads its server after an await, so a test that loads a component of its own waits for the compiler here.
await import("./mail-v2.browser-server");

const suite = mailV2Suite();
const { open, errorsOf } = suite;

describe("Mail on the v2", () => {
  // New message's dialog loads only when the URL asks for it (`?compose`, which /app/mail/compose redirects to), out of
  // the island's first load; Cancel leaves the mailbox as it was, without the dialog's parameters.
  test("`?compose` opens the draft at once over the mailbox, without a dialog, and the URL drops its parameters", async () => {
    // the draft's API answers before the page asks for it
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    const api = await answerReplyApi(page);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${suite.server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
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
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page);
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${suite.server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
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
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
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
    await page.goto(`${suite.server.url}${MAIL_V2_PATH}?compose=choose&calendar`);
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

  test("Send later checks the chosen time again when it is confirmed", async () => {
    const page = await open(`${MAIL_V2_PATH}?compose=choose&calendar`, 1440, 900, async (page) => void (await answerReplyApi(page)));
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
      await window.getByRole("button", { name: "Weitere Sendeoptionen", exact: true }).click();
      await page.getByRole("menuitem", { name: /Zeitpunkt wählen/ }).click();
      const schedule = page.getByRole("button", { name: "Planen", exact: true });
      await schedule.waitFor();
      // the dialog stood open for two days: the time it offered is over
      await page.evaluate(pinPageClock, Date.parse(MAIL_V2_NOW) + 2 * 86_400_000);
      await schedule.click();
      await page.getByRole("alert").filter({ hasText: "mindestens eine Minute" }).waitFor();
      expect(await schedule.isDisabled()).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  test("Bcc of a new message opens its field and puts the caret there", async () => {
    const page = await open(`${MAIL_V2_PATH}?compose=choose&calendar`, 1440, 900, async (page) => void (await answerReplyApi(page)));
    try {
      const window = page.locator('[data-mail-compose-window="DrfNew"]');
      await window.locator('.k2-composer-foot [data-mail-save-status="saved"]').waitFor({ state: "attached" });
      await window.getByRole("button", { name: "Bcc", exact: true }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label")?.includes("Bcc"));
    } finally {
      await page.close();
    }
  }, 60_000);

  // At 390 px the window is a sheet: its head holds the title and Send above the keyboard, the From row offers the
  // sender (also one not chosen yet, "Absender auswählen"), and the bar keeps its tools, the save state and Send later
  // within the screen.
  test("on the phone a draft's sheet keeps Send in its head and the sender in its From row, even with no sender chosen", async () => {
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    errorsOf.set(page, pageErrors(page));
    await answerReplyApi(page, { noSender: true });
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await page.goto(`${suite.server.url}${MAIL_V2_PATH}?compose=choose`);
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

  for (const width of [1440, 1240, 1040]) {
    test(`at ${width} px a long reason in the bar ends in "…" and leaves Send inside the reply`, async () => {
      const page = await open(`${MAIL_V2_PATH}?conversation=Demo01`, width);
      try {
        await answerReplyApi(page);
        await startReply(page);
        await settled(page);
        const bar = await page.locator(".mail-write .mail-post").evaluate((post) => {
          const status = post.querySelector(".mail-reply-box-status")!;
          const height = () => post.parentElement!.getBoundingClientRect().height;
          const quiet = height();
          status.innerHTML = '<i class="ti ti-loader-2 animate-spin"></i><span class="mail-reply-box-status-text"></span>';
          const text = status.querySelector("span")!;
          text.textContent = "Senden wartet, bis dieser gemeinsame Entwurf verbunden, gespeichert und von allen Geräten bestätigt ist.";
          const box = (element: Element) => element.getBoundingClientRect();
          const buttons = Array.from(post.querySelectorAll("button"), box).filter((button) => button.width > 0);
          let column: Element | null = post;
          while (column && getComputedStyle(column).containerName !== "conversation") column = column.parentElement;
          return {
            grew: height() - quiet,
            column: column?.clientWidth ?? 0,
            cut: text.scrollWidth > text.clientWidth,
            shown: text.clientWidth,
            statusEnd: box(status).right,
            first: Math.min(...buttons.map((button) => button.left)),
            last: Math.max(...buttons.map((button) => button.right)),
            narrowest: Math.min(...buttons.map((button) => button.width)),
            toolsEnd: box(post.previousElementSibling!).right,
            statusStart: box(status).left,
            card: box(post.closest(".mail-write")!).right,
          };
        });
        expect(bar.column).toBeGreaterThan(0);
        expect(bar.grew).toBe(0);
        // a column up to 440 px shows the symbol alone; the words stay for a screen reader
        if (bar.column > 440) expect([bar.cut, bar.shown > 40]).toEqual([true, true]);
        else expect(bar.shown).toBe(1);
        expect(bar.statusStart).toBeGreaterThanOrEqual(bar.toolsEnd - 0.5);
        expect(bar.statusEnd).toBeLessThanOrEqual(bar.first + 0.5);
        expect(bar.last).toBeLessThanOrEqual(bar.card + 0.5);
        expect(bar.narrowest).toBeGreaterThanOrEqual(24);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60000);
  }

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
      const lineShown = () =>
        page.waitForFunction((pane) => {
          const root = document.querySelector(pane);
          const line = root?.querySelector(".k2-ohead-line");
          return Boolean(root?.hasAttribute("data-head-rolled") && line && getComputedStyle(line).opacity === "1");
        }, pane);
      await lineShown();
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
      // as above: the fade back can begin while settled() already looks, so the test waits for its end first
      await page.waitForFunction((pane) => {
        const root = document.querySelector(pane);
        const line = root?.querySelector(".k2-ohead-line");
        return Boolean(root && !root.hasAttribute("data-head-rolled") && line && getComputedStyle(line).opacity === "0");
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
      // this scroll rolls the head away again
      await lineShown();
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
      // The highlight ends by itself, so it is recorded from before each jump.
      const highlight = { selector: "article[data-highlight]", name: "data-letter" };
      await page.evaluate(recordMarks, highlight);
      await letters.last().locator(".mail-reference").click();
      expect(await marksOnceOver(page, { lasting: 1_000 })).toEqual(["DemoMsg1"]);
      await page.getByRole("button", { name: "Klassische Ansicht" }).first().click();
      await page.locator(".mail-history summary").click();
      const jumps = page.locator(".mail-history button");
      expect(await jumps.count()).toBe(3);
      await page.evaluate(recordMarks, highlight);
      await jumps.nth(1).click();
      expect(await marksOnceOver(page, { lasting: 1_000 })).toEqual(["DemoMsg2"]);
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
          await large.waitFor();
          if (shots) await page.screenshot({ path: `${shots}/reply-menu-light-${width}.png` });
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

  for (const [view, width] of [
    ["chat", 1440],
    ["chat", 390],
    ["mail", 390],
    ["mail", 320],
  ] as const)
    test(`a finger gets 44 × 44 px on every way to answer in the ${view} view at ${width} px`, async () => {
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height: 844 }, hasTouch: true });
      errorsOf.set(page, pageErrors(page));
      try {
        await answerReplyApi(page);
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        await page.goto(`${suite.server.url}${MAIL_V2_PATH}?conversation=Demo01&newsletter=1`);
        await waitForMailV2(page);
        if (view === "chat") await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
        else await startReply(page);
        const ways = page.locator(view === "chat" ? ".mail-chat-method > button" : ".mail-reply-modes [role=radio]");
        await ways.nth(2).waitFor();
        await settled(page);
        expect(await ways.count()).toBe(3);
        expect(await missedByFinger(ways)).toEqual([]);
        // A text that fades its edge is a layer of its own, for a moment also when the editor arrives (#7382).
        const text = page.locator(".reply .mail-reply-frame-body").first();
        await text.waitFor();
        await settled(page);
        await text.evaluate((element) => element.setAttribute("data-scroll-fade", "both"));
        const missed = await missedByFinger(ways);
        expect(missed).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

  for (const [width, hasTouch] of [
    [390, true],
    [390, false],
    [1440, true],
    [1440, false],
  ] as const)
    test(`the chat view keeps its place in every frame when the reply editor arrives, at ${width} px${hasTouch ? " with a finger" : ""}`, async () => {
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height: 844 }, hasTouch });
      errorsOf.set(page, pageErrors(page));
      const answer = Promise.withResolvers<void>();
      try {
        await answerReplyApi(page);
        await page.route("**/draft-seeds", async (route) => {
          await answer.promise;
          await route.fallback();
        });
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        await page.goto(`${suite.server.url}${MAIL_V2_PATH}?conversation=Demo01&newsletter=1`);
        await waitForMailV2(page);
        await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
        await page.locator('.reply [data-mail-reply-box="pending"]').waitFor();
        await page.locator(".mail-chat-method > button").nth(2).waitFor();
        await settled(page);
        await page.evaluate(() => {
          const places = new Set<string>();
          Object.assign(window, { places });
          const frame = () => {
            const row = document.querySelector(".mail-chat-method")!.getBoundingClientRect();
            const reply = document.querySelector(".reply")!.getBoundingClientRect();
            places.add(`${Math.round(row.top)} ${Math.round(reply.top)} ${Math.round(reply.bottom)}`);
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        await settled(page);
        answer.resolve();
        await page.locator('.reply [data-mail-reply-box="mail"] .cm-content').first().waitFor();
        // fixed wait: a late part of the editor would move the row only now
        await page.waitForTimeout(500);
        const places = await page.evaluate(() => [...(Reflect.get(window, "places") as Set<string>)]);
        expect(places).toEqual(places.slice(0, 1));
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        answer.resolve();
        await page.close();
      }
    }, 60_000);

  for (const [width, hasTouch] of [
    [390, true],
    [1440, false],
  ] as const)
    test(`the ways to answer have the quiet look of a segmented control in both views at ${width} px`, async () => {
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height: 844 }, hasTouch });
      errorsOf.set(page, pageErrors(page));
      try {
        await answerReplyApi(page);
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        for (const view of ["mail", "chat"]) {
          await page.goto(`${suite.server.url}${MAIL_V2_PATH}?conversation=Demo01&newsletter=1`);
          await waitForMailV2(page);
          if (view === "chat") await page.getByRole("button", { name: "Chatansicht", exact: true }).first().click();
          else await startReply(page);
          const ways = page.locator(view === "chat" ? ".mail-chat-method > button" : ".mail-reply-modes [role=radio]");
          await ways.nth(2).waitFor();
          // the first of the chat view's buttons is always the chosen one: it opens the menu of the ways to answer
          if (view === "chat") await ways.first().evaluate((button) => button.setAttribute("data-chosen", ""));
          await page.mouse.move(2, 2);
          await settled(page);
          expect({ view, off: await offLook(ways) }).toEqual({ view, off: [] });
        }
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
      suite.server.arrive();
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
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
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
      await page.goto(`${suite.server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
      const body = (await saved).postDataJSON();
      expect(body).toMatchObject({ idempotencyKey: MAIL_V2_SEED_ID, draft: { subject: "Termin Küche" } });
      // the draft's window over the mailbox, named by its subject, as everywhere in Mail
      await page.waitForURL(/\/app\/mail\/Box001\?draft=DrfNew$/);
      await page.locator(".mail-compose-window").getByText("Termin Küche").first().waitFor();
      expect(api.calls.filter((call) => call === "POST /draft-seeds/materialize")).toHaveLength(1);
      // the browser no longer holds the message: it is a draft now
      expect(await page.evaluate((id) => Object.keys(localStorage).some((key) => key.includes(id)), MAIL_V2_SEED_ID)).toBe(false);
      expect(errors).toEqual([]);

      const gone = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1024, height: 768 } });
      try {
        await gone.goto(`${suite.server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
        await gone
          .locator('[data-k2-part="Empty"]', { hasText: "Diese Nachricht ist nicht mehr verfügbar. Beginne sie noch einmal." })
          .waitFor();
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
    const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 1440, height: 900 } });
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
    await page.goto(`${suite.server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1`);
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
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width: 390, height: 844 } });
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
                own: true,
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
        await page.goto(`${suite.server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&draftPage=sent&refusedCopy=1`);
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
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height } });
      const errors = pageErrors(page);
      try {
        await page.goto(`${suite.server.url}${MAIL_V2_PATH}?folder=Drafts1&draftView=Drf001&reader=1&review=worst`);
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
      const page = await mailV2Page(suite.browser, suite.server, { viewport: { width, height: width < 1024 ? 844 : 900 } });
      const errors = pageErrors(page);
      try {
        await page.addInitScript((entries) => {
          if (window !== window.top || !location.pathname.includes("/compose/local/")) return;
          for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        }, mailV2SeedStorage(MAIL_V2_NOW));
        await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
        await answerReplyApi(page);
        await page.goto(`${suite.server.url}/app/mail/Box001/compose/local/${MAIL_V2_SEED_ID}?window=1&seedPage=1`);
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

  // An invitation whose answer got lost is in the draft or not: after "Cancel" the draft is read again and the box takes
  // no input, so it says so in words, also where it keeps the other states to their symbol.
  // The page of a new message is measured with the real dialog in `MailComposerCalendarDialog.browser.test.ts`.
  for (const [surface, width] of [
    ["reply box", 1440],
    ["reply box", 390],
    ["window", 1440],
    ["window", 390],
  ] as const) {
    test(`at ${width} px the ${surface} says in words that it reads the draft again`, async () => {
      const reply = surface === "reply box";
      const held = Promise.withResolvers<void>();
      let holding = false;
      const page = await open(
        `${MAIL_V2_PATH}?${reply ? "conversation=Demo01" : "compose=choose"}&calendar`,
        width,
        undefined,
        async (page) => {
          await answerReplyApi(page);
          const event = { id: "Item01", spaceId: "Space1", title: "Aufbau", startsAt: MAIL_V2_NOW, endsAt: MAIL_V2_NOW, location: null };
          await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
            const path = new URL(route.request().url()).pathname.replace("/api/mail/mailboxes/Box001", "");
            if (path === "/draft-seeds/materialize") {
              const body = route.request().postDataJSON();
              return route.fallback({
                postData: JSON.stringify({ ...body, draft: { ...body.draft, to: [{ name: null, address: "lea@example.org" }] } }),
              });
            }
            if (path === "/calendar-destinations")
              return route.fulfill({ json: { items: [{ id: "Space1", name: "Werkstatt", color: "#0f766e" }], selectedSpaceId: "Space1" } });
            if (path === "/calendar-events") return route.fulfill({ json: [event] });
            if (path === "/drafts/DrfNew/calendar-invitation") return route.fulfill({ status: 504, json: { code: "upstream_timeout" } });
            if (path === "/drafts/DrfNew" && route.request().method() === "GET" && holding) return held.resolve();
            return route.fallback();
          });
        },
      );
      try {
        const box = page.locator(reply ? ".mail-write" : width < 600 ? '.k2b-floating-window[data-mobile="true"]' : ".mail-compose-window");
        if (reply) {
          await startReply(page);
          const saved = page.waitForResponse((response) => response.url().endsWith("/draft-seeds/materialize"));
          await box.locator("[contenteditable=true]").first().fill("Hallo Herr Brandt");
          await saved;
        }
        // the draft's calendar command, as a link to it asks for it; an action needs the opened draft
        await box.getByRole("button", { name: "Dateien anhängen", disabled: false }).first().waitFor();
        await page.evaluate(() => {
          const detail = {
            target: { command: "mail.draft.calendar", input: { mailboxId: "Box001", draftId: "DrfNew" } },
            handlers: new Array<() => Promise<void>>(),
          };
          window.dispatchEvent(new CustomEvent("cloud.command.handle", { detail }));
          void detail.handlers[0]!();
        });
        const dialog = page.getByRole("dialog", { name: "Termin einladen" });
        await dialog.getByRole("combobox", { name: "Termin", disabled: false }).waitFor();
        await dialog.getByRole("button", { name: "An die Mail hängen" }).click();
        await dialog.getByRole("status").getByText("Es ist nicht sicher, ob die Einladung angehängt wurde.").waitFor();
        holding = true;
        await dialog.getByRole("button", { name: "Abbrechen" }).click();
        await held.promise;
        const words = box.locator(reply ? ".mail-reply-box-status-text" : ".mail-compose-window-status-text");
        await words.getByText("Liest den Entwurf neu …").waitFor();
        await settled(page);
        const size = await words.evaluate((text) => ({ shown: text.clientWidth, needed: text.scrollWidth }));
        expect(size.shown).toBeGreaterThan(100);
        expect(size.needed - size.shown).toBeLessThanOrEqual(0);
        if (process.env.MAIL_V2_SCREENSHOTS)
          await page.screenshot({ path: `${process.env.MAIL_V2_SCREENSHOTS}/reads-draft-${surface.replace(" ", "-")}-${width}.png` });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
