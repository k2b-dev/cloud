import { describe, expect, test } from "bun:test";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { layoutProblems, open, panelViews, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";

const pages = [
  { view: wide, address: "/app/assistant" },
  { view: phone, address: "/app/assistant" },
  { view: panelViews[0]!, address: "/app/assistant/panel" },
];

describe("a person who loses the agent while the chat is open", () => {
  for (const { view, address } of pages)
    test(`${view.name}: the chat goes, and what they have not sent stays with them`, async () => {
      const { context, page, errors, created } = await open(view, address, { busy: true, results: true, recording: true });
      const lost = Promise.withResolvers<void>();
      let uploads = 0;
      try {
        await page.route("**/stream", async (route) => {
          await lost.promise;
          await route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Conversation not found" } });
        });
        await page.route("**/dictations", (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          uploads++;
          return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Conversation not found" } });
        });
        await page.reload();
        const chat = page.locator(".assistant-chat-shell");
        await chat.waitFor();
        await page.getByRole("region", { name: "Vorgemerkte Nachrichten" }).waitFor();
        await page.locator(".assistant-chat-composer__column textarea").first().fill("Bitte auch die Anfahrt prüfen.");
        await page.getByRole("button", { name: "Diktieren" }).click();
        await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });

        lost.resolve();
        const notice = page.getByRole("alert").filter({ hasText: "Du hast keinen Zugriff mehr auf diesen Chat." });
        await notice.waitFor();
        expect(await chat.count()).toBe(0);
        expect(await page.getByRole("region", { name: "Vorgemerkte Nachrichten" }).count()).toBe(0);
        // The files and the results of the chat stood beside it or in its sheet.
        expect(await page.getByText("In diesem Chat").count()).toBe(0);
        // The sound ends with the access. Core refuses it, and the person still has it.
        const recording = page.getByText("Deine Aufnahme wurde nicht gesendet. Nur du hast sie.");
        await recording.waitFor();
        await until(() => uploads === 1);
        await page.getByText("Bitte auch die Anfahrt prüfen.").waitFor();
        await settled(page);
        await shoot(page, `${view.name}-chat-lost`);
        expect(await layoutProblems(page)).toEqual([]);

        const saved = page.waitForEvent("download");
        await page.getByRole("button", { name: "Aufnahme speichern" }).click();
        expect((await saved).suggestedFilename()).toBe("recording.wav");
        for (const left of [recording, page.getByText("Bitte auch die Anfahrt prüfen.")]) {
          await page.getByRole("button", { name: "Verwerfen" }).first().click();
          await left.waitFor({ state: "detached" });
        }
        await page.getByRole("button", { name: "Meinen Agenten öffnen" }).click();
        await chat.waitFor();
        expect(await notice.count()).toBe(0);
        expect(created()).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        lost.resolve();
        await context.close();
      }
    }, 60_000);
});
