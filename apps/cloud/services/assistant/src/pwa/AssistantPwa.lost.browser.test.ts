import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// A person loses the agent while they speak in one of its chats on the phone. Invented data, a real engine.

type Harness = { requests: string[]; fail: Set<string>; release: () => void };
const UPLOAD = "POST /api/ai/conversations/pflege/dictations";

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

test("the chat goes from the phone, and the recording stays with the person until they saved or discarded it", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "de-DE" });
  try {
    const page = await context.newPage();
    await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
    await page.goto(`${harness.url}?${new URLSearchParams({ screen: "chat-x", chat: "pflege", record: "1", hold: "pflege/stream" })}`);
    await page.waitForSelector("body[data-ready]", { state: "attached" });
    await page.locator(".assistant-pwa-chat__root").waitFor();
    await page.getByRole("button", { name: "Diktieren" }).click();
    await page.locator(".assistant-pwa-recording .assistant-recording-footer").waitFor();

    await page.evaluate((upload) => {
      const { fail, release } = (window as unknown as { harness: Harness }).harness;
      for (const refused of ["pflege/stream:404", `${upload}$:404`]) fail.add(refused);
      release();
    }, UPLOAD);

    await page.getByText("Du hast keinen Zugriff mehr auf diesen Chat.").waitFor();
    expect(await page.locator(".assistant-pwa-chat__root").count()).toBe(0);
    const recording = page.locator(".assistant-pwa-recording");
    await recording.getByRole("alert").filter({ hasText: "Upload fehlgeschlagen." }).waitFor();
    expect(await page.evaluate(() => (window as unknown as { harness: Harness }).harness.requests)).toContain(UPLOAD);
    await settled(page);
    const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: resolve(shots, "phone-chat-lost.png") });
    }

    await recording.getByRole("button").first().click();
    expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Erneut versuchen", "Aufnahme speichern", "Diktat verwerfen"]);
    const saved = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Aufnahme speichern" }).click();
    expect((await saved).suggestedFilename()).toBe("recording.wav");
    await recording.getByRole("button").first().click();
    await page.getByRole("menuitem", { name: "Diktat verwerfen" }).click();
    await recording.waitFor({ state: "detached" });
  } finally {
    await context.close();
  }
}, 30_000);
