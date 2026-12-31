import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// Which columns stand side by side, where the field sits, and whether the tab bar steps aside are layout results of the
// shipped cascade, which happy-dom does not model. A real engine lays out the part in the Cloud app's frame with
// invented data and a replaced network.

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

const PHONE = { width: 390, height: 844 };
const PORTRAIT = { width: 834, height: 1194 };
const LANDSCAPE = { width: 1194, height: 834 };

const open = async (query: string, size = PHONE): Promise<Page> => {
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: size.width < 1024,
    locale: "de-DE",
  });
  const page = await context.newPage();
  await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
  await page.goto(`${harness.url}?${query}`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  return page;
};
/** Screenshots only when asked for. */
const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const field = (page: Page) => page.locator("textarea[aria-label]:visible");
const box = async (page: Page, selector: string) => {
  await settled(page);
  return (await page.locator(selector).first().boundingBox())!;
};
const tabBarShown = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => getComputedStyle(document.querySelector(".k2b-tab-bar")!).display !== "none");
};

describe("The Assistant part on a phone", () => {
  test("the start lists recent chats above the field; a chat opens as a screen of its own and Back returns", async () => {
    const page = await open("screen=start");
    try {
      expect(await page.locator(".assistant-pwa-row").count()).toBe(6);
      expect(await field(page).count()).toBe(1);
      expect(await tabBarShown(page)).toBe(true);
      // The field sits right above the tab bar, with the field's own bottom padding between them.
      const tabs = await box(page, ".k2b-tab-bar");
      const composer = await box(page, ".assistant-pwa-start__composer");
      expect(tabs.y - (composer.y + composer.height)).toBeGreaterThanOrEqual(0);
      expect(tabs.y - (composer.y + composer.height)).toBeLessThanOrEqual(24);

      await page.click("a[href='/pwa/assistant/c/retro']");
      await page.waitForURL(/\/pwa\/assistant\/c\/retro$/);
      await page.locator(".cloud-approval-frame").waitFor();
      expect(await tabBarShown(page)).toBe(false);
      const chatComposer = await box(page, ".assistant-pwa-chat__composer");
      // Without the tab bar the field reaches down to the level's bottom padding.
      expect(chatComposer.y + chatComposer.height).toBeGreaterThan(PHONE.height - 24);

      await page.goBack();
      await page.waitForURL(/\/pwa\/assistant(\?|$)/);
      await page.locator(".assistant-pwa-row").first().waitFor();
      expect(await tabBarShown(page)).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a chat with a map opens at its end through Back and Forward, and the map opens large", async () => {
    const page = await open("screen=start&map=1");
    try {
      const errors = pageErrors(page);
      // The map fades in, and the tile changes its colour under the pointer that opened the chat: neither may start while the page settles.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const tile = page.locator(".ai-map .k2b-map-tile__open:enabled");
      // Where the chat stands, not what it believes: at its first message the button to the latest one is missing too.
      const standsAtItsEnd = () =>
        waitInPage(page, "the chat is longer than two screens and stands at its end", () => {
          const view = document.querySelector(".k2b-chat-timeline__viewport")!;
          const hidden = view.scrollHeight - view.clientHeight;
          return hidden >= view.clientHeight && Math.abs(hidden - view.scrollTop) <= 1;
        });
      const chatAtItsEnd = async () => {
        await page.getByText("Drei Museen liegen nah beieinander.").waitFor();
        await standsAtItsEnd();
        await tile.waitFor();
        await page.locator('.ai-map .k2b-map-view[data-state="ready"]').waitFor();
        expect(await page.locator(".ai-map").innerText()).toContain("3 Orte");
        await settled(page);
        await standsAtItsEnd();
        expect(await page.locator(".k2b-chat-timeline__latest").count()).toBe(0);
        expect(await page.locator(".ai-map").evaluate((map) => map.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      };
      await page.click("a[href='/pwa/assistant/c/messe']");
      await chatAtItsEnd();
      for (let turn = 0; turn < 2; turn++) {
        await page.goBack();
        await page.locator(".assistant-pwa-row").first().waitFor();
        expect(await page.locator(".ai-map").count()).toBe(0);
        await page.goForward();
        await chatAtItsEnd();
      }
      await shot(page, "390-phone-map");
      const small = await box(page, ".ai-map .k2b-map-view");
      await tile.click();
      const dialog = page.locator("dialog[open]");
      await dialog.getByRole("option", { name: /Kunsthalle am Münster/ }).waitFor();
      await dialog.locator('.k2b-map-view[data-state="ready"]').waitFor();
      const large = await box(page, "dialog[open] .k2b-map-view");
      expect(large.width * large.height).toBeGreaterThan(small.width * small.height);
      await shot(page, "390-phone-map-open");
      expect(errors).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("loading, a failed list and no chats keep the field where it is", async () => {
    const places: number[] = [];
    for (const query of ["screen=start", "screen=start-error", "screen=start-empty"]) {
      const page = await open(query);
      try {
        places.push((await box(page, ".assistant-pwa-start__composer textarea[aria-label]")).y);
        if (query === "screen=start-error") {
          expect(await page.getByText("Die Chats konnten nicht geladen werden. Neu fragen kannst du trotzdem.").count()).toBe(1);
          expect(await page.locator(".k2b-placeholder[data-state='error'] svg.k2-ill").count()).toBe(1);
          await page.evaluate(() => (window as unknown as { harness: { hold: Set<string> } }).harness.hold.add("workspace/sidebar"));
          await page.click(".k2b-placeholder button");
          await page.locator("[aria-label='Chats werden geladen']").waitFor();
          places.push((await box(page, ".assistant-pwa-start__composer textarea[aria-label]")).y);
          await page.evaluate(() => (window as unknown as { harness: { release: () => void } }).harness.release());
          await page.locator(".assistant-pwa-row").first().waitFor();
          places.push((await box(page, ".assistant-pwa-start__composer textarea[aria-label]")).y);
        }
      } finally {
        await page.context().close();
      }
    }
    expect(new Set(places.map(Math.round)).size).toBe(1);
  }, 30_000);

  test("offline the field keeps its text and says why it cannot send; both decisions wait while the proposal stays available", async () => {
    const page = await open("screen=chat-approval-offline&chat=retro");
    try {
      await field(page).fill("Mach daraus die Karte für A6.");
      expect(await page.getByText("Offline. Senden geht wieder mit Netz.").count()).toBe(1);
      expect(await page.locator("button.k2b-chat-composer__send:visible").isDisabled()).toBe(true);
      expect(await field(page).inputValue()).toBe("Mach daraus die Karte für A6.");
      expect(
        await page
          .locator("[data-chat-approval] [data-chat-answers] button")
          .evaluateAll((buttons) => buttons.map((button) => (button as HTMLButtonElement).disabled)),
      ).toEqual([true, true]);
      await page.getByRole("button", { name: "Alles ansehen", exact: true }).click();
      expect(await page.getByRole("dialog").getByRole("button", { name: "Behalten", exact: true }).isDisabled()).toBe(true);
      expect(await page.locator("[data-chat-approval]").textContent()).toContain("Offline. Antworten geht wieder mit Netz.");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a message the server refuses stays in the chat with Send again, and the field is free", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
    try {
      await field(page).fill("Mach daraus bitte die Karte für A6.");
      await page.click("button.k2b-chat-composer__send:visible");
      const failed = page.locator(".k2b-chat-message[data-status='error']");
      await failed.waitFor();
      expect(await failed.textContent()).toContain("Mach daraus bitte die Karte für A6.");
      expect(await field(page).inputValue()).toBe("");
      // Sending again goes through once the server takes it.
      await page.evaluate(() => (window as unknown as { harness: { fail: Set<string> } }).harness.fail.clear());
      await failed.getByRole("button", { name: "Erneut senden" }).click();
      await failed.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("while a message is not confirmed, the next one keeps its text and the hint offers to try again", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns");
    try {
      await field(page).fill("Erste Nachricht");
      await page.click("button.k2b-chat-composer__send:visible");
      await page.getByText("Deine Nachricht ist nicht bestätigt.").waitFor();
      await field(page).fill("Zweite Nachricht");
      await page.click("button.k2b-chat-composer__send:visible");
      await page.waitForTimeout(300);
      expect(await field(page).inputValue()).toBe("Zweite Nachricht");
      const turns = await page.evaluate(
        () =>
          (window as unknown as { harness: { requests: string[] } }).harness.requests.filter((request) => request.endsWith("/turns"))
            .length,
      );
      expect(turns).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("each refused message keeps its own Send again, also after another one went through", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
    try {
      for (const text of ["Erste Nachricht", "Zweite Nachricht"]) {
        await field(page).fill(text);
        await page.click("button.k2b-chat-composer__send:visible");
        await page.locator(".k2b-chat-message[data-status='error']", { hasText: text }).waitFor();
      }
      await page.evaluate(() => (window as unknown as { harness: { fail: Set<string>; hold: Set<string> } }).harness.fail.clear());
      await page.evaluate(() => (window as unknown as { harness: { hold: Set<string> } }).harness.hold.add("/turns"));
      await field(page).fill("Dritte Nachricht");
      await page.click("button.k2b-chat-composer__send:visible");
      await page.locator(".k2b-chat-message[data-status='pending']", { hasText: "Dritte Nachricht" }).waitFor();
      expect(await page.locator(".k2b-chat-message[data-status='error']").count()).toBe(2);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("Send again on a refused message keeps what the field holds now", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422&hold=/viewed");
    try {
      await field(page).fill("Erste Nachricht");
      await page.click("button.k2b-chat-composer__send:visible");
      const failed = page.locator(".k2b-chat-message[data-status='error']", { hasText: "Erste Nachricht" });
      await failed.waitFor();
      await field(page).fill("Neuer Text");
      await page.evaluate(() => (window as unknown as { harness: { fail: Set<string> } }).harness.fail.clear());
      await failed.getByRole("button", { name: "Erneut senden" }).click();
      await failed.waitFor({ state: "detached" });
      expect(await field(page).inputValue()).toBe("Neuer Text");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a chat opened from the list fills the field with its saved draft once it has loaded", async () => {
    const page = await open("screen=start&serverDraft=1");
    try {
      await page.click("a[href='/pwa/assistant/c/messe']");
      await page.waitForFunction(
        () => document.querySelector<HTMLTextAreaElement>(".assistant-pwa-chat textarea[aria-label]")?.value === "Vom Web",
      );
    } finally {
      await page.context().close();
    }
  }, 30_000);

  /** A phone that already keeps `text` for the chat "pflege", written after the stored version `base`. */
  const openWithKept = async (text: string, base: number | null, size = PHONE) => {
    const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: size.width < 1024, locale: "de-DE" });
    await context.addInitScript(
      ([id, value]) => localStorage.getItem("kept-once") ?? (localStorage.setItem(id!, value!), localStorage.setItem("kept-once", "1")),
      base === null
        ? ["cloud.pwa.draft:robin:assistant.composer%3Apflege", text]
        : ["cloud.pwa.draft:robin:assistant.draft%3Apflege", JSON.stringify({ text, base })],
    );
    const page = await context.newPage();
    await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
    await page.goto(`${harness.url}?screen=chat-x&chat=pflege&serverDraft=1`);
    await page.waitForSelector("body[data-ready]", { state: "attached" });
    return page;
  };
  const storedText = (page: Page) =>
    page.evaluate(() => (window as unknown as { harness: { stored: (chat: string) => string } }).harness.stored("pflege"));
  const waitForStored = (page: Page, text: string) =>
    page.waitForFunction(
      (expected) => (window as unknown as { harness: { stored: (chat: string) => string } }).harness.stored("pflege") === expected,
      text,
    );

  test("a text that this device could not store yet goes on after a reload and is stored", async () => {
    const page = await openWithKept("Vom Web und weiter vom Gerät", 2);
    try {
      await waitInPage(
        page,
        "the field shows the kept text",
        () => document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value === "Vom Web und weiter vom Gerät",
      );
      expect(await page.getByText("Der gespeicherte Entwurf wurde geändert.").count()).toBe(0);
      await waitForStored(page, "Vom Web und weiter vom Gerät");
      // What the server has is not kept on the device any more.
      expect(await page.evaluate(() => localStorage.getItem("cloud.pwa.draft:robin:assistant.draft%3Apflege"))).toBeNull();
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the same text on the device and on the server is no conflict", async () => {
    const page = await openWithKept("Vom Web", 1);
    try {
      await waitInPage(
        page,
        "the device keeps nothing any more",
        () => localStorage.getItem("cloud.pwa.draft:robin:assistant.draft%3Apflege") === null,
      );
      expect(await field(page).inputValue()).toBe("Vom Web");
      expect(await page.getByRole("button", { name: "Gespeicherten Entwurf übernehmen" }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // The former app kept only the text, and that text silently won over a newer one from the computer.
  for (const [name, base] of [
    ["written while another device stored a newer one", 1],
    ["kept by the app before its update", null],
  ] as const)
    test(`a text ${name} never replaces it: the person sees both and decides`, async () => {
      for (const [choice, result] of [
        ["Gespeicherten Entwurf übernehmen", "Vom Web"],
        ["Meinen Text behalten", "Vom Gerät"],
      ] as const) {
        const page = await openWithKept("Vom Gerät", base);
        try {
          const decide = page.getByRole("button", { name: choice });
          await decide.waitFor();
          expect(await field(page).inputValue()).toBe("Vom Gerät");
          expect(await page.locator("main, body").first().innerText()).toContain("Vom Web");
          expect(await storedText(page)).toBe("Vom Web");
          // Sending waits for the decision too.
          await page.click("button.k2b-chat-composer__send:visible");
          expect(await field(page).inputValue()).toBe("Vom Gerät");
          expect(await page.locator(".k2b-chat-message", { hasText: "Vom Gerät" }).count()).toBe(0);
          await settled(page);
          if (choice === "Meinen Text behalten") await shot(page, `390-phone-two-texts-${base === null ? "former" : "offline"}`);
          await decide.click();
          await decide.waitFor({ state: "detached" });
          await waitForStored(page, result);
          expect(await field(page).inputValue()).toBe(result);
        } finally {
          await page.context().close();
        }
      }
    }, 60_000);

  test("the phone was offline while the computer changed the text: no text is lost without a word", async () => {
    const page = await open("screen=chat-x&chat=pflege&serverDraft=1");
    try {
      await waitInPage(
        page,
        "the field shows the stored text",
        () => document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value === "Vom Web",
      );
      await page.context().setOffline(true);
      await field(page).fill("Unterwegs geschrieben");
      await page.evaluate(() =>
        (window as unknown as { harness: { elsewhere: (chat: string, text: string) => void } }).harness.elsewhere(
          "pflege",
          "Am Computer neu",
        ),
      );
      await page.context().setOffline(false);
      await page.getByRole("button", { name: "Meinen Text behalten" }).waitFor();
      expect(await field(page).inputValue()).toBe("Unterwegs geschrieben");
      expect(await page.locator("body").innerText()).toContain("Am Computer neu");
      expect(await storedText(page)).toBe("Am Computer neu");
      await settled(page);
      await shot(page, "390-phone-two-texts");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a message that the server refused is still there after a reload", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
    try {
      await field(page).fill("Mach daraus bitte die Karte für A6.");
      await page.click("button.k2b-chat-composer__send:visible");
      const failed = page.locator(".k2b-chat-message[data-status='error']", { hasText: "Mach daraus bitte die Karte für A6." });
      await failed.waitFor();
      await page.goto(`${harness.url}?screen=chat-x&chat=pflege`);
      await page.waitForSelector("body[data-ready]", { state: "attached" });
      await failed.getByRole("button", { name: "Erneut senden" }).click();
      await failed.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // The phone first asks whether the message has arrived. The person need not wait for that answer in the chat.
  describe("while Send again asks the server", () => {
    type Net = { requests: string[]; fail: Set<string>; hold: Set<string>; release: () => void; sent: () => Array<{ chat: string }> };
    const net = <T>(page: Page, use: (net: Net) => T) => page.evaluate(`(${use.toString()})(window.harness)`) as Promise<T>;
    const TEXT = "Bestell bitte zwei Rollen Leinen.";
    const message = (page: Page) => page.locator(".k2b-chat-message[data-role='user']", { hasText: TEXT });
    const openChat = async (page: Page, id: string) => {
      await page.click(`a[href='/pwa/assistant/c/${id}']`);
      await page.waitForURL(new RegExp(`/c/${id}$`));
      await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
      await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
    };
    const toStart = async (page: Page) => {
      await page.goBack();
      await page.waitForURL(/\/pwa\/assistant(\?|$)/);
      await page.locator(".assistant-pwa-row").first().waitFor();
    };
    /** A refused message in "Lieferanten für Leinen", sent again, and the answer to the question is on its way. */
    const askingAgain = async () => {
      const page = await open("screen=start&fail=/turns:422");
      await openChat(page, "lieferanten");
      await field(page).fill(TEXT);
      await page.click("button.k2b-chat-composer__send:visible");
      await page.locator(".k2b-chat-message[data-status='error']", { hasText: TEXT }).waitFor();
      await net(page, (net) => {
        net.fail.clear();
        net.hold.add("/sends/");
      });
      await message(page).getByRole("button", { name: "Erneut senden" }).click();
      // The message stays where it is, on its way, and nobody can send it a second time.
      await page.locator(".k2b-chat-message[data-status='pending']", { hasText: TEXT }).waitFor();
      expect(await message(page).count()).toBe(1);
      expect(await message(page).getByRole("button", { name: "Erneut senden" }).count()).toBe(0);
      return page;
    };
    const answered = (page: Page) =>
      net(page, (net) => {
        net.hold.clear();
        net.release();
      });
    const arrivedOnce = async (page: Page) => {
      await waitInPage(page, "the device keeps the message no longer", () =>
        Object.keys(localStorage).every((key) => !key.includes("assistant.unsent")),
      );
      expect(await net(page, (net) => net.sent().map(({ chat }) => chat))).toEqual(["lieferanten"]);
      expect(await net(page, (net) => net.requests.filter((request) => request === "POST /api/ai/conversations"))).toEqual([]);
    };

    for (const place of ["another chat", "the start"] as const) {
      const leave = async (page: Page) => {
        await toStart(page);
        if (place === "another chat") await openChat(page, "messe");
      };
      test(`the person goes to ${place}: the message goes to its own chat, and the page stays`, async () => {
        const page = await askingAgain();
        try {
          await leave(page);
          const url = page.url();
          await answered(page);
          await arrivedOnce(page);
          await settled(page);
          expect(page.url()).toBe(url);
          expect(await message(page).count()).toBe(0);
          expect(await field(page).inputValue()).toBe("");
          // Back in its chat, nothing is left to send.
          if (place === "another chat") await toStart(page);
          await openChat(page, "lieferanten");
          expect(await page.getByRole("button", { name: "Erneut senden" }).count()).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 30_000);

      test(`the person goes to ${place} and comes back before the answer`, async () => {
        const page = await askingAgain();
        try {
          await leave(page);
          if (place === "another chat") await toStart(page);
          await openChat(page, "lieferanten");
          await page.locator(".k2b-chat-message[data-status='pending']", { hasText: TEXT }).waitFor();
          expect(await message(page).getByRole("button", { name: "Erneut senden" }).count()).toBe(0);
          await answered(page);
          await arrivedOnce(page);
          expect(await message(page).count()).toBeLessThanOrEqual(1);
          expect(await page.locator(".k2b-chat-message[data-status='error']").count()).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 30_000);
    }

    test("the app ends: the message waits in its chat and arrives once", async () => {
      const page = await askingAgain();
      try {
        await page.goto(`${harness.url}?screen=chat-x&chat=lieferanten`);
        await page.waitForSelector("body[data-ready]", { state: "attached" });
        expect(await net(page, (net) => net.sent().length)).toBe(0);
        await message(page).getByRole("button", { name: "Erneut senden" }).click();
        await arrivedOnce(page);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  });

  for (const outcome of ["starts", "fails"] as const)
    test(`the person opens another chat while a new one ${outcome}: the app does not jump and no text lands in the wrong field`, async () => {
      const page = await open("screen=start&hold=POST /api/ai/conversations");
      type Net = { fail: Set<string>; hold: Set<string>; release: () => void; sent: () => Array<{ chat: string }> };
      const net = <T>(use: (net: Net) => T) => page.evaluate(`(${use.toString()})(window.harness)`) as Promise<T>;
      try {
        await field(page).fill("Wie lange hält Samt im Schaufenster?");
        await page.click("button.k2b-chat-composer__send:visible");
        await page.click("a[href='/pwa/assistant/c/messe']");
        await page.waitForURL(/\/c\/messe$/);
        await page.getByText("Passt der Stand mit zwei Sitzinseln auf 24 m²?").waitFor();
        if (outcome === "fails") await net((net) => net.fail.add("POST /api/ai/conversations"));
        await net((net) => {
          net.hold.clear();
          net.release();
        });
        if (outcome === "starts") {
          await waitInPage(page, "the message is in the new chat", () =>
            (window as unknown as { harness: Net }).harness.sent().some(({ chat }) => chat === "neu-1"),
          );
          expect(await net((net) => net.sent().length)).toBe(1);
        } else
          await waitInPage(page, "the device holds the text of the start again", () =>
            Object.values(localStorage).some((value) => String(value) === "Wie lange hält Samt im Schaufenster?"),
          );
        await settled(page);
        expect(page.url()).toEndWith("/c/messe");
        expect(await field(page).inputValue()).toBe("");
        await page.goBack();
        await page.locator(".assistant-pwa-row").first().waitFor();
        expect(await field(page).inputValue()).toBe(outcome === "fails" ? "Wie lange hält Samt im Schaufenster?" : "");
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("a message that the server refused keeps its quotes over a restart", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
    try {
      await field(page).fill("Gilt das auch für Leinen?");
      await page.click("button.k2b-chat-composer__send:visible");
      const failed = page.locator(".k2b-chat-message[data-status='error']");
      await failed.waitFor();
      // As if a passage had been quoted: the device keeps it beside the words.
      await page.evaluate(() => {
        const id = Object.keys(localStorage).find((key) => key.includes("assistant.unsent"))!;
        const [kept] = JSON.parse(localStorage.getItem(id)!);
        localStorage.setItem(
          id,
          JSON.stringify([{ ...kept, quotes: [{ messageId: "m2", from: "assistant", text: "nur trocken bürsten" }] }]),
        );
      });
      await page.goto(`${harness.url}?screen=chat-x&chat=pflege`);
      await page.waitForSelector("body[data-ready]", { state: "attached" });
      await failed.getByRole("button", { name: "Erneut senden" }).click();
      // The message counts as failed no more while the app still asks whether it arrived.
      await waitInPage(page, "the message is sent with its quote", () =>
        sessionStorage.getItem("harness-sent")?.includes("nur trocken bürsten"),
      );
      await failed.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // The answer to "Send again" is lost, and the app ends before anybody tries once more.
  for (const [name, query] of [
    ["the server says so", ""],
    ["nobody can ask, and the person sends it again", "&fail=/sends/:net"],
  ] as const)
    test(`a message whose answer was lost before the app ended arrives once: ${name}`, async () => {
      const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
      const inHarness = <T>(read: (harness: { fail: Set<string>; sent: () => unknown[] }) => T) =>
        page.evaluate(`(${read.toString()})(window.harness)`) as Promise<T>;
      try {
        await field(page).fill("Bestell bitte zwei Rollen Leinen.");
        await page.click("button.k2b-chat-composer__send:visible");
        const failed = page.locator(".k2b-chat-message[data-status='error']", { hasText: "Bestell bitte zwei Rollen Leinen." });
        await failed.waitFor();
        await inHarness((harness) => {
          harness.fail.clear();
          harness.fail.add("/turns:lost");
        });
        await failed.getByRole("button", { name: "Erneut senden" }).click();
        await page.getByText("Deine Nachricht ist nicht bestätigt.").waitFor();
        expect(await inHarness((harness) => harness.sent().length)).toBe(1);

        await page.goto(`${harness.url}?screen=chat-x&chat=pflege${query}`);
        await page.waitForSelector("body[data-ready]", { state: "attached" });
        if (query) await failed.getByRole("button", { name: "Erneut senden" }).click();
        await waitInPage(page, "the device keeps the message no longer", () =>
          Object.keys(localStorage).every((key) => !key.includes("assistant.unsent")),
        );
        await failed.waitFor({ state: "detached" });
        expect(await inHarness((harness) => harness.sent().length)).toBe(1);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("a new chat starts from the start's field on its own address", async () => {
    // The server holds the turn, so the message stands in the chat as it waits.
    const page = await open("screen=start&hold=/turns");
    try {
      await field(page).fill("Wie lange hält Samt im Schaufenster?");
      await page.click("button.k2b-chat-composer__send:visible");
      await page.waitForURL(/\/pwa\/assistant\/c\/neu-1$/);
      const message = page.locator(".k2b-chat-message[data-role='user']", { hasText: "Wie lange hält Samt im Schaufenster?" });
      await message.waitFor();
      expect(await message.getAttribute("data-status")).toBe("pending");
      expect(await tabBarShown(page)).toBe(false);
      const requests = await page.evaluate(() => (window as unknown as { harness: { requests: string[] } }).harness.requests);
      expect(requests).toContain("POST /api/ai/conversations");
      expect(requests.some((request) => request.startsWith("POST /api/ai/conversations/neu-1/turns"))).toBe(true);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("without an AI model only the field is locked and says why; chats stay readable", async () => {
    const page = await open("screen=noai-chat&chat=pflege");
    try {
      expect(await page.getByText("Kein KI-Modell eingerichtet.").count()).toBe(1);
      expect(await field(page).isDisabled()).toBe(true);
      expect(await page.getByText("Kurz gesagt: Samt nur trocken pflegen und nie reiben.").count()).toBe(1);
      expect(await page.getByRole("link", { name: "Einrichten" }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe("The Assistant part on an iPad", () => {
  test("across, the list stands beside a new chat with one field; upright, one column with the field below", async () => {
    const across = await open("screen=start", LANDSCAPE);
    try {
      const list = await box(across, ".assistant-pwa-list");
      const fresh = await box(across, ".assistant-pwa-new__composer");
      expect(fresh.x).toBeGreaterThan(list.x + list.width - 1);
      expect(await field(across).count()).toBe(1);
    } finally {
      await across.context().close();
    }
    const upright = await open("screen=start", PORTRAIT);
    try {
      expect(await upright.locator(".assistant-pwa-new__composer:visible").count()).toBe(0);
      expect(await field(upright).count()).toBe(1);
      expect(await upright.locator(".assistant-pwa-start__composer textarea[aria-label]:visible").count()).toBe(1);
    } finally {
      await upright.context().close();
    }
  }, 30_000);

  test("a chat that does not exist names neither it nor its owner; beside the list there is no way back", async () => {
    for (const [size, backShown] of [
      [PHONE, true],
      [LANDSCAPE, false],
    ] as const) {
      const page = await open("screen=chat-noaccess", size);
      try {
        expect(await page.getByText("Diesen Chat gibt es nicht, oder er gehört jemand anderem.").count()).toBe(1);
        expect(await page.getByRole("button", { name: "Zurück zu den Chats" }).isVisible()).toBe(backShown);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});
