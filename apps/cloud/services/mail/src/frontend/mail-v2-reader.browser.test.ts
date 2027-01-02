import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import type { Browser } from "playwright";
import { hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";
import { openChat } from "./mail-v2-suite.test-fixture";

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

for (const width of [1440, 390]) {
  test(`at ${width}px the sender warning spans the reader from first paint, above the reply and the chat`, async () => {
    const page = await mailV2Page(browser, server, { viewport: { width, height: 900 }, hasTouch: width < 1024 });
    const errors = pageErrors(page);
    try {
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      await page.addInitScript(() => {
        Object.assign(window, {
          mailV2Hydration: new Promise<void>((resolve) => window.addEventListener("hydrate-mail", () => resolve())),
        });
      });
      await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01&sender=none&admin=1&newsletter=1&extraTag=1`);
      const thread = page.locator('[data-port="mail-thread"]');
      const notice = thread.locator('[data-k2-part="Notice"][data-tone="warn"]');
      const edges = () =>
        notice.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const pane = element.closest('[data-k2-part="Pane"]')!;
          const area = pane.getBoundingClientRect();
          // the row below the head, which holds the tags and who has it
          const head = pane.querySelector(".k2-ohead-more")!.getBoundingClientRect();
          return [box.top - head.bottom, box.left - area.left, area.right - box.right];
        });
      await settled(page);
      expect(await edges()).toEqual([0, 0, 0]);
      await page.evaluate(() => window.dispatchEvent(new Event("hydrate-mail")));
      await waitForMailV2(page);
      await settled(page);
      expect(await edges()).toEqual([0, 0, 0]);
      await notice.getByRole("button", { name: "Absender einrichten" }).waitFor({ state: "visible" });
      const summary = thread.locator("details.brief");
      const note = thread.locator(".note[data-mine]").first();
      const background = (el: Element) => getComputedStyle(el).backgroundColor;
      for (const dark of [true, false]) {
        await page.evaluate((dark) => {
          document.documentElement.classList.toggle("dark", dark);
          document.documentElement.classList.toggle("light", !dark);
          document.body.dataset.theme = dark ? "dark" : "light";
        }, dark);
        await settled(page);
        expect(await notice.evaluate(background)).toBe(dark ? "rgb(56, 41, 31)" : "rgb(255, 244, 236)");
        expect(await note.evaluate(background)).toBe(dark ? "rgb(48, 46, 32)" : "rgb(255, 253, 233)");
      }
      const actions = thread.locator(".mail-start");
      const gaps = await thread.evaluate((reader) => {
        const rect = (selector: string) => reader.querySelector(selector)!.getBoundingClientRect();
        const start = rect(".mail-start");
        const summary = rect("details.brief");
        return [
          start.left - reader.getBoundingClientRect().left,
          start.top - rect(".mail-sender-notice").bottom,
          summary.top - start.bottom,
        ];
      });
      // the reply starts on the edge of the head above
      expect(gaps).toEqual([width < 1024 ? 16 : 20, 12, 12]);
      await actions.getByRole("button", { name: "Antworten", exact: true }).press("Enter");
      const dialog = page.getByRole("alertdialog", { name: "Absender fehlt" });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await actions.waitFor({ state: "visible" });
      for (const [memo, title] of [
        [summary, "Zusammenfassung"],
        [note, "Notiz"],
      ] as const) {
        expect(await memo.getByRole("button", { name: `${title} bearbeiten`, exact: true }).count()).toBe(1);
        expect(await memo.getByRole("button", { name: `${title} löschen`, exact: true }).count()).toBe(1);
        const paragraph = memo.locator("p").first();
        const type = await paragraph.evaluate((el) => {
          const style = getComputedStyle(el);
          return { size: style.fontSize, line: Number.parseFloat(style.lineHeight), color: style.color };
        });
        expect(type.size).toBe("14px");
        expect(type.line).toBeCloseTo(21.7, 1);
        expect(type.color).toBe("rgb(43, 47, 54)");
        await memo.locator("summary").press("Enter");
        await paragraph.waitFor({ state: "hidden" });
        await page.keyboard.press("Enter");
        await paragraph.waitFor({ state: "visible" });
      }
      const frame = (id: string) => thread.frameLocator(`[data-letter="${id}"] iframe`).locator("p").first();
      // Only a message without its own typography uses the reader's defaults.
      const colorAndLine = (el: Element) => [getComputedStyle(el).color, Number.parseFloat(getComputedStyle(el).lineHeight)];
      await settled(page);
      expect(await frame("DemoMsg1").evaluate(colorAndLine)).toEqual(["rgb(27, 30, 36)", expect.closeTo(23.1, 1)]);
      expect(await frame("DemoMsg3").evaluate(colorAndLine)).toEqual(["rgb(24, 57, 50)", 21]);
      await actions.getByRole("button", { name: "Interne Notiz" }).press("Enter");
      const field = thread.locator('[data-mail-reply-box="note"] textarea');
      await field.fill("Nur intern");
      await notice.evaluate((element) =>
        element.closest('[data-k2-part="Pane"]')!.querySelector('[data-k2-part="RecordHead"]')!.scrollIntoView({ block: "start" }),
      );
      await settled(page);
      await openChat(page);
      await settled(page);
      expect(await edges()).toEqual([0, 0, 0]);
      const chat = await thread.evaluate((reader) => {
        const entries = reader.querySelector(".mail-entries")!;
        const message = entries.querySelector(".msg:not([data-mine])")!;
        const avatar = message.querySelector(".mh > :first-child")!.getBoundingClientRect();
        return {
          edges: [getComputedStyle(entries).paddingLeft, getComputedStyle(entries).paddingRight],
          avatar: avatar.width
            ? [avatar.left - entries.getBoundingClientRect().left, message.getBoundingClientRect().left - avatar.right]
            : null,
        };
      });
      expect(chat).toEqual({ edges: ["8px", "8px"], avatar: width === 1440 ? [8, 8] : null });
      expect(await field.inputValue()).toBe("Nur intern");
      expect(await thread.locator('[data-mail-reply-box="mail"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
}

for (const width of [1440, 390])
  test(`at ${width}px a text whose files are not there names them, opens none, and says why`, async () => {
    const page = await mailV2Page(browser, server, { viewport: { width, height: 900 }, hasTouch: width < 1024 });
    const errors = pageErrors(page);
    const contentReads: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/attachments/")) contentReads.push(request.url());
    });
    try {
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      const letter = page.locator('[data-letter="DemoMsg3"]');
      for (const [files, text] of [
        ["loading", "Die Anhänge werden noch geladen."],
        ["too_large", "Die Anhänge sind zu groß, um sie in Mail zu laden."],
        ["failed", "Die Anhänge konnten nicht geladen werden."],
      ] as const) {
        await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01&files=${files}`);
        await waitForMailV2(page);
        await letter.frameLocator("iframe").getByText("die 14 Platten können wir").waitFor();
        await letter.locator(`[data-mail-attachments-state="${files}"]`).getByText(text).waitFor();
        expect(await letter.locator(".file").count()).toBeGreaterThan(0);
        expect(await page.locator('a[href*="/attachments/"]').count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      }
      await page.route("**/DemoMsg3/body-request", (route) => route.fulfill({ json: { state: "requested", waitedMs: 0 } }));
      const asked = page.waitForRequest("**/DemoMsg3/body-request");
      await letter.locator('[data-mail-attachments-state="failed"]').getByRole("button", { name: "Erneut versuchen" }).click();
      expect((await asked).postDataJSON()).toEqual({ retry: true });
      expect(contentReads).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 1024])
  test(`at ${width}px the reader keeps its completion action and its neighbours in place on hover and focus`, async () => {
    const page = await mailV2Page(browser, server, { viewport: { width, height: 900 } });
    try {
      await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
      await page.goto(`${server.url}${MAIL_V2_PATH}?conversation=Demo01`);
      await waitForMailV2(page);
      const head = page.locator('[data-k2-part="RecordHead"]');
      const done = head.getByRole("button", { name: "Erledigt", exact: true });
      const actions = () =>
        done.evaluate((button) => {
          const all = [...button.parentElement!.children].filter((part) => part.getClientRects().length > 0);
          const next = all[all.indexOf(button) + 1]!.getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          return { left: next.left, gap: next.left - rect.right, width: rect.width, height: rect.height };
        });
      await done.waitFor();
      await settled(page);
      const idle = await actions();
      const isSecondary = await done.evaluate((button) => {
        const probe = document.createElement("span");
        probe.style.background = "var(--k2-secondary)";
        button.append(probe);
        const same = getComputedStyle(probe).backgroundColor === getComputedStyle(button).backgroundColor;
        probe.remove();
        return same;
      });
      await hoverInPlace(done);
      await settled(page);
      expect(await actions()).toEqual(idle);
      await page.mouse.move(0, 0);
      await page.keyboard.press("Tab");
      await done.focus();
      await settled(page);
      expect(await actions()).toEqual(idle);
      expect(idle.gap).toBe(6);
      // The narrow reader shows only the icon.
      if (width === 1440) expect(isSecondary).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);
