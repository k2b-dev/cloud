import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { layoutProblems, open, panelViews, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID, fixtureConversations } from "./assistant-v2.fixture";

const NOTICE = "Du hast keinen Zugriff mehr auf diesen Chat.";
const TEXT = "Bitte auch die Anfahrt prüfen.";
const pages = [
  { view: wide, address: "/app/assistant" },
  { view: phone, address: "/app/assistant" },
  { view: panelViews[0]!, address: "/app/assistant/panel" },
];

/**
 * From `lose()` on, Core answers everything about the open chat as for a chat that does not exist. Its stream ends only if
 * `stream` is true; otherwise the page learns it from something else. The file that the person attached is under way until
 * then, and Core had taken it a moment before.
 */
const refuseFromNowOn = async (page: Page, options: { stream: boolean }) => {
  const asked: string[] = [];
  const lost = Promise.withResolvers<void>();
  let gone = false;
  let uploading = false;
  await page.route(
    (url) => url.pathname.includes(`/conversations/${FIXTURE_OPEN_ID}`),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const refuse = () => route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Conversation not found" } });
      if (pathname.endsWith("/stream")) {
        if (!options.stream) return;
        await lost.promise;
        return refuse();
      }
      if (/\/draft\/files\/[^/]+$/.test(pathname)) {
        uploading = true;
        await lost.promise;
        const id = pathname.split("/").at(-1);
        return route.fulfill({ json: { file: { id, name: "Anfahrt.txt", mediaType: "text/plain", size: 4 } } });
      }
      if (!gone) return route.fallback();
      asked.push(`${route.request().method()} ${pathname}`);
      return refuse();
    },
  );
  return {
    asked,
    lose: () => {
      gone = true;
      lost.resolve();
    },
    giveBack: () => {
      gone = false;
    },
    uploading: () => until(() => uploading),
  };
};
/** Whether the person may read the chat again, and their own text in it. Nothing else of it is of use. */
const ONCE_MORE = [`GET /api/ai/conversations/${FIXTURE_OPEN_ID}`, `GET /api/ai/conversations/${FIXTURE_OPEN_ID}/draft`];
const attach = (page: Page) =>
  page
    .locator("input[type=file]")
    .last()
    .setInputFiles([{ name: "Anfahrt.txt", mimeType: "text/plain", buffer: Buffer.from("Text") }]);
/** The field for the next message, in a chat as well as on the start of a new one. */
const fieldOf = (page: Page) => page.locator('textarea:not([aria-hidden="true"])').first();
/** What the page around the side panel asks before it closes the panel. */
const mayClose = () => {
  const detail = { allowed: true };
  window.dispatchEvent(new CustomEvent("cloud.panel.before-leave", { detail }));
  return detail.allowed;
};
/** A page that loaded again has lost the mark. */
const mark = (page: Page) => page.evaluate(() => void Object.assign(window, { stillTheSame: true }));
const sameDocument = (page: Page) => page.evaluate(() => "stillTheSame" in window);

describe("a person who loses the agent while the chat is open", () => {
  for (const { view, address } of pages)
    test(`${view.name}: the chat goes, and what they have not sent stays with them`, async () => {
      // No answer runs yet, because the field takes files only then.
      const { context, page, errors, created } = await open(view, address, { queued: true, results: true, recording: true });
      const core = await refuseFromNowOn(page, { stream: true });
      try {
        await page.reload();
        const chat = page.locator(".assistant-chat-shell");
        await chat.waitFor();
        await page.getByRole("region", { name: "Vorgemerkte Nachrichten" }).waitFor();
        await page.locator(".assistant-chat-composer__column textarea").first().fill(TEXT);
        await attach(page);
        await core.uploading();
        await page.getByRole("button", { name: "Diktieren" }).click();
        await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
        await mark(page);
        // The panel opens on the same chat again on the next page.
        const remembered = () =>
          page.evaluate(() =>
            Object.entries(sessionStorage).flatMap(([key, id]) => (key.startsWith("cloud.assistant.panel:") ? [id] : [])),
          );
        expect(await remembered()).toEqual(view === panelViews[0] ? [FIXTURE_OPEN_ID] : []);

        core.lose();
        const notice = page.getByRole("alert").filter({ hasText: NOTICE });
        await notice.waitFor();
        expect(await chat.count()).toBe(0);
        expect(await page.getByRole("region", { name: "Vorgemerkte Nachrichten" }).count()).toBe(0);
        // The files and the results of the chat stood beside it or in its sheet.
        expect(await page.getByText("In diesem Chat").count()).toBe(0);
        // The sound ends with the access. Core would refuse it, and the person still has it.
        const recording = page.getByText("Deine Aufnahme wurde nicht gesendet. Nur du hast sie.");
        await recording.waitFor();
        await page.getByText(TEXT).waitFor();
        const attached = page.getByText("Angehängt: Anfahrt.txt");
        await attached.waitFor();
        await settled(page);
        await shoot(page, `${view.name}-chat-lost`);
        expect(await layoutProblems(page)).toEqual([]);

        // A change of the person's agents makes the page read everything again.
        const before = core.asked.length;
        expect(await page.evaluate(() => window.assistantV2Resync())).toBe(true);
        expect(core.asked.slice(before).sort()).toEqual(ONCE_MORE);
        expect(core.asked.filter((request) => request.includes("/dictations"))).toEqual([]);
        expect(await sameDocument(page)).toBe(true);
        expect(await attached.count()).toBe(1);
        expect(await remembered()).toEqual([]);

        const saved = page.waitForEvent("download");
        await page.getByRole("button", { name: "Aufnahme speichern" }).click();
        expect((await saved).suggestedFilename()).toBe("recording.wav");
        await page.getByRole("button", { name: "Diktat verwerfen" }).click();
        await recording.waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Text und Dateien verwerfen" }).click();
        await attached.waitFor({ state: "detached" });
        expect(await page.getByText(TEXT).count()).toBe(0);
        await page.getByRole("button", { name: "Meinen Agenten öffnen" }).click();
        await chat.waitFor();
        expect(await notice.count()).toBe(0);
        expect(created()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        core.lose();
        await context.close();
      }
    }, 60_000);

  test("the side panel closes again once they went on without what they have not sent", async () => {
    const { context, page, errors, created } = await open(panelViews[0]!, "/app/assistant/panel");
    const core = await refuseFromNowOn(page, { stream: true });
    try {
      await page.reload();
      const field = fieldOf(page);
      await field.fill(TEXT);
      await attach(page);
      await core.uploading();
      core.lose();
      const attached = page.getByText("Angehängt: Anfahrt.txt");
      await attached.waitFor();
      await page.getByText(TEXT).waitFor();
      // It stands here for the last time, so the panel does not go away with it by accident.
      expect(await page.evaluate(mayClose)).toBe(false);

      await page.getByRole("button", { name: "Meinen Agenten öffnen" }).click();
      await field.waitFor();
      expect(created()).toBe(1);
      await page.waitForFunction(mayClose);
      await settled(page);
      expect(await page.getByText("Entwurf noch nicht gespeichert").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      core.lose();
      await context.close();
    }
  }, 60_000);

  test("in the side panel, asking about a message or sending it again leaves out the chat that they lost and left", async () => {
    const { context, page, errors } = await open(panelViews[0]!, "/app/assistant/panel");
    const core = await refuseFromNowOn(page, { stream: true });
    const asked: string[] = [];
    let arrives = false;
    // The connection breaks with every message, and Core does not know it when the page asks.
    await page.route(/\/conversations\/\w+\/(turns|sends\/[\w-]+)$/, (route) => {
      const [chat, kind] = new URL(route.request().url()).pathname.split("/").slice(4);
      asked.push(`${kind} ${chat}`);
      if (kind === "sends") return route.fulfill({ json: { sent: null } });
      return arrives ? route.fallback() : route.abort("failed");
    });
    const [other] = fixtureConversations("usual");
    await page.route("**/api/ai/conversations/New001", (route) =>
      route.fulfill({
        json: {
          conversation: { ...other, id: "New001", shortId: "New001", title: "Neuer Chat", pinnedAt: null },
          messages: [],
          hasMoreMessages: false,
          activeTurn: null,
          timeline: [],
        },
      }),
    );
    try {
      await page.reload();
      const field = fieldOf(page);
      const check = page.getByRole("button", { name: "Sendestatus prüfen", exact: true });
      await field.fill(TEXT);
      await field.press("Enter");
      await check.waitFor();
      expect(asked).toContain(`turns ${FIXTURE_OPEN_ID}`);

      core.lose();
      await page.getByRole("alert").filter({ hasText: NOTICE }).waitFor();
      await page.getByRole("button", { name: "Meinen Agenten öffnen" }).click();
      await field.waitFor();
      await settled(page);
      expect(await check.count()).toBe(0);

      // They get the access back and do not open the chat again.
      core.giveBack();
      const before = asked.length;
      await field.fill("Wann kommt das Holz?");
      await field.press("Enter");
      await check.click();
      await until(() => asked.slice(before).includes("sends New001"));
      arrives = true;
      await page.getByRole("button", { name: "Dieselbe Nachricht erneut versuchen", exact: true }).click();
      await check.waitFor({ state: "detached" });
      expect(asked.slice(before).filter((request) => request.startsWith("turns "))).toEqual(["turns New001", "turns New001"]);
      expect(asked.slice(before).filter((request) => request.endsWith(FIXTURE_OPEN_ID))).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      core.lose();
      await context.close();
    }
  }, 60_000);

  test("the page learns it from a change of their agents before the stream ends, and forgets what was open in the chat", async () => {
    const tab = encodeURIComponent(JSON.stringify(["context", FIXTURE_OPEN_ID, "files"]));
    const address = `/app/assistant?conversation=${FIXTURE_OPEN_ID}&workspace=${tab}`;
    // As from the server: an open chat always comes with the tabs that were saved for it.
    const { context, page, errors } = await open(wide, address, { results: true, tabs: true });
    const core = await refuseFromNowOn(page, { stream: false });
    const besideTheChat = page.locator(".artifact-pane");
    try {
      await attach(page);
      await core.uploading();
      await mark(page);
      await besideTheChat.first().waitFor();
      expect(new URL(page.url()).searchParams.has("workspace")).toBe(true);

      core.lose();
      expect(await page.evaluate(() => window.assistantV2Resync())).toBe(true);
      await page.getByRole("alert").filter({ hasText: NOTICE }).waitFor();
      // A file without any words is named too, although its upload arrived after the chat was lost.
      await page.getByText("Angehängt: Anfahrt.txt").waitFor();
      expect(new URL(page.url()).searchParams.has("workspace")).toBe(false);
      expect(await besideTheChat.count()).toBe(0);
      await settled(page);
      await shoot(page, "1440-chat-lost-file-only");

      const before = core.asked.length;
      expect(await page.evaluate(() => window.assistantV2Resync())).toBe(true);
      expect(core.asked.slice(before).sort()).toEqual(ONCE_MORE);
      expect(await sameDocument(page)).toBe(true);
      await page.getByRole("button", { name: "Verwerfen", exact: true }).click();
      await page.getByText("Angehängt: Anfahrt.txt").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      core.lose();
      await context.close();
    }
  }, 60_000);
});
