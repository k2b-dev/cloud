import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { hoverInPlace, settled } from "../../../../../../../packages/ui/test/browser";
import {
  FIXTURE_QUEUE,
  layoutProblems,
  open,
  panelViews,
  phone,
  type StoredDraft,
  shoot,
  until,
  wide,
} from "./AssistantV2.browser.test-fixture";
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

  /** Holds the request that ends with `suffix` until `go()`, and lets the server take messages out of the draft. */
  const sending = async (page: Page, draft: StoredDraft, suffix: string) => {
    const sent: Array<{ content: unknown[]; queue: boolean }> = [];
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    let asked = false;
    await page.route("**/api/ai/conversations/*/files", async (route) => {
      if (suffix === "/files") {
        asked = true;
        await held;
      }
      await route.fulfill({ json: { file: { path: "/Angebot.txt", mediaType: "text/plain", size: 4, version: 1 } } });
    });
    await page.route("**/api/ai/conversations/*/turns", async (route) => {
      if (suffix === "/turns") {
        asked = true;
        await held;
      }
      const { draftRevision, queue = false } = route.request().postDataJSON();
      if (draftRevision !== draft.revision)
        return route.fulfill({ status: 409, json: { code: "draft_conflict", message: "Der Entwurf wurde geändert." } });
      sent.push({ content: draft.content, queue });
      Object.assign(draft, { content: [], revision: draft.revision + 1 });
      await route.fulfill({ json: { turn: { id: "turn9", status: "queued" }, message: null } });
    });
    return { sent, go: () => go(), asked: () => until(() => asked) };
  };
  const attach = async (page: Page) => {
    await page
      .locator("input[type=file]")
      .last()
      .setInputFiles([{ name: "Angebot.txt", mimeType: "text/plain", buffer: Buffer.from("Text") }]);
    await page.locator(".k2b-chat-composer__attachment").first().waitFor();
  };
  const quote = { type: "quote", messageId: "m2", from: "assistant", text: "Ich habe Rechnung und Angebot verglichen." };
  const quotes = (page: Page) => page.locator(".k2b-chat-composer__quote");

  // While others wait, a message joins the queue behind them.
  for (const queued of [false, true]) {
    const way = queued ? "a message for the queue" : "a message";
    test(`${way} that is refused comes back beside the text of another device, and both are shown`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const { context, page } = await open(wide, CHAT, { draft, queued });
      try {
        if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
        const { sent, go, asked } = await sending(page, draft, "/files");
        await field(page).fill("Bitte prüfe das Angebot.");
        await attach(page);
        await field(page).press("Enter");
        await asked();
        Object.assign(draft, { content: words("Bitte prüfe die Rechnung."), revision: draft.revision + 1 });
        go();
        await conflict(page).waitFor();
        await page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        expect(await field(page).inputValue()).toBe("Bitte prüfe das Angebot.");
        expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(1);
        // Nothing is stored before the person decides.
        await page.waitForTimeout(2_500); // fixed wait: the field would save itself after 2 s
        expect(textOf(draft)).toBe("Bitte prüfe die Rechnung.");
        expect(sent).toEqual([]);
        await page.getByRole("button", { name: "Meinen Text behalten" }).click();
        await until(() => textOf(draft) === "Bitte prüfe das Angebot.");
      } finally {
        await context.close();
      }
    }, 60_000);

    for (const other of [true, false])
      test(`${way} that waits for a save ${other ? "does not go out over a text that another device stored meanwhile" : "goes out once the save is accepted"}`, async () => {
        const draft: StoredDraft = { content: [], revision: 0 };
        const { context, page } = await open(wide, CHAT, { draft, queued });
        try {
          if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
          const { sent } = await sending(page, draft, "");
          let release = () => {};
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          let saving = false;
          await page.route("**/draft", async (route) => {
            if (route.request().method() === "PUT" && !saving) {
              saving = true;
              await held;
            }
            await route.fallback();
          });
          await field(page).fill("Bitte prüfe das Angebot.");
          await until(() => saving);
          if (other) Object.assign(draft, { content: words("Bitte prüfe die Rechnung."), revision: draft.revision + 1 });
          await field(page).press("Enter");
          await waitForField(page, "");
          release();
          await page.waitForTimeout(2_500); // fixed wait: the field would save itself after 2 s
          expect({ stored: textOf(draft), sent, field: await field(page).inputValue(), cards: await conflict(page).count() }).toEqual(
            other
              ? { stored: "Bitte prüfe die Rechnung.", sent: [], field: "Bitte prüfe das Angebot.", cards: 1 }
              : { stored: "", sent: [{ content: words("Bitte prüfe das Angebot."), queue: queued }], field: "", cards: 0 },
          );
          if (other) await page.getByText("Bitte prüfe die Rechnung.", { exact: true }).waitFor();
        } finally {
          await context.close();
        }
      }, 60_000);

    for (const file of [false, true])
      test(`${way}${file ? " with a file" : ""} takes its quotes out of the field, and a new quote stays`, async () => {
        const draft: StoredDraft = { content: [...words("Und die Anfahrt?"), quote], revision: 1 };
        const { context, page } = await open(wide, CHAT, { draft, queued });
        try {
          if (queued) await page.getByText(FIXTURE_QUEUE[0]!.text).first().waitFor();
          const { sent, go, asked } = await sending(page, draft, "/turns");
          await quotes(page).waitFor();
          if (file) await attach(page);
          await field(page).press("Enter");
          await asked();
          const own = page.locator('.k2b-chat-message[data-role="user"]').first();
          await hoverInPlace(own);
          await own.getByRole("button", { name: "Mehr" }).click();
          await page.getByRole("menuitem", { name: "Zitieren" }).click();
          await quotes(page).nth(1).waitFor();
          go();
          await until(() => sent.length === 1);
          expect(sent[0]!.content).toContainEqual(quote);
          expect(sent[0]!.queue).toBe(queued);
          await quotes(page).nth(1).waitFor({ state: "detached" });
          expect(await quotes(page).textContent()).toContain("Bitte prüfe die Rechnung 2026-118");
          await until(() => draft.content.length === 1);
          expect(JSON.stringify(draft.content)).not.toContain(quote.text);
          await page.getByRole("button", { name: "Zitat entfernen" }).click();
          await quotes(page).waitFor({ state: "detached" });
        } finally {
          await context.close();
        }
      }, 60_000);
  }
});
