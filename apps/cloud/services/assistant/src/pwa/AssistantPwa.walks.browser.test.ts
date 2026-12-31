import { afterAll, beforeAll, describe, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { type Device, type Fault, type Request, type Seen, walk, walksOf } from "../frontend/draft-walk.test-fixture";
import { startAssistantPwaHarness } from "./AssistantPwa.browser-fixture";

let browser: Browser;
let harness: Awaited<ReturnType<typeof startAssistantPwaHarness>>;
beforeAll(async () => {
  [browser, harness] = await Promise.all([launchBrowser(), startAssistantPwaHarness()]);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  harness?.close();
});

type Harness = {
  requests: string[];
  fail: Set<string>;
  hold: Set<string>;
  release: () => void;
  elsewhere: (chat: string, text: string, ...more: object[]) => void;
  hear: (chat: string) => void;
  stored: (chat: string) => string;
  sent: () => Array<{ content?: unknown }>;
};
type Window = { harness: Harness };

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const QUOTE = { type: "quote", messageId: "m1", from: "assistant", text: "Das Etikett klebt innen." };
const CHAT = "/pwa/assistant/c/messe";
const REQUESTS: Record<Request, string> = {
  Save: "PUT /api/ai/conversations/messe/draft",
  Insert: "/apply",
  Send: "/turns",
  Upload: "",
  TakeBack: "",
};
const MODES: Record<Fault, (request: string) => ["hold" | "fail", string]> = {
  hold: (request) => ["hold", request],
  slow: (request) => ["hold", `${request}:answer`],
  lose: (request) => ["fail", `${request}:lost`],
  refuse: (request) => ["fail", `${request}:422`],
};

const phone = (page: Page): Device => {
  const field = page.locator("textarea[aria-label]:visible");
  const press = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true }).first();
    if (!(await button.isVisible()) || !(await button.isEnabled())) return false;
    await button.click();
    return true;
  };
  const settle = async () => {
    // A request can lead to the next one, such as the save of a photo after its upload.
    for (let turn = 0; turn < 2; turn++) {
      await page.clock.runFor(100);
      await settled(page);
    }
  };
  let request = "";
  let before = 0;
  const made = () =>
    page.evaluate(
      (request) => (window as unknown as Window).harness.requests.filter((made) => made.includes(request)).length,
      request.replace(/:\w+$/, ""),
    );
  return {
    read: () =>
      page.evaluate((): Seen => {
        const { harness } = window as unknown as Window;
        const text = document.body.innerText;
        const shown = [...document.querySelectorAll<HTMLTextAreaElement>("textarea[aria-label]")].find(
          (area) => area.getClientRects().length,
        );
        return {
          field: shown?.value ?? "",
          stored: harness.stored("messe"),
          sent: harness.sent().map(({ content }) => JSON.stringify(content)),
          queue: [],
          unsent: [...document.querySelectorAll<HTMLElement>('.k2b-chat-message[data-status="error"]')].map((message) => message.innerText),
          card: text.includes("Der gespeicherte Entwurf wurde geändert."),
          notice: /nicht gespeichert|nicht bestätigt|nicht hochgeladen/.test(text),
          recording: Boolean(document.querySelector(".assistant-pwa-recording")),
        };
      }),
    field,
    other: (text, quote) =>
      page.evaluate(
        ([text, more]) => {
          const { harness } = window as unknown as Window;
          harness.elsewhere("messe", text, ...more);
          harness.hear("messe");
        },
        [text, quote ? [QUOTE] : []] as const,
      ),
    fault: async (fault, kind) => {
      // The query of the page says already that uploads wait.
      if (kind === "Upload") return;
      const [set, pattern] = MODES[fault](REQUESTS[kind]);
      request = pattern;
      before = await made();
      await page.evaluate(([set, pattern]) => (window as unknown as Window).harness[set].add(pattern), [set, pattern] as const);
    },
    reached: async () => !request || (await made()) > before,
    release: () =>
      page.evaluate(() => {
        const { harness } = window as unknown as Window;
        harness.hold.clear();
        harness.fail.clear();
        harness.release();
      }),
    wait: async () => {
      await page.clock.runFor(3_000);
      await settle();
    },
    settle,
    steps: {
      photo: async () => {
        await page
          .locator("input[type=file]")
          .first()
          .setInputFiles([{ name: "Etikett.png", mimeType: "image/png", buffer: PNG }]);
        await page.locator(".k2b-chat-composer__attachment:visible").waitFor();
        return true;
      },
      removePhoto: async () => {
        await page.locator(".k2b-chat-composer__attachment:visible button").last().click();
        return true;
      },
      quote: async () => false,
      removeQuote: () => press("Zitat entfernen"),
      record: async () => {
        await page.getByRole("button", { name: "Diktieren" }).click();
        await settle();
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        // Its end asks what became of it, saves the field and inserts it.
        const asked = () =>
          page.evaluate(() => (window as unknown as Window).harness.requests.some((request) => request.endsWith("/dictations/d1")));
        for (let turn = 0; turn < 20 && !(await asked()); turn++) await settle();
        return true;
      },
      insert: async () => {
        const problem = page.locator(".assistant-pwa-recording [role=alert]");
        if (!(await problem.count())) return false;
        await page.locator(".assistant-pwa-recording button").first().click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        return true;
      },
      send: async () => {
        const button = page.locator("button.k2b-chat-composer__send:visible");
        if (!(await button.isEnabled())) return false;
        await button.click();
        return true;
      },
      again: () => press("Erneut senden"),
      confirm: async () => {
        const button = page.locator(".assistant-pwa-hint--warning:visible button");
        if (!(await button.count())) return false;
        await button.click();
        return true;
      },
      leave: async () => {
        await page.goBack();
        await settle();
        await page.locator(".assistant-pwa-row").first().waitFor();
        await page.click(`a[href='${CHAT}']`);
        await settle();
        await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
        await page.locator(".assistant-pwa-chat-skeleton").waitFor({ state: "detached" });
        return true;
      },
      takeBack: async () => false,
    },
  };
};

describe("Random walks through the field of a chat on the phone", () => {
  for (const { name, steps } of walksOf("phone", [4, 9, 73, 92, 185]))
    test(`every word stays in one place: ${name}`, async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        locale: "de-DE",
        reducedMotion: "reduce",
      });
      try {
        const page = await context.newPage();
        await page.clock.install({ time: "2026-11-04T09:41:00.000Z" });
        await page.goto(`${harness.url}?screen=start&record=1${steps.includes("holdUpload") ? "&upload=wait" : ""}`);
        await page.waitForSelector("body[data-ready]", { state: "attached" });
        await page.click(`a[href='${CHAT}']`);
        await page.locator(".assistant-pwa-chat__composer textarea:visible").waitFor();
        await page.clock.pauseAt("2026-11-04T09:42:00.000Z");
        await walk(phone(page), steps);
      } finally {
        await context.close();
      }
    }, 30_000);
});
