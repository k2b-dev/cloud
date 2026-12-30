import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { layoutProblems, open, panelViews, phone, type StoredDraft, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

/** One person has the same chat open twice: in two tabs, in two side panels, or on the computer and the phone's browser. */
const CHAT = "/app/assistant";
const PANEL = "/app/assistant/panel";
const pages = [
  { view: wide, address: CHAT },
  { view: phone, address: CHAT },
  { view: panelViews[0]!, address: PANEL },
];

const words = (text: string) => [{ type: "text", text }];
const textOf = (draft: StoredDraft) => draft.content.map((part) => (part as { text?: string }).text ?? "").join("");
const field = (page: Page) => page.locator(".assistant-chat-composer__column textarea").first();
const conflict = (page: Page) => page.getByText("Der gespeicherte Entwurf wurde geändert.");
/** The live message that a save on another device sends to this page. */
const hear = (page: Page, draft: StoredDraft) =>
  page.evaluate((event) => window.assistantV2DraftChanged(event), {
    type: "ai.draft_changed" as const,
    conversationId: FIXTURE_OPEN_ID,
    revision: draft.revision,
  });
const waitForField = (page: Page, text: string) =>
  page.waitForFunction(
    (expected) => document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value === expected,
    text,
  );

/** Two pages of the person; the second one writes while the first one stores another text. */
const twoTexts = async (at: (typeof pages)[number]) => {
  const draft: StoredDraft = { content: words("Bitte prüfe das Angebot."), revision: 4 };
  const first = await open(wide, CHAT, { draft });
  const second = await open(at.view, at.address, { draft });
  // The second page does not reach the server, so its text is not stored yet.
  await second.context.setOffline(true);
  await second.page.route("**/draft", (route) => route.abort());
  await field(second.page).fill("Bitte prüfe das Angebot bis Freitag.");
  await field(first.page).fill("Bitte prüfe die Rechnung.");
  await until(() => draft.revision === 5);
  await second.page.unroute("**/draft");
  await second.context.setOffline(false);
  await hear(second.page, draft);
  await conflict(second.page).waitFor();
  return { draft, first, second, close: () => Promise.all([first.context.close(), second.context.close()]) };
};

describe("The person's text in a chat on two pages", () => {
  test("a text saved on one page appears on the other without a reload", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const first = await open(wide, CHAT, { draft });
    const second = await open(panelViews[0]!, PANEL, { draft });
    try {
      await field(first.page).fill("Wann kommt die Lieferung?");
      await until(() => draft.revision === 1);
      await hear(second.page, draft);
      await waitForField(second.page, "Wann kommt die Lieferung?");
      expect(await conflict(second.page).count()).toBe(0);
      // Its own message changes nothing on the page that wrote the text.
      await hear(first.page, draft);
      expect(await field(first.page).inputValue()).toBe("Wann kommt die Lieferung?");
      expect([...first.errors, ...second.errors]).toEqual([]);
    } finally {
      await Promise.all([first.context.close(), second.context.close()]);
    }
  }, 60_000);

  for (const at of pages) {
    test(`${at.view.name}: a field in which somebody writes keeps its text, and both texts are shown`, async () => {
      const { draft, second, close } = await twoTexts(at);
      try {
        expect(await field(second.page).inputValue()).toBe("Bitte prüfe das Angebot bis Freitag.");
        await second.page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        await settled(second.page);
        // The card says it all: the failed save from before is no news any more.
        expect(await second.page.getByText("Der Entwurf konnte nicht gespeichert werden", { exact: false }).count()).toBe(0);
        await shoot(second.page, `${at.view.name}-two-texts`);
        expect(await layoutProblems(second.page)).toEqual([]);
        // Writing goes on, and nothing is stored before the person decides.
        await field(second.page).fill("Bitte prüfe das Angebot bis Montag.");
        expect(textOf(draft)).toBe("Bitte prüfe die Rechnung.");
        await second.page.getByRole("button", { name: "Meinen Text behalten" }).click();
        await until(() => textOf(draft) === "Bitte prüfe das Angebot bis Montag.");
        await conflict(second.page).waitFor({ state: "detached" });
        expect(await field(second.page).inputValue()).toBe("Bitte prüfe das Angebot bis Montag.");
      } finally {
        await close();
      }
    }, 60_000);

    test(`${at.view.name}: the person takes the stored text instead`, async () => {
      const { draft, second, close } = await twoTexts(at);
      try {
        await second.page.getByRole("button", { name: "Gespeicherten Entwurf übernehmen" }).click();
        await waitForField(second.page, "Bitte prüfe die Rechnung.");
        await conflict(second.page).waitFor({ state: "detached" });
        expect(draft).toMatchObject({ content: words("Bitte prüfe die Rechnung."), revision: 5 });
      } finally {
        await close();
      }
    }, 60_000);
  }

  test("the same text on both pages is no conflict", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const first = await open(wide, CHAT, { draft });
    const second = await open(wide, CHAT, { draft });
    try {
      await field(first.page).fill("Danke!");
      await until(() => draft.revision === 1);
      await field(second.page).fill("Danke!");
      await hear(second.page, draft);
      // The next text starts from the stored version.
      await field(second.page).fill("Danke! Bis morgen.");
      await until(() => textOf(draft) === "Danke! Bis morgen.");
      expect(draft.revision).toBe(2);
      expect(await conflict(second.page).count()).toBe(0);
    } finally {
      await Promise.all([first.context.close(), second.context.close()]);
    }
  }, 60_000);

  test("the page says that the person may no longer write, and the text stays in the field", async () => {
    const draft: StoredDraft = { content: words("Der Anfang"), revision: 2 };
    const { context, page } = await open(wide, CHAT, { draft });
    try {
      expect(await field(page).inputValue()).toBe("Der Anfang");
      draft.refused = "Du kannst diesen Chat lesen, aber nicht mehr darin schreiben.";
      await field(page).fill("Der Anfang und noch mehr");
      await page.getByText(draft.refused).first().waitFor();
      expect(await field(page).inputValue()).toBe("Der Anfang und noch mehr");
      expect(draft).toMatchObject({ content: words("Der Anfang"), revision: 2 });
    } finally {
      await context.close();
    }
  }, 60_000);
});
