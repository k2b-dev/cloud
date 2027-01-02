import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage, waitInPageAsync } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// Answering again deletes every later message. In the Cloud app each action that does so asks first and names how many.

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const open = async (width: number, extra = "", turns = "1") => {
  const context = await browser.newContext({
    viewport: { width, height: width < 1024 ? 844 : 900 },
    hasTouch: width < 1024,
    isMobile: width < 1024,
    reducedMotion: "reduce",
    locale: "de-DE",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
  await page.goto(`${harness.url}?screen=chat-x&chat=pflege&turns=${turns}${extra}`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  await page.getByText("Und Leinen?").waitFor();
  return { page, errors, close: () => context.close() };
};
/** The retry requests that went out. */
const retries = (page: Page) =>
  page.evaluate(() => (window as unknown as { harness: { requests: string[] } }).harness.requests.filter((key) => key.endsWith("/retry")));
/** The retry requests, once one went out. */
const sent = async (page: Page) => {
  await waitInPage(page, "the retry request", () =>
    (window as unknown as { harness: { requests: string[] } }).harness.requests.some((key) => key.endsWith("/retry")),
  );
  return retries(page);
};
/** Focus arrives a frame after a dialog closed. */
const focused = async (page: Page, control: Locator) => {
  await waitInPageAsync(page, "the focus on the control", (node) => Promise.resolve(Object.is(node, document.activeElement)), {
    arg: await control.elementHandle(),
    timeout: 5_000,
  });
};
const question = (page: Page) => page.getByRole("alertdialog");
/** Every dialog that stands, the question included. */
const dialogs = async (page: Page) => (await page.getByRole("dialog").count()) + (await question(page).count());
const answers = (page: Page) => page.locator(".k2b-chat-message[data-role='assistant']");
const questions = (page: Page) => page.locator(".k2b-chat-message[data-role='user']");

type Action = (page: Page, turn: number) => Promise<void>;
const more = async (page: Page, turn: number, entry: string) => {
  await answers(page).nth(turn).getByRole("button", { name: "Mehr", exact: true }).click();
  await page.getByRole("menuitem", { name: entry }).click();
};
const answerActions: [string, Action][] = [
  ["Neu antworten", (page, turn) => answers(page).nth(turn).locator("[aria-label='Neu antworten']").click()],
  ["Ausführlicher", (page, turn) => more(page, turn, "Ausführlicher")],
  ["Kürzer", (page, turn) => more(page, turn, "Kürzer")],
];
const edit: Action = async (page, turn) => {
  await questions(page).nth(turn).getByRole("button", { name: "Bearbeiten und neu senden" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^(Neu senden|Noch einmal versuchen)$/ })
    .click();
};

describe("Answer again in the Cloud app", () => {
  for (const width of [390, 1440]) {
    for (const [name, press] of answerActions)
      test(`${name} at an older answer asks and names the later messages; cancel changes nothing (${width} px)`, async () => {
        const { page, errors, close } = await open(width);
        try {
          await press(page, 1);
          await question(page).waitFor();
          expect(await question(page).textContent()).toContain("2 Nachrichten löschen?");
          await page.keyboard.press("Escape");
          await question(page).waitFor({ state: "detached" });
          expect(await retries(page)).toEqual([]);
          // Nothing happened, so no button shows that something did.
          expect(await page.locator(".k2b-chat-message__actions i.ti-check").count()).toBe(0);
          await press(page, 1);
          await question(page).getByRole("button", { name: "Löschen" }).click();
          await question(page).waitFor({ state: "detached" });
          expect(await sent(page)).toEqual(["POST /api/ai/conversations/pflege/messages/pflege-m3/retry"]);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      }, 60_000);

    test(`the newest answer is made anew without a question (${width} px)`, async () => {
      const { page, close } = await open(width);
      try {
        await answers(page).nth(2).locator("[aria-label='Neu antworten']").click();
        expect(await sent(page)).toEqual(["POST /api/ai/conversations/pflege/messages/pflege-m5/retry"]);
        expect(await question(page).count()).toBe(0);
      } finally {
        await close();
      }
    }, 60_000);

    test(`Answer again at a stopped answer asks first (${width} px)`, async () => {
      const { page, close } = await open(width);
      try {
        const again = page.locator(".ai-turn__stopped button");
        await again.click();
        await question(page).waitFor();
        expect(await question(page).textContent()).toContain("4 Nachrichten löschen?");
        await question(page).getByRole("button", { name: "Abbrechen" }).click();
        await question(page).waitFor({ state: "detached" });
        expect(await retries(page)).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

    test(`Edit and try again asks in the dialog's place and keeps the changed words (${width} px)`, async () => {
      const { page, errors, close } = await open(width);
      try {
        await questions(page).nth(1).getByRole("button", { name: "Bearbeiten und neu senden" }).click();
        const field = page.getByRole("dialog").locator("textarea");
        await field.fill("Und Wildleder?");
        await page
          .getByRole("dialog")
          .getByRole("button", { name: /^(Neu senden|Noch einmal versuchen)$/ })
          .click();
        await question(page).waitFor();
        expect(await dialogs(page)).toBe(1);
        expect(await question(page).textContent()).toContain("2 Nachrichten löschen?");
        await shot(page, `question-edit-${width}`);
        await page.keyboard.press("Escape");
        await field.waitFor();
        expect(await question(page).count()).toBe(0);
        expect(await field.inputValue()).toBe("Und Wildleder?");
        await focused(page, field);
        expect(await retries(page)).toEqual([]);
        await page
          .getByRole("dialog")
          .getByRole("button", { name: /^(Neu senden|Noch einmal versuchen)$/ })
          .click();
        await question(page).getByRole("button", { name: "Löschen" }).click();
        expect(await sent(page)).toEqual(["POST /api/ai/conversations/pflege/messages/pflege-m3/retry"]);
        await page.getByRole("dialog").waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);
  }

  test("one later message is named in the singular, and a queued message is not counted", async () => {
    const { page, close } = await open(390, "&queued=2", "open");
    try {
      await edit(page, 1);
      await question(page).waitFor();
      expect(await question(page).textContent()).toContain("1 Nachricht löschen?");
    } finally {
      await close();
    }
  }, 60_000);

  test("by keyboard: Enter does not delete, and the focus returns to the button that was pressed", async () => {
    const { page, close } = await open(1440);
    try {
      const button = answers(page).nth(1).locator("[aria-label='Neu antworten']");
      await button.focus();
      await page.keyboard.press("Enter");
      await question(page).waitFor();
      await shot(page, "question-answer-1440");
      await page.keyboard.press("Enter");
      await question(page).waitFor({ state: "detached" });
      expect(await retries(page)).toEqual([]);
      await focused(page, button); // Back on the icon that was pressed.

      const menu = answers(page).nth(1).getByRole("button", { name: "Mehr", exact: true });
      await menu.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Kürzer" }).press("Enter");
      await question(page).waitFor();
      await page.keyboard.press("Escape");
      await question(page).waitFor({ state: "detached" });
      await focused(page, menu);
      expect(await retries(page)).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a quick second press opens one question, and a phone shows it at 390 px", async () => {
    const { page, close } = await open(390);
    try {
      await answers(page)
        .nth(0)
        .locator("[aria-label='Neu antworten']")
        .first()
        .evaluate((node: HTMLElement) => {
          node.click();
          node.click();
        });
      await question(page).waitFor();
      await shot(page, "question-answer-390");
      expect(await dialogs(page)).toBe(1);
      await page.keyboard.press("Escape");
      await question(page).waitFor({ state: "detached" });
      expect(await retries(page)).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
});
