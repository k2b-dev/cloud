import { afterAll, beforeAll, setSystemTime } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import { normalizeMessageBodyHeight } from "./_components/mail-message-document";
import { MAIL_V2_NOW, pinPageClock } from "./mail-v2.browser-clock";
import { mailV2Page, waitForMailV2 } from "./mail-v2-ready.test-fixture";

setSystemTime(new Date(MAIL_V2_NOW));
const { startMailV2Server, MAIL_V2_PATH } = await import("./mail-v2.browser-server");

export { MAIL_V2_PATH };

/** Each test file owns its server and browser, even when both run in the same process. */
export const mailV2Suite = () => {
  let server: Awaited<ReturnType<typeof startMailV2Server>>;
  let browser: Browser;
  beforeAll(async () => {
    server = await startMailV2Server({ now: () => Date.parse(MAIL_V2_NOW) });
    browser = await launchBrowser();
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
  });
  /** The errors each page threw from its start; `pageErrors` collects only from the call on, so `open` keeps its list. */
  const errorsOf = new WeakMap<Page, string[]>();
  const open = async (
    path: string,
    width = 1440,
    height = width < 1024 ? 844 : 900,
    setup?: (page: Page) => Promise<void>,
    /** Opens a second tab of the same browser instead, which shares what this one keeps on the device. */
    beside?: Page,
  ): Promise<Page> => {
    const tab = async () => {
      const [opened] = await Promise.all([beside!.waitForEvent("popup"), beside!.evaluate(() => void window.open("about:blank"))]);
      return opened;
    };
    const page = await mailV2Page(beside ? { newPage: tab } : browser, server, { viewport: { width, height } });
    errorsOf.set(page, pageErrors(page));
    await page.addInitScript(pinPageClock, Date.parse(MAIL_V2_NOW));
    await setup?.(page);
    await page.goto(`${server.url}${path}`);
    await waitForMailV2(page);
    return page;
  };

  return {
    open,
    errorsOf,
    get server() {
      return server;
    },
    get browser() {
      return browser;
    },
  };
};

/** Changes to the chat view: by its button in the reader's head, or in the head's "…" where it has no room. */
export const openChat = async (page: Page) => {
  const chat = page.getByRole("button", { name: "Chatansicht", exact: true }).first();
  if (await chat.isVisible()) return await chat.click();
  await page
    .locator('[data-k2-part="Pane"][data-detail] [data-k2-part="RecordHead"]')
    .getByRole("button", { name: "Weitere Aktionen" })
    .click();
  await page.getByRole("menuitem", { name: "Chatansicht", exact: true }).click();
};

export const startReply = async (page: Page) => {
  const start = page.locator(".mail-start");
  if (await start.isVisible()) await start.getByRole("button", { name: "Antworten", exact: true }).click();
  await page.locator(".mail-write [contenteditable=true]").first().waitFor({ timeout: 9000 });
};

/**
 * Waits until every mail text of the open conversation has its height. A text that takes it moves all messages below it,
 * also away from under a tap that has begun: then nothing is pressed. A text outside the screen can be measured late, so
 * each one comes into view here first, and not with the tap.
 */
export const textsStand = async (page: Page) => {
  for (const text of await page.locator("[data-letter] iframe").all()) {
    await text.scrollIntoViewIfNeeded();
    const frame = await (await text.elementHandle())?.contentFrame();
    if (!frame) continue;
    await frame.waitForLoadState("load");
    const deadline = performance.now() + 10_000;
    for (;;) {
      const needed = await frame.evaluate(async () => {
        await document.fonts.ready;
        return Math.ceil(document.querySelector("#mail-message-root")!.getBoundingClientRect().height + 2);
      });
      const has = await text.evaluate((element) => element.clientHeight);
      if (has === normalizeMessageBodyHeight(needed)) break;
      if (performance.now() > deadline) throw new Error(`The text of a message needs ${needed} px and has ${has} px`);
      await Bun.sleep(25);
    }
  }
};

/** A conversation of the list (the reader's message heads are rows too). */
export const row = (page: Page, sender: string) =>
  page.locator('[data-k2-part="VirtualList"] > [data-virtual-key] > [data-k2-part="Row"]', { hasText: sender });
/** The row's own link that opens its conversation; it takes the focus. */
export const rowLink = (page: Page, sender: string) => row(page, sender).locator(":scope > a[href]");

/** The text of the row that holds the focus. */
export const focusedRow = (page: Page) => page.evaluate(() => document.activeElement?.closest('[data-k2-part="Row"]')?.textContent ?? "");

/** Answers the reply's draft, lease, review and send as Mail's API does, and keeps what the page asked. */
export const answerReplyApi = async (
  page: Page,
  options: { sendFails?: boolean; noSender?: boolean; draft?: Record<string, unknown> } = {},
) => {
  const calls: string[] = [];
  const commands: unknown[] = [];
  // Each send the page makes resolves the next waiting promise, so a test waits for exactly the send it caused.
  let next = Promise.withResolvers<unknown>();
  const stamp = MAIL_V2_NOW;
  // a draft that exists before the page asks (one the server made, such as a draft taken over)
  let draft: Record<string, unknown> | null = options.draft ?? null;
  await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/mail/mailboxes/Box001", "");
    const method = request.method();
    calls.push(`${method} ${path}`);
    if (method === "POST" && path === "/draft-seeds/materialize") {
      const body = request.postDataJSON();
      draft = {
        id: "DrfNew",
        mailboxId: "Box001",
        conversationId: body.origin.input.conversationId,
        intent: body.origin.input.intent,
        sourceMessageId: body.origin.input.sourceMessageId,
        derivedFromMessageId: null,
        derivationKind: null,
        ...body.draft,
        // a draft whose sender is not chosen yet ("Absender auswählen")
        ...(options.noSender ? { senderIdentityId: null } : {}),
        attachments: [],
        createdBy: { kind: "user", userId: "Usr001" },
        lastEditedBy: { kind: "user", userId: "Usr001" },
        lastEditedByDisplayName: "Mira Solberg",
        recoveryCopyCount: 0,
        revision: 1,
        state: "draft",
        deliveryClass: "normal",
        suggestion: false,
        createdAt: stamp,
        updatedAt: stamp,
      };
      return route.fulfill({ json: { ...draft, creationOutcome: "created" } });
    }
    if (method === "POST" && path === "/commands") {
      const body = request.postDataJSON();
      commands.push(body);
      next.resolve(body);
      next = Promise.withResolvers<unknown>();
      if (options.sendFails)
        return route.fulfill({ status: 503, json: { code: "SMTP_UNAVAILABLE", message: "Der Mailserver antwortet nicht." } });
      return route.fulfill({
        json: { id: "00000000-0000-4000-8000-0000000000f1", result: { conversationId: "Demo01", outboxSubmissionId: "Dlv001" } },
      });
    }
    const drafted = /^\/drafts\/DrfNew(\/.*)?$/.exec(path);
    if (drafted && draft) {
      const rest = drafted[1] ?? "";
      if (rest === "/lease" && (method === "POST" || method === "PUT"))
        return route.fulfill({
          json: {
            holder: { kind: "user", id: "Usr001", displayName: "Mira Solberg", avatarHash: null },
            acquiredAt: stamp,
            expiresAt: new Date(Date.parse(stamp) + 10 * 60_000).toISOString(),
            token: "00000000-0000-4000-8000-0000000000c1",
          },
        });
      if (rest === "/lease" && method === "DELETE") return route.fulfill({ status: 204, body: "" });
      if (rest === "/lease") return route.fulfill({ json: null });
      if (rest === "/attachment-uploads") return route.fulfill({ json: [] });
      if (rest === "" && method === "PUT") {
        draft = { ...draft, ...request.postDataJSON().draft, revision: Number(draft.revision) + 1 };
        return route.fulfill({ json: draft });
      }
      if (rest === "" && method === "GET") return route.fulfill({ json: draft });
      if (rest === "/intent") {
        draft = { ...draft, ...request.postDataJSON(), revision: Number(draft.revision) + 1 };
        return route.fulfill({ json: draft });
      }
      if (rest === "/safety-review")
        return route.fulfill({
          json: { revision: draft.revision, fingerprint: "f".repeat(64), warnings: [], contentHash: "a".repeat(64) },
        });
    }
    return route.fallback();
  });
  return { calls, commands, nextSend: () => next.promise };
};
