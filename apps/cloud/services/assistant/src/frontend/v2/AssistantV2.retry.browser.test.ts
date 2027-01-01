import { describe, expect, test } from "bun:test";
import type { AiStoredMessage } from "@k2b/cloud/ai";
import type { AiInvalidation } from "@k2b/cloud/ai/live-events";
import type { Page } from "playwright";
import { waitInPageAsync } from "../../../../../../../packages/ui/test/browser";
import { open, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_MESSAGES, FIXTURE_NOW, FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

// Answering again deletes every later message. In the browser each action that does so asks first and names how many.

/** Two questions with their answers; the person stopped the first answer. */
const messages: AiStoredMessage[] = FIXTURE_MESSAGES.map((entry) =>
  entry.seq === 2 ? { ...entry, stopReason: "aborted", loopDoneReason: "aborted" } : entry,
);
const question = (page: Page) => page.getByRole("alertdialog");
const answer = (page: Page, turn: number) => page.locator(".k2b-chat-message[data-role='assistant']").nth(turn);
const own = (page: Page, turn: number) => page.locator(".k2b-chat-message[data-role='user']").nth(turn);
type Posted = { path: string }[];
const retries = (posted: Posted) => posted.filter((entry) => entry.path.endsWith("/retry")).map((entry) => entry.path);
const more = async (page: Page, turn: number, entry: string) => {
  await answer(page, turn).getByRole("button", { name: "Mehr", exact: true }).click();
  await page.getByRole("menuitem", { name: entry }).click();
};
const actions: [string, (page: Page, turn: number) => Promise<void>][] = [
  ["Neu antworten", (page, turn) => answer(page, turn).locator("[aria-label='Neu antworten']").click()],
  ["Ausführlicher", (page, turn) => more(page, turn, "Ausführlicher")],
  ["Kürzer", (page, turn) => more(page, turn, "Kürzer")],
  ["the button of a stopped answer", (page) => page.locator(".ai-turn__stopped button").click()],
];

describe("Answer again in Assistant", () => {
  for (const view of [phone, wide]) {
    for (const [name, press] of actions)
      test(`${view.name}: ${name} at an older answer asks; Cancel changes nothing`, async () => {
        const { context, page, errors, posted } = await open(view, "/app/assistant", { messages });
        try {
          await press(page, 0);
          await question(page).waitFor();
          expect(await question(page).textContent()).toContain("2 Nachrichten löschen?");
          await page.keyboard.press("Escape");
          await question(page).waitFor({ state: "detached" });
          expect(retries(posted)).toEqual([]);
          await press(page, 0);
          await question(page).getByRole("button", { name: "Löschen" }).click();
          await until(() => retries(posted).length > 0);
          expect(retries(posted)).toEqual(["/api/ai/conversations/Tod003/messages/m1/retry"]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

    test(`${view.name}: the newest answer is made anew without a question`, async () => {
      const { context, page, posted } = await open(view, "/app/assistant", { messages });
      try {
        await answer(page, 1).locator("[aria-label='Neu antworten']").click();
        await until(() => retries(posted).length > 0);
        expect(retries(posted)).toEqual(["/api/ai/conversations/Tod003/messages/m3/retry"]);
        expect(await question(page).count()).toBe(0);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: Edit and try again asks in the dialog's place and keeps the changed words`, async () => {
      const { context, page, errors, posted } = await open(view, "/app/assistant", { messages });
      try {
        const pencil = own(page, 0).getByRole("button", { name: "Bearbeiten und neu senden" });
        await pencil.click();
        const dialog = page.getByRole("dialog");
        const field = dialog.locator("textarea");
        await field.fill("Bitte prüfe nur die Montage.");
        await dialog.getByRole("button", { name: "Neu senden" }).click();
        await question(page).waitFor();
        expect(await dialog.count()).toBe(0);
        expect(await question(page).textContent()).toContain("2 Nachrichten löschen?");
        await shoot(page, `question-edit-${view.name}`);
        await page.keyboard.press("Escape");
        await field.waitFor();
        expect(await question(page).count()).toBe(0);
        expect(await field.inputValue()).toBe("Bitte prüfe nur die Montage.");
        await waitInPageAsync(page, "the cursor in the words", () => Promise.resolve(document.activeElement?.tagName === "TEXTAREA"));
        expect(retries(posted)).toEqual([]);
        // Leaving the dialog now hands the focus back to the pencil.
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await waitInPageAsync(page, "the focus on the pencil", (node) => Promise.resolve(Object.is(node, document.activeElement)), {
          arg: await pencil.elementHandle(),
          timeout: 5_000,
        });
        await pencil.click();
        await dialog.getByRole("button", { name: "Neu senden" }).click();
        await question(page).getByRole("button", { name: "Löschen" }).click();
        await until(() => retries(posted).length > 0);
        await dialog.waitFor({ state: "detached" });
        expect(retries(posted)).toEqual(["/api/ai/conversations/Tod003/messages/m1/retry"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("a chat that grew while the question was open asks again with the new number", async () => {
    const grown = [...messages];
    const { context, page, posted } = await open(wide, "/app/assistant", { messages: grown });
    try {
      await answer(page, 0).locator("[aria-label='Neu antworten']").click();
      await question(page).getByText("2 Nachrichten löschen?").waitFor();
      // As if written in a second window: the open chat reads itself again.
      grown.push(
        { ...FIXTURE_MESSAGES[2]!, id: "m5", shortId: "m5", seq: 5 },
        { ...FIXTURE_MESSAGES[3]!, id: "m6", shortId: "m6", seq: 6, loopId: "turn6" },
      );
      await page.evaluate((event) => window.assistantV2Invalidate(event), {
        type: "ai.invalidated",
        changeId: "6aa295df-11bb-4a31-9c89-7676238e2824",
        domains: ["conversation-detail"],
        conversationId: FIXTURE_OPEN_ID,
        projectId: null,
        at: FIXTURE_NOW,
      } satisfies AiInvalidation);
      await page.locator(".k2b-chat-message[data-role='user']").nth(2).waitFor();
      await question(page).getByRole("button", { name: "Löschen" }).click();
      await question(page).getByText("4 Nachrichten löschen?").waitFor();
      expect(retries(posted)).toEqual([]);
      await question(page).getByRole("button", { name: "Löschen" }).click();
      await until(() => retries(posted).length > 0);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the question at an older answer, as a picture", async () => {
    for (const view of [phone, wide]) {
      const { context, page } = await open(view, "/app/assistant");
      try {
        await answer(page, 0).locator("[aria-label='Neu antworten']").click();
        await question(page).waitFor();
        await shoot(page, `question-answer-${view.name}`);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});
