import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// A person loses the agent while they write and speak in one of its chats on the phone. Invented data, a real engine.

type Harness = { requests: string[]; fail: Set<string>; release: () => void; hear: (chat: string) => void };
type Page = { harness: Harness };

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

test("the chat goes from the phone, and what the person has not sent stays until they discard it", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "de-DE" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
    const query = { screen: "chat-x", chat: "pflege", record: "1", hold: "pflege/stream", upload: "wait" };
    await page.goto(`${harness.url}?${new URLSearchParams(query)}`);
    await page.waitForSelector("body[data-ready]", { state: "attached" });
    await page.locator(".assistant-pwa-chat__root").waitFor();
    // The server renders the title and the address of the chat that a person opens directly.
    await page.evaluate(() => {
      document.title = "Pflegehinweise für Samt";
      history.replaceState(null, "", "/pwa/assistant/c/pflege");
    });
    await page.locator("textarea").first().fill("Gilt das auch für Cord?");
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles([{ name: "Stoff.txt", mimeType: "text/plain", buffer: Buffer.from("Cord") }]);
    await page.locator(".k2b-chat-composer__attachment").first().waitFor();
    await page.getByRole("button", { name: "Diktieren" }).click();
    await page.locator(".assistant-pwa-recording .assistant-recording-footer").waitFor();

    // Core answers everything about the chat as for one that does not exist.
    const before = await page.evaluate(() => {
      const { fail, release, requests } = (window as unknown as Page).harness;
      fail.add("/conversations/pflege:404");
      release();
      return requests.length;
    });

    await page.getByRole("alert").filter({ hasText: "Du hast keinen Zugriff mehr auf diesen Chat." }).waitFor();
    expect(await page.locator(".assistant-pwa-chat__root").count()).toBe(0);
    const recording = page.getByText("Deine Aufnahme wurde nicht gesendet. Nur du hast sie.");
    await recording.waitFor();
    const text = page.getByText("Gilt das auch für Cord?");
    await text.waitFor();
    await page.getByText("Angehängt: Stoff.txt").waitFor();
    expect(await page.title()).not.toContain("Pflegehinweise");
    expect(new URL(page.url()).pathname).toBe("/pwa/assistant");
    await settled(page);
    const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: resolve(shots, "phone-chat-lost.png") });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // News about the chat reach a page that no longer asks about it.
    await page.evaluate(() => (window as unknown as Page).harness.hear("pflege"));
    await page.waitForTimeout(2_500); // fixed wait: the field would save itself after 2 s
    const asked = await page.evaluate((from) => (window as unknown as Page).harness.requests.slice(from), before);
    expect(
      asked.filter((request) => /\/dictations|\/draft$/.test(request) && !request.startsWith("GET /api/ai/conversations/pflege/draft")),
    ).toEqual([]);

    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: "Aufnahme speichern" }).click();
    expect((await saved).suggestedFilename()).toBe("recording.wav");
    await page.getByRole("button", { name: "Diktat verwerfen" }).click();
    await recording.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Text und Dateien verwerfen" }).click();
    await text.waitFor({ state: "detached" });
    // Nothing of it stays on the phone.
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain("Cord");
    await page.getByRole("button", { name: "Zurück zu den Chats" }).click();
    await page.getByText("Angebot Polsterei Weber").first().waitFor();
  } finally {
    await context.close();
  }
}, 45_000);
