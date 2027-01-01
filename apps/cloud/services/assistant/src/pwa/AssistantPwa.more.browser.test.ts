import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled, viewTransitionEnded } from "../../../../../../packages/ui/test/browser";
import { pinAssistantPwaClock, startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

// Attachments, every chat with its search, and a chat's "…" in the Cloud app, in a real engine with invented data.

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

const open = async (query: string, width = 390, height = 844): Promise<Page> => {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: width < 1024, locale: "de-DE" });
  const page = await context.newPage();
  await page.addInitScript(pinAssistantPwaClock, Date.parse("2026-11-04T09:41:00.000Z"));
  await page.goto(`${harness.url}?${query}`);
  await page.waitForSelector("body[data-ready]", { state: "attached" });
  return page;
};
/** Screenshots only when asked for, as in the Gustav harness. */
const shots = process.env.GUSTAV_SCREENSHOTS?.trim();
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
};
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const attach = (page: Page) =>
  page
    .locator("input[type=file]")
    .first()
    .setInputFiles([{ name: "Etikett.png", mimeType: "image/png", buffer: PNG }]);
const field = (page: Page) => page.locator("textarea[aria-label]:visible");
type Harness = {
  requests: string[];
  fail: Set<string>;
  recordedElsewhere: (chat: string, recording: { status?: string; disposition?: string }) => void;
};
const requests = (page: Page) => page.evaluate(() => (window as unknown as { harness: Harness }).harness.requests);

describe("Chats from a former Project in the Cloud app", () => {
  test("one stands in the list at its place in time and opens like every other, and nothing names a Project", async () => {
    const page = await open("screen=start");
    try {
      const rows = page.locator(".assistant-pwa-row");
      await rows.first().waitFor();
      await settled(page);
      await shot(page, "390-phone-former-project-list");
      const titles = await rows.allTextContents();
      const index = (title: string) => titles.findIndex((text) => text.includes(title));
      expect(index("Messe Köln: Standplan")).toBeGreaterThan(index("Rechnung 2026-118 prüfen"));
      expect(await page.locator("body").innerText()).not.toMatch(/proje[ck]t/i);
      await page.click("a[href='/pwa/assistant/c/messe']");
      await page.waitForURL(/\/pwa\/assistant\/c\/messe$/);
      await page.getByText("Messe Köln: Standplan").filter({ visible: true }).first().waitFor();
      await page.getByText("Passt der Stand mit zwei Sitzinseln auf 24 m²?").waitFor();
      await field(page).first().waitFor();
      await settled(page);
      await shot(page, "390-phone-former-project-chat");
      expect(await page.locator("body").innerText()).not.toMatch(/proje[ck]t/i);
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe("Attachments in the Cloud app", () => {
  test("an attachment uploads while writing and shows its progress", async () => {
    const page = await open("screen=chat-x&chat=pflege&upload=progress");
    try {
      await attach(page);
      await page.waitForFunction(() => document.querySelector(".k2b-chat-composer__attachment-progress")?.textContent?.includes("64"));
      expect(await page.locator(".k2b-chat-composer__attachment-progress [role=progressbar]").getAttribute("aria-label")).toBe(
        "Etikett.png wird hochgeladen",
      );
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a failed upload offers Upload again; a sent message refers to the uploaded file", async () => {
    const page = await open("screen=chat-x&chat=pflege&upload=fail&hold=/turns");
    try {
      await attach(page);
      const retry = page.getByRole("button", { name: "Erneut hochladen" });
      await retry.waitFor();
      expect(await retry.getAttribute("data-tone")).toBe("danger");
    } finally {
      await page.context().close();
    }
    const sent = await open("screen=chat-x&chat=pflege&hold=/turns");
    try {
      await attach(sent);
      await sent.locator(".k2b-chat-composer__attachment-progress").waitFor({ state: "detached" });
      await sent.locator("textarea[aria-label]:visible").fill("Was steht auf dem Etikett?");
      await sent.click("button.k2b-chat-composer__send:visible");
      await sent.locator(".k2b-chat-message[data-status='pending']").waitFor();
      // The file went up once, while writing, and the message names it.
      const uploads = (await requests(sent)).filter((request) => request.includes("/files"));
      expect(uploads).toEqual([expect.stringMatching(/^PUT .+\/pflege\/draft\/files\/[0-9a-f-]{36}$/)]);
    } finally {
      await sent.context().close();
    }
  }, 30_000);

  /** `upload=wait`: the file is on its way, and only `release()` lets it arrive. */
  const uploading = (page: Page) =>
    page.waitForFunction(() => document.querySelector(".k2b-chat-composer__attachment-progress")?.textContent?.includes("64"));
  const restart = async (page: Page) => {
    await page.goto(`${harness.url}?screen=chat-x&chat=pflege`);
    await page.waitForSelector("body[data-ready]", { state: "attached" });
  };
  const failed = (page: Page) => page.locator(".k2b-chat-message[data-status='error']");
  const sent = (page: Page) => page.evaluate(() => (window as unknown as { harness: { sent: () => unknown[] } }).harness.sent());
  const keepsNothing = (page: Page) =>
    page.waitForFunction(() => Object.keys(localStorage).every((key) => !key.includes("assistant.unsent")));

  // An unfinished upload ends with the app, and the device keeps no files. The message says so instead of asking about a
  // missing picture.
  for (const words of ["Was steht auf dem Etikett?", ""])
    test(`a message that was not sent names the photo whose upload a restart cut off, ${words ? "with" : "without"} words`, async () => {
      const page = await open("screen=chat-x&chat=pflege&upload=wait");
      try {
        await attach(page);
        await page.locator(".k2b-chat-composer__attachment-progress").waitFor();
        if (words) await field(page).fill(words);
        await page.click("button.k2b-chat-composer__send:visible");
        await page.locator(".k2b-chat-message[data-status='pending']").waitFor();
        // Nothing that was lost comes back with another restart, so the message still says it.
        for (let turn = 0; turn < 2; turn++) {
          await restart(page);
          await failed(page).getByText("Beim Neustart der App verloren: Etikett.png.").waitFor();
        }
        await settled(page);
        await shot(page, `390-phone-lost-photo-${words ? "with" : "without"}-words`);
        expect(await page.getByRole("button", { name: "Erneut senden" }).count()).toBe(0);
        const textOnly = failed(page).getByRole("button", { name: "Nur den Text senden" });
        expect(await textOnly.count()).toBe(words ? 1 : 0);
        await (words ? textOnly : failed(page).getByRole("button", { name: "Nachricht verwerfen" })).click();
        await failed(page).waitFor({ state: "detached" });
        await keepsNothing(page);
        expect(await sent(page)).toHaveLength(words ? 1 : 0);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("a message that was not sent keeps its uploaded photo over a restart and goes out with it", async () => {
    const page = await open("screen=chat-x&chat=pflege&fail=/turns:422");
    try {
      await attach(page);
      await page.locator(".k2b-chat-composer__attachment-progress").waitFor({ state: "detached" });
      await field(page).fill("Was steht auf dem Etikett?");
      await page.click("button.k2b-chat-composer__send:visible");
      await failed(page).waitFor();
      await restart(page);
      await failed(page).locator("[title='Etikett.png']").waitFor();
      expect(await failed(page).innerText()).not.toContain("verloren");
      await page.getByRole("button", { name: "Erneut senden" }).click();
      await failed(page).waitFor({ state: "detached" });
      await keepsNothing(page);
      expect(JSON.stringify(await sent(page))).toContain("Etikett.png");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("the field keeps an uploaded photo over a restart, and says which unfinished one is gone", async () => {
    for (const upload of ["ok", "wait"]) {
      const page = await open(`screen=chat-x&chat=pflege&upload=${upload}`);
      try {
        await field(page).fill("Noch nicht fertig");
        await attach(page);
        await page.locator(".k2b-chat-composer__attachment").waitFor();
        if (upload === "ok") await page.locator(".k2b-chat-composer__attachment-progress").waitFor({ state: "detached" });
        await restart(page);
        const lost = page.getByText("Beim Neustart der App verloren: Etikett.png.");
        if (upload === "wait") await lost.waitFor();
        await settled(page);
        expect(await field(page).inputValue()).toBe("Noch nicht fertig");
        expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(upload === "ok" ? 1 : 0);
        expect(await lost.count()).toBe(upload === "ok" ? 0 : 1);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);

  for (const sends of [true, false])
    test(`${sends ? "a message" : "a text"} whose upload arrived while the app ended goes on with the file as the server stored it`, async () => {
      const page = await open("screen=chat-x&chat=pflege&upload=wait");
      type Uploads = Harness & { hold: Set<string>; release: () => void; storedFiles: (chat: string) => string[] };
      const long = `${"Etikett ".repeat(21)}.png`;
      try {
        await field(page).fill("Was steht auf dem Etikett?");
        await page
          .locator("input[type=file]")
          .first()
          .setInputFiles([{ name: long, mimeType: "image/png", buffer: PNG }]);
        await uploading(page);
        if (sends) {
          await page.click("button.k2b-chat-composer__send:visible");
          await page.locator(".k2b-chat-message[data-status='pending']").waitFor();
        }
        // The server has the file, and its answer never comes.
        await page.evaluate(() => {
          const { harness } = window as unknown as { harness: Uploads };
          harness.hold.add("/draft/files/:answer");
          harness.release();
        });
        await page.waitForFunction(() => sessionStorage.getItem("harness-files:pflege"));
        await restart(page);
        if (sends) {
          await page.getByRole("button", { name: "Erneut senden" }).click();
          await failed(page).waitFor({ state: "detached" });
          await keepsNothing(page);
          expect(JSON.stringify(await sent(page))).toContain(`"${long.slice(0, 160)}"`);
        } else {
          await page.waitForFunction(() => (window as unknown as { harness: Uploads }).harness.storedFiles("pflege").length === 1);
          expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(1);
        }
        expect(await page.getByText("Diese Datei fehlt").count()).toBe(0);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("an upload that ends after the person opened another chat is saved with its own chat", async () => {
    const page = await open("screen=start&upload=wait");
    type Uploads = Harness & { release: () => void; storedFiles: (chat: string) => string[] };
    const openChat = async (id: string) => {
      await page.click(`a[href='/pwa/assistant/c/${id}']`);
      await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
      await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
    };
    const filesOf = (chat: string) => page.evaluate((id) => (window as unknown as { harness: Uploads }).harness.storedFiles(id), chat);
    try {
      await openChat("lieferanten");
      await attach(page);
      await uploading(page);
      await page.goBack();
      await page.locator(".assistant-pwa-row").first().waitFor();
      await openChat("messe");
      await page.evaluate(() => (window as unknown as { harness: Uploads }).harness.release());
      await page.waitForFunction(() => (window as unknown as { harness: Uploads }).harness.storedFiles("lieferanten").length === 1);
      expect(await filesOf("lieferanten")).toEqual(["Etikett.png"]);
      expect(await filesOf("messe")).toEqual([]);
      expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a text with a photo from the time without network keeps the photo when the computer stored another text", async () => {
    const page = await open("screen=chat-x&chat=pflege");
    type Drafts = {
      elsewhere: (chat: string, text: string) => void;
      stored: (chat: string) => string;
      storedFiles: (chat: string) => string[];
    };
    try {
      await attach(page);
      await page.waitForFunction(
        () =>
          (window as unknown as { harness: Drafts }).harness.storedFiles("pflege").length === 1 &&
          !document.querySelector("[role=progressbar]"),
      );
      await page.context().setOffline(true);
      await field(page).fill("Unterwegs geschrieben");
      await page.evaluate(() => (window as unknown as { harness: Drafts }).harness.elsewhere("pflege", "Am Computer neu"));
      await page.context().setOffline(false);
      const keep = page.getByRole("button", { name: "Meinen Text behalten" });
      await keep.waitFor();
      expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(1);
      await keep.click();
      await page.waitForFunction(() => (window as unknown as { harness: Drafts }).harness.stored("pflege") === "Unterwegs geschrieben");
      expect(await page.evaluate(() => (window as unknown as { harness: Drafts }).harness.storedFiles("pflege"))).toEqual(["Etikett.png"]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const [name, upload] of [
    ["running", "progress"],
    ["failed", "fail"],
    ["refused", "full"],
    ["finished", "ok"],
  ] as const)
    test(`the input shows a ${name} upload`, async () => {
      const page = await open(`screen=chat-x&chat=pflege&upload=${upload}`);
      try {
        await field(page).fill("Was steht auf dem Etikett?");
        await attach(page);
        const progress = page.locator(".k2b-chat-composer__attachment-progress");
        await page.locator(".k2b-chat-composer__attachment").waitFor();
        await (upload === "fail" || upload === "full"
          ? page.getByRole("button", { name: "Erneut hochladen" }).waitFor()
          : progress.waitFor({ state: upload === "ok" ? "detached" : "visible" }));
        const reason = page.getByText(
          "In diesem Chat ist nicht genug Platz. Zusammen dürfen seine Dateien 250 MB groß sein. Auch Aufnahmen und nicht gesendete Dateien zählen mit.",
        );
        if (upload === "full") await reason.waitFor();
        await settled(page);
        expect(await reason.count()).toBe(upload === "full" ? 1 : 0);
        // The whole reason can be read: nothing of it is cut.
        if (upload === "full")
          expect(
            await reason.evaluate((text) => {
              const line = text.closest(".k2b-chat-composer__hint")!;
              return [line.scrollWidth - line.clientWidth, line.scrollHeight - line.clientHeight];
            }),
          ).toEqual([0, 0]);
        await shot(page, `390-phone-upload-${name}`);
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("offline an attachment waits for the network and goes on by itself when it returns", async () => {
    const page = await open("screen=chat-attach-offline&chat=pflege&upload=progress");
    try {
      await attach(page);
      const waiting = page.getByRole("button", { name: "Wartet auf Netz" });
      await waiting.waitFor();
      expect(await waiting.isDisabled()).toBe(true);
      await page.evaluate(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
        window.dispatchEvent(new Event("online"));
      });
      await page.locator(".k2b-chat-composer__attachment-progress").waitFor();
    } finally {
      await page.context().close();
    }
  }, 30_000);
});

describe("Every chat in the Cloud app", () => {
  test("a failed older page keeps the current chats and offers an explicit retry", async () => {
    const page = await open("screen=start", 390, 520);
    try {
      await page.click("a[href='/pwa/assistant/chats']");
      await page.locator(".assistant-pwa-row").first().waitFor();
      await page.evaluate(() => (window as unknown as { harness: Harness }).harness.fail.add("/conversations/page"));
      await page.locator(".assistant-pwa-more").scrollIntoViewIfNeeded();
      const retry = page.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await page.locator(".assistant-pwa-row").count()).toBeGreaterThan(0);
      await page.evaluate(() => (window as unknown as { harness: Harness }).harness.fail.clear());
      await retry.click();
      await retry.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 30000);

  test("lists pinned chats first and then by time, opens from the start, and searches in the address", async () => {
    const page = await open("screen=start");
    try {
      await page.click("a[href='/pwa/assistant/chats']");
      await page.waitForURL(/\/pwa\/assistant\/chats$/);
      await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").first().waitFor();
      expect(await page.locator(".assistant-pwa-all-chats h2").allTextContents()).toEqual(["Angeheftet", "Diese Woche", "Oktober"]);
      // The list stays in the app's frame with its tab bar.
      expect(await page.evaluate(() => getComputedStyle(document.querySelector(".k2b-tab-bar")!).display)).not.toBe("none");
      await page.fill("input[type=search]", "Gardinen");
      await page.getByText("Keine Treffer für „Gardinen“.").waitFor();
      await page.waitForURL(/\/pwa\/assistant\/chats\?q=Gardinen$/);
      await page.getByRole("button", { name: "Suche leeren" }).click();
      await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").first().waitFor();
      await page.waitForURL(/\/pwa\/assistant\/chats$/);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("Reload when search results appear and Back keep the same search", async () => {
    const page = await open("screen=start");
    try {
      await page.click("a[href='/pwa/assistant/chats']");
      await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").first().waitFor();
      // Reload at the observable result, before another task can commit a deferred history update.
      await page.evaluate(() => {
        const list = document.querySelector(".assistant-pwa-all-chats")!;
        const observer = new MutationObserver(() => {
          if (!list.querySelector("h2")?.textContent?.includes("Treffer")) return;
          observer.disconnect();
          sessionStorage.setItem(
            "search-result-rows",
            JSON.stringify([...list.querySelectorAll(".assistant-pwa-row")].map((row) => row.textContent)),
          );
          location.reload();
        });
        observer.observe(list, { childList: true, subtree: true, characterData: true });
      });
      await Promise.all([page.waitForEvent("load"), page.fill("input[type=search]", "samt")]);
      await page.waitForSelector("body[data-ready]", { state: "attached" });
      expect(await page.locator("input[type=search]").inputValue()).toBe("samt");
      expect(page.url()).toMatch(/\/pwa\/assistant\/chats\?q=samt$/);
      await page.locator(".assistant-pwa-all-chats h2", { hasText: "Treffer" }).waitFor();
      const results = await page.evaluate(() => sessionStorage.getItem("search-result-rows"));
      expect(results).toBe(JSON.stringify(await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").allTextContents()));
      await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").first().click();
      await page.waitForURL(/\/pwa\/assistant\/c\//);
      await viewTransitionEnded(page);
      await page.goBack();
      await page.waitForURL(/\/pwa\/assistant\/chats\?q=samt$/);
      await page.waitForFunction(() => document.querySelector<HTMLInputElement>("input[type=search]")?.value === "samt");
      await page.locator(".assistant-pwa-all-chats h2", { hasText: "Treffer" }).waitFor();
      expect(results).toBe(JSON.stringify(await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").allTextContents()));
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("opened in place, the list loads its next page when its end comes into view", async () => {
    const page = await open("screen=start");
    try {
      await page.click("a[href='/pwa/assistant/chats']");
      const end = page.locator(".assistant-pwa-more");
      await end.waitFor();
      const reads = async () => (await requests(page)).filter((request) => request === "GET /api/ai/conversations/page").length;
      const before = await reads();
      await end.scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (count) =>
          (window as unknown as { harness: Harness }).harness.requests.filter((request) => request === "GET /api/ai/conversations/page")
            .length > count,
        before,
      );
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("offline the list stays readable and the reserved line says why searching waits, without moving the list", async () => {
    const online = await open("screen=all");
    const offline = await open("screen=all-offline");
    try {
      const firstRow = async (page: Page) => {
        await settled(page);
        return (await page.locator(".assistant-pwa-all-chats .assistant-pwa-row").first().boundingBox())!.y;
      };
      expect(await firstRow(offline)).toBe(await firstRow(online));
      expect(await offline.locator("input[type=search]").isDisabled()).toBe(true);
      expect(await offline.locator("#assistant-pwa-search-note").textContent()).toContain("Offline. Suchen geht wieder mit Netz.");
      expect(await offline.locator("input[type=search]").getAttribute("aria-describedby")).toBe("assistant-pwa-search-note");
    } finally {
      await online.context().close();
      await offline.context().close();
    }
  }, 30_000);
});

describe("The … of a chat in the Cloud app", () => {
  test("archiving returns to the list with Undo; offline every entry waits", async () => {
    const page = await open("screen=menu&chat=messe");
    try {
      await page.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
      expect(await page.getByRole("menuitem").allTextContents()).toEqual(["Umbenennen", "Anheften", "Archivieren"]);
      await page.getByRole("menuitem", { name: "Archivieren" }).click();
      await page.waitForURL(/\/pwa\/assistant$/);
      await page.getByText("„Messe Köln: Standplan“ archiviert.").first().waitFor();
      await page.getByRole("button", { name: "Rückgängig" }).click();
      await page.waitForURL(/\/pwa\/assistant\/c\/messe$/);
      expect((await requests(page)).filter((request) => /\/(archive|restore)$/.test(request))).toEqual([
        "POST /api/ai/conversations/messe/archive",
        "POST /api/ai/conversations/messe/restore",
      ]);
    } finally {
      await page.context().close();
    }
    const offline = await open("screen=menu-offline&chat=pflege");
    try {
      await offline.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
      const items = offline.getByRole("menuitem");
      expect(
        await items.evaluateAll((entries) =>
          entries.map((entry) => entry.getAttribute("aria-disabled") ?? String((entry as HTMLButtonElement).disabled)),
        ),
      ).toEqual(["true", "true", "true"]);
    } finally {
      await offline.context().close();
    }
  }, 30_000);

  test("an empty queue archives directly without loading routines", async () => {
    const page = await open("screen=menu&chat=messe&fail=/tasks:500");
    try {
      await page.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
      await page.getByRole("menuitem", { name: "Archivieren" }).click();
      await page.waitForURL(/\/pwa\/assistant$/);
      expect(await page.getByRole("dialog").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Rückgängig" }).isVisible()).toBe(true);
      expect((await requests(page)).filter((request) => /\/(queue|tasks)$/.test(request))).toEqual([
        "GET /api/ai/conversations/messe/queue",
      ]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test.each([
    [1, "1 wartende Nachricht wird verworfen."],
    [2, "2 wartende Nachrichten werden verworfen."],
  ] as const)(
    "archiving with %s waiting entries names the count; Cancel keeps the chat",
    async (count, warning) => {
      const page = await open(`screen=menu&chat=messe&queued=${count}`);
      const chatUrl = page.url();
      try {
        await page.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
        await page.getByRole("menuitem", { name: "Archivieren" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(warning, { exact: false }).waitFor();
        expect((await requests(page)).filter((request) => request.endsWith("/archive"))).toEqual([]);
        // Routines are retired on this branch, so the warning needs only the queue.
        expect((await requests(page)).filter((request) => /\/(queue|tasks)$/.test(request))).toEqual([
          "GET /api/ai/conversations/messe/queue",
        ]);
        await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
        expect(page.url()).toBe(chatUrl);
        expect((await requests(page)).filter((request) => request.endsWith("/archive"))).toEqual([]);
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );

  test("a failed queue read asks for confirmation with a general discard warning", async () => {
    const page = await open("screen=menu&chat=messe&fail=/queue:500");
    try {
      await page.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
      await page.getByRole("menuitem", { name: "Archivieren" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Wartende Nachrichten werden verworfen.", { exact: false }).waitFor();
      expect((await requests(page)).filter((request) => request.endsWith("/archive"))).toEqual([]);
      expect((await requests(page)).filter((request) => request.endsWith("/queue"))).toEqual(["GET /api/ai/conversations/messe/queue"]);
      await dialog.getByRole("button", { name: "Archivieren", exact: true }).click();
      await page.waitForURL(/\/pwa\/assistant$/);
      expect((await requests(page)).filter((request) => request.endsWith("/archive"))).toEqual([
        "POST /api/ai/conversations/messe/archive",
      ]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a refusal says it failed and a missing answer that it is not confirmed, both with Try again", async () => {
    for (const [fail, text] of [
      ["/archive:422", "Archivieren fehlgeschlagen."],
      ["/archive:net", "Archivieren nicht bestätigt."],
    ] as const) {
      const page = await open(`screen=menu&chat=pflege&fail=${fail}`);
      try {
        await page.getByRole("button", { name: "Mehr zu diesem Chat" }).click();
        await page.getByRole("menuitem", { name: "Archivieren" }).click();
        const notice = page.getByRole("alert").filter({ hasText: text });
        await notice.waitFor();
        // The chat stays open; nothing moved.
        expect(await page.getByRole("button", { name: "Mehr zu diesem Chat" }).isVisible()).toBe(true);
        await page.evaluate(() => (window as unknown as { harness: Harness }).harness.fail.clear());
        await notice.getByRole("button", { name: "Erneut versuchen" }).click();
        await page.waitForURL(/\/pwa\/assistant$/);
      } finally {
        await page.context().close();
      }
    }
  }, 30_000);
});

test("a suggestion on the start screen joins what the person has written already", async () => {
  const page = await open("screen=start-empty");
  try {
    const suggestion = page.getByRole("button", { name: "Foto erklären lassen" });
    await field(page).fill("Das Etikett ist kaum zu lesen.");
    await attach(page);
    await page.locator(".k2b-chat-composer__attachment:visible").waitFor();
    await suggestion.click();
    expect(await field(page).inputValue()).toBe("Das Etikett ist kaum zu lesen.\n\nWas ist auf diesem Foto?");
    expect(await page.locator(".k2b-chat-composer__attachment:visible").count()).toBe(1);
    await field(page).fill("");
    await suggestion.click();
    expect(await field(page).inputValue()).toBe("Was ist auf diesem Foto?");
  } finally {
    await page.context().close();
  }
}, 30_000);

describe("A recording in the Cloud app", () => {
  const send = (page: Page) => page.locator("button.k2b-chat-composer__send:visible");
  const hint = (page: Page) => page.locator(".k2b-chat-composer__hint:visible");

  test("records above the field without moving it, waits with Send, and takes the text after the field's text", async () => {
    const page = await open("screen=chat-x&chat=pflege&record=1");
    try {
      await field(page).fill("Mach daraus eine Karte für A6 und");
      await settled(page);
      const before = (await field(page).boundingBox())!;
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.locator(".assistant-pwa-recording .assistant-recording-footer").waitFor();
      expect(await hint(page).textContent()).toContain("Aufnahme läuft. Erst stoppen, dann senden.");
      expect(await send(page).isDisabled()).toBe(true);
      // The live microphone steps aside, and the bar takes its row above the field: the field stays where it was.
      expect(await page.getByRole("button", { name: "Diktieren" }).count()).toBe(0);
      expect((await field(page).boundingBox())!.y).toBe(before.y);

      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value.includes("Verschick"));
      expect(await field(page).inputValue()).toBe("Mach daraus eine Karte für A6 und\n\nVerschick sie an alle.");
      // The field's text became the saved draft first; the recording's text was inserted after it.
      const order = await requests(page);
      const applied = order.indexOf("POST /api/ai/conversations/pflege/dictations/d1/apply");
      const saved = order.lastIndexOf("PUT /api/ai/conversations/pflege/draft");
      expect(saved).toBeGreaterThan(-1);
      expect(applied).toBeGreaterThan(saved);
      expect(await page.locator(".assistant-pwa-recording").count()).toBe(0);
      expect(await send(page).isDisabled()).toBe(false);
      // The server holds the field with the recording's text, so the device keeps nothing of it.
      expect(
        await page.evaluate(() => (window as unknown as { harness: { stored: (chat: string) => string } }).harness.stored("pflege")),
      ).toBe("Mach daraus eine Karte für A6 und\n\nVerschick sie an alle.");
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("Mach daraus eine Karte");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("an insertion whose answer got lost takes the recording's text on Try again, without saving the field over it", async () => {
    const page = await open("screen=chat-x&chat=pflege&record=1&apply=lost");
    try {
      await field(page).fill("Mach daraus eine Karte für A6 und");
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      const problem = page.locator(".assistant-pwa-recording [role=alert]");
      await problem.waitFor();
      expect(await problem.textContent()).toContain("Das Diktat konnte nicht eingefügt werden.");
      await page.locator(".assistant-pwa-recording button").first().click();
      await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value.includes("Verschick"));
      expect(await field(page).inputValue()).toBe("Mach daraus eine Karte für A6 und\n\nVerschick sie an alle.");
      const order = await requests(page);
      expect(order.lastIndexOf("PUT /api/ai/conversations/pflege/draft")).toBeLessThan(
        order.indexOf("POST /api/ai/conversations/pflege/dictations/d1/apply"),
      );
      await page.locator(".assistant-pwa-recording").waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const status of ["succeeded", "failed"])
    test(`a recording of another device that ${status} leaves the one that runs here alone`, async () => {
      const page = await open("screen=chat-x&chat=pflege&record=1");
      const elsewhere = async (recording: { status?: string; disposition?: string }) => {
        const lists = async () =>
          (await requests(page)).filter((request) => request === "GET /api/ai/conversations/pflege/dictations").length;
        const before = await lists();
        await page.evaluate((news) => (window as unknown as { harness: Harness }).harness.recordedElsewhere("pflege", news), recording);
        for (let turn = 0; turn < 100 && (await lists()) === before; turn++) await page.waitForTimeout(20);
        expect(await lists()).toBeGreaterThan(before);
        // The level of the recording never rests, so this waits for the next frames only.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      };
      const problem = page.locator(".assistant-pwa-recording [role=alert]");
      try {
        await field(page).fill("Mach daraus eine Karte für A6 und");
        await page.getByRole("button", { name: "Diktieren" }).click();
        await page.locator(".assistant-pwa-recording .assistant-recording-footer").waitFor();
        await elsewhere({ status });
        expect(await page.locator(".assistant-pwa-recording .assistant-recording-footer").count()).toBe(1);
        // Core takes no second recording while the first one waits, so the sound stays here.
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        await problem.waitFor();
        expect(await problem.textContent()).toContain("Upload fehlgeschlagen.");
        await elsewhere({ status, disposition: "discarded" });
        expect(await problem.textContent()).toContain("Upload fehlgeschlagen.");
        await page.locator(".assistant-pwa-recording button").first().click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label]")?.value.includes("Verschick"));
        expect(await field(page).inputValue()).toBe("Mach daraus eine Karte für A6 und\n\nVerschick sie an alle.");
        await page.locator(".assistant-pwa-recording").waitFor({ state: "detached" });
      } finally {
        await page.context().close();
      }
    }, 30_000);

  test("while the recording becomes text Send waits; a failed one says so with Try again and Discard", async () => {
    const page = await open("screen=chat-x&chat=pflege&record=1&transcribe=hold");
    try {
      await page.getByRole("button", { name: "Diktieren" }).click();
      await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
      await page.locator(".assistant-pwa-recording", { hasText: "Wird transkribiert…" }).waitFor();
      expect(await hint(page).textContent()).toContain("Die Aufnahme wird zu Text. Senden wartet darauf.");
      await field(page).fill("Noch etwas");
      expect(await send(page).isDisabled()).toBe(true);
    } finally {
      await page.context().close();
    }
    const failed = await open("screen=chat-x&chat=pflege&record=1&transcribe=fail");
    try {
      await failed.getByRole("button", { name: "Diktieren" }).click();
      await failed.getByRole("button", { name: "Aufnahme stoppen" }).click();
      const problem = failed.locator(".assistant-pwa-recording [role=alert]");
      await problem.waitFor();
      expect(await problem.textContent()).toBe(
        "Die Transkription ist fehlgeschlagen. Du kannst sie erneut versuchen oder die Aufnahme verwerfen.",
      );
      await failed.locator(".assistant-pwa-recording button").first().click();
      expect(await failed.getByRole("menuitem").allTextContents()).toEqual(["Erneut versuchen", "Diktat verwerfen"]);
      await failed.getByRole("menuitem", { name: "Diktat verwerfen" }).click();
      await failed.locator(".assistant-pwa-recording").waitFor({ state: "detached" });
      // Without a recording on the way, sending works again.
      await field(failed).fill("Ohne Aufnahme");
      expect(await send(failed).isDisabled()).toBe(false);
    } finally {
      await failed.context().close();
    }
  }, 30_000);
});

describe("Code in the Cloud app", () => {
  test("a submitted Code version shows the one approval card with what changes, and a question is answered on the phone", async () => {
    const page = await open("screen=chat-x&chat=pflege&code=1");
    try {
      const card = page.locator(".assistant-code-version-host .cloud-approval-frame");
      await card.locator('[role="status"]', { hasText: "Version 3 ist bereit zum Einschalten." }).waitFor();
      const text = await card.innerText();
      expect(text).not.toContain("Details von Code");
      // A phone cannot switch on; the quiet line explains the credential restriction.
      expect(text).toContain("Am Telefon lässt sich nicht einschalten. Das geht am Computer.");
      expect(await card.getByRole("button", { name: "Einschalten", exact: true }).isDisabled()).toBe(true);
      expect(text).not.toMatch(/fo_rechnungen|code\.ts|Unterschied/);
      // Nothing on the card is wider than the phone.
      expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await shot(page, "f-pwa-karte-bereit-390");

      await page.getByPlaceholder("Ordnername").fill("Rechnungen 2026");
      await page.getByRole("button", { name: "Antworten" }).click();
      await page.waitForFunction(() =>
        (window as unknown as { harness: Harness }).harness.requests.some((request) => request.includes("/turns/turn-c/actions/survey")),
      );
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("on the phone the card loads, waits for an admin, says a rejection with its reason, and retries an outage", async () => {
    const fits = (page: Page) =>
      page.locator(".assistant-code-version-host .cloud-approval-frame").evaluate((element) => element.scrollWidth <= element.clientWidth);
    const word = (page: Page) => page.locator(".assistant-code-version-host .cloud-approval-frame [role=status]").innerText();
    // Loading keeps the same card until the authorized batch answers.
    const loading = await open("screen=chat-x&chat=pflege&code=pending&hold=code.version.cards");
    try {
      await loading
        .locator(".assistant-code-version-host .cloud-approval-frame [role=status]", { hasText: "Diese Version wird geladen" })
        .waitFor();
      await shot(loading, "f-pwa-karte-laedt-390");
      await loading.evaluate(() => (window as unknown as { harness: { release(): void } }).harness.release());
      await loading.getByText("Version 3 wartet auf einen Admin. Du bekommst Bescheid.").waitFor();
      expect((await word(loading)).trim()).toBe("Version 3 wartet auf einen Admin. Du bekommst Bescheid.");
      expect(await loading.locator(".assistant-code-version-host .cloud-approval-frame .k2b-chat-decision__details").count()).toBe(0);
      expect(
        await loading
          .locator(".assistant-code-version-host .cloud-approval-frame")
          .getByRole("button", { name: /einschalten/ })
          .count(),
      ).toBe(0);
      expect(await fits(loading)).toBe(true);
      await shot(loading, "f-pwa-karte-wartet-390");
    } finally {
      await loading.context().close();
    }
    const rejected = await open("screen=chat-x&chat=pflege&code=rejected");
    try {
      await rejected.getByText("Rechnungen bitte weiter von Hand ablegen.", { exact: false }).waitFor();
      expect((await word(rejected)).trim()).toBe("Jana Probe hat Version 3 abgelehnt.");
      const text = await rejected.locator(".assistant-code-version-host .cloud-approval-frame").innerText();
      // v10's quiet line joins facts without sentence-ending punctuation.
      expect(await rejected.locator(".assistant-code-version-host .k2b-notice-card__description").innerText()).toBe(
        "„Rechnungen bitte weiter von Hand ablegen.“ · Version 2 bleibt eingeschaltet",
      );
      expect(text).not.toContain("rejected or revoked");
      expect(await fits(rejected)).toBe(true);
      await shot(rejected, "f-pwa-karte-abgelehnt-390");
    } finally {
      await rejected.context().close();
    }
    // An outage says so with "Erneut versuchen", which reads the card again once Core answers.
    const down = await open("screen=chat-x&chat=pflege&code=pending&fail=code.version.cards");
    try {
      await down.getByRole("alert").filter({ hasText: "Diese Version konnte nicht geladen werden." }).waitFor();
      expect(await down.locator(".assistant-code-version-host .k2b-notice-card__description").innerText()).toBe(
        "Cloud hat nichts geändert",
      );
      await shot(down, "f-pwa-karte-fehler-390");
      await down.evaluate(() => (window as unknown as { harness: Harness }).harness.fail.clear());
      await down.locator(".assistant-code-version-host .cloud-approval-frame").getByRole("button", { name: "Erneut versuchen" }).click();
      await down.getByText("Version 3 wartet auf einen Admin. Du bekommst Bescheid.").waitFor();
    } finally {
      await down.context().close();
    }
  }, 60_000);
});
