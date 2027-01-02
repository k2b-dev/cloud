import { expect } from "bun:test";
import type { Page } from "playwright";
import { waitInPage } from "../../../../../../packages/ui/test/browser";
import type { MailboxPageData } from "../service/workspace";
import { answerDraftRoom } from "./mail-draft-room.test-fixture";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { MAIL_V2_PATH, type mailV2Suite, textsStand } from "./mail-v2-suite.test-fixture";

/** What the tests of late answers share: a mailbox whose server answers when the test says so, and what a person does in it. */

// The newest message is from the team, the oldest from the customer, whose colleague reads along.
const PATH = `${MAIL_V2_PATH}?conversation=Demo01&forwarded=1&oldestCopy=1`;
export const CUSTOMER = { name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" };
export const COPY = { name: "Jonas Hartwig", address: "hartwig@holzwerk-brandt.example" };
export const TEAM = { name: "Team", address: "team@solberg-kramer.example" };
export const MESSAGE = { customer: "DemoMsg1", team: "DemoMsg3" } as const;
export const WIDTHS = [390, 1440];
/** How long the reply box waits for an answer before it says that none came. */
const ANSWER_MS = 10_000;

export const EDITOR = '.reply [data-mail-reply-box="mail"] .cm-content';
export const NOTE = '.reply [data-mail-reply-box="note"] textarea';
type Room = Awaited<ReturnType<typeof answerDraftRoom>>;
type Outcome = "late" | "failed" | "none";

/** Keeps the waits of that length until `endWaits`, so a test decides when the person has waited long enough. */
const holdWaits = (limit: number) => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const held: AbortController[] = [];
  AbortSignal.timeout = (ms: number) => {
    if (ms !== limit) return timeout(ms);
    const wait = new AbortController();
    held.push(wait);
    return wait.signal;
  };
  Object.assign(window, {
    endWaits: () => {
      for (const wait of held.splice(0)) wait.abort(new DOMException("The wait is over", "TimeoutError"));
    },
  });
};

const recipientsFor = (intent: string, message: string) =>
  intent === "forward"
    ? { to: [], cc: [] }
    : message === MESSAGE.team
      ? { to: [TEAM], cc: [] }
      : { to: [CUSTOMER], cc: intent === "reply_all" ? [COPY] : [] };

/** What happens to a sent reply: it waits to be undone, for its time or for another try, or not everybody got it. */
const DELIVERIES = {
  undo: { state: "undo_window", undoUntil: new Date(Date.parse(MAIL_V2_NOW) + 600_000).toISOString() },
  scheduled: { state: "scheduled", attempt: 0 },
  retrying: { state: "scheduled", lastErrorCode: "SMTP_TRANSIENT_REJECTION" },
  partial: {
    state: "needs_attention",
    lastErrorCode: "SMTP_PARTIAL_ACCEPTANCE",
    acceptedRecipients: [COPY.address],
    rejectedRecipients: [CUSTOMER.address],
  },
} satisfies Record<string, Partial<NonNullable<MailboxPageData["detailMessages"][number]["delivery"]>>>;

/** Opens the conversation as Mail's server keeps it: one reply at a time, which waits after Send until it is taken back. */
export const mailWithLateAnswers =
  (open: ReturnType<typeof mailV2Suite>["open"]) =>
  async (width: number, { mode = "lock", delivery = "undo" }: { mode?: "lock" | "shared"; delivery?: keyof typeof DELIVERIES } = {}) => {
    const gates: { path: string; gate: ReturnType<typeof newGate> }[] = [];
    const replies: { to: string; cc: string; body: string }[] = [];
    let room!: Room;
    let source: string = MESSAGE.team;
    let sent = false;
    let back = false;
    const names = (people: { address: string }[]) => people.map(({ address }) => address).join();
    const page = await open(PATH, width, undefined, async (page) => {
      await page.addInitScript(holdWaits, ANSWER_MS);
      room = await answerDraftRoom(page, { mode, recipients: (intent) => recipientsFor(intent, source) });
      // Mail reads the conversation alone when it opens, and with its list when it refreshes, such as after Send.
      await page.route(/\/workspace-(detail\/Demo01|route)\b/, async (route) => {
        const response = await route.fetch();
        const data: MailboxPageData = await response.json();
        if ((data.selectedConversationId ?? "Demo01") !== "Demo01") return route.fulfill({ response, json: data });
        const last = data.detailMessages.at(-1)!;
        const draft = room.content();
        await route.fulfill({
          response,
          json: {
            ...data,
            conversationDrafts:
              draft && (!sent || back)
                ? [
                    {
                      id: "DrfNew",
                      intent: "reply",
                      subject: draft.subject,
                      updatedAt: last.internalDate,
                      bodyPreview: draft.body,
                      createdByDisplayName: "Mira Solberg",
                      suggestion: false,
                    },
                  ]
                : [],
            detailMessages: sent
              ? [
                  ...data.detailMessages,
                  {
                    ...last,
                    id: "DemoSent",
                    attachments: [],
                    delivery: {
                      submissionId: "Dlv001",
                      draftId: "DrfNew",
                      attempt: 1,
                      maxAttempts: 5,
                      scheduledAt: DELIVERIES.undo.undoUntil,
                      undoUntil: null,
                      acceptedAt: null,
                      lastErrorCode: null,
                      lastErrorMessage: null,
                      acceptedRecipients: [],
                      rejectedRecipients: [],
                      ...DELIVERIES[delivery],
                    },
                  },
                ]
              : data.detailMessages,
          },
        });
      });
      await page.route("**/scheduled-sends/Dlv001/cancel", (route) => {
        sent = false;
        return route.fulfill({ json: { draftId: "DrfNew", state: "cancelled" } });
      });
      await page.route("**/scheduled-sends/Dlv001/recovery-draft", (route) => {
        back = true;
        return route.fulfill({ json: { id: "DrfNew" } });
      });
      await page.route("**/commands", (route) => {
        sent = true;
        return route.fallback();
      });
      await page.route("**/draft-seeds", async (route) => {
        const { intent, sourceMessageId } = route.request().postDataJSON().origin.input;
        const response = await route.fetch();
        const seed = await response.json();
        const content = { ...seed.content, ...recipientsFor(intent, sourceMessageId) };
        await route.fulfill({ response, json: { ...seed, id: crypto.randomUUID(), content } });
      });
      await page.route("**/draft-seeds/materialize", (route) => {
        source = route.request().postDataJSON().origin.input.sourceMessageId;
        return route.fallback();
      });
      // Registered last, so it holds a request before anything above answers it.
      await page.route("**/api/mail/mailboxes/Box001/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const index = gates.findIndex((held) => path.endsWith(held.path));
        if (index < 0) return route.fallback();
        const [{ gate }] = gates.splice(index, 1) as [(typeof gates)[number]];
        gate.reached.resolve();
        const outcome = await gate.outcome.promise;
        if (page.isClosed()) return;
        if (outcome === "late") await route.fallback();
        else await route.fulfill({ status: 503, json: { code: "UNAVAILABLE", message: "Mail antwortet gerade nicht." } });
        gate.answered.resolve();
      });
      page.on("request", (request) => {
        const draft = request.method() === "GET" ? undefined : request.postDataJSON()?.draft;
        if (draft) replies.push({ to: names(draft.to), cc: names(draft.cc), body: draft.body });
      });
    });
    /** Holds the next request that ends like this. An answer that never comes ends the person's wait instead. */
    const hold = (path: string) => {
      const gate = newGate();
      gates.push({ path, gate });
      return {
        reached: gate.reached.promise,
        answer: async (outcome: Outcome) => {
          if (outcome === "none") return void (await endWaits(page));
          gate.outcome.resolve(outcome);
          await gate.answered.promise;
        },
      };
    };
    /** From now on the server answers no request of this kind, until it is let go. */
    const silence = async (pattern: string) => {
      const released = Promise.withResolvers<void>();
      await page.route(pattern, async (route) => {
        await released.promise;
        if (!page.isClosed()) await route.fallback();
      });
      return released.resolve;
    };
    await page.locator(EDITOR).first().waitFor({ state: "attached" });
    await textsStand(page);
    return { page, room, hold, silence, replies };
  };
const newGate = () => ({
  reached: Promise.withResolvers<void>(),
  outcome: Promise.withResolvers<Outcome>(),
  answered: Promise.withResolvers<void>(),
});
export type Mail = Awaited<ReturnType<ReturnType<typeof mailWithLateAnswers>>>;

/** The person has waited ten seconds: every wait for an answer that is open now ends. */
export const endWaits = (page: Page) => page.evaluate(() => (window as unknown as { endWaits: () => void }).endWaits());
/** A request can still be on its way through a route above; its page closing is no error of the next test. */
export const close = async (page: Page) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
};
export const letter = (page: Page, id: string) => page.locator(`[data-letter="${id}"]`);
export const reply = (page: Page, id: string) => letter(page, id).getByRole("button", { name: "Antworten", exact: true }).click();
const fromMenu = async (page: Page, id: string, name: string) => {
  await letter(page, id).getByRole("button", { name: "Nachrichtenaktionen" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
export const replyAll = (page: Page) => fromMenu(page, MESSAGE.customer, "Allen antworten");
export const forward = (page: Page, id: string) => fromMenu(page, id, "Weiterleiten");
export const written = (page: Page) =>
  page
    .locator(EDITOR)
    .first()
    .evaluate((content) =>
      [...content.querySelectorAll(".cm-line")]
        .map((line) => {
          const copy = line.cloneNode(true) as HTMLElement;
          for (const hint of copy.querySelectorAll(".cm-placeholder")) hint.remove();
          return copy.textContent ?? "";
        })
        .join("\n"),
    );
export const shows = (page: Page, text: string) =>
  page.locator(EDITOR).getByText(text, { exact: false }).first().waitFor({ timeout: 10_000 });
export const editorHasFocus = (page: Page) =>
  waitInPage(page, "the caret in the reply", () =>
    Boolean(document.activeElement?.matches('.reply [data-mail-reply-box="mail"] .cm-content')),
  );
export const changeIsOver = (page: Page) =>
  waitInPage(page, "the end of the change", () => !document.querySelector(".reply [data-mail-reply-box=mail][aria-busy=true]"));
/** The person the open reply names first, and how many more get it. */
export const addressed = async (page: Page) =>
  (await page.locator(".reply .mail-target").first().innerText()).replace(/\s+/g, " ").trim().replace(/^An /, "");
export const answers = (page: Page, name: string) => page.locator(".reply .mail-target strong").getByText(name, { exact: true }).waitFor();
/** Lets the box store at once what it would store when its own 700 ms are over: back online, it runs the same save. */
export const storeNow = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("online")));
export const untilStored = async (page: Page, room: Room, body: string) => {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline && room.content()?.body !== body) {
    await storeNow(page);
    await Bun.sleep(50);
  }
  expect(room.content()?.body).toBe(body);
  // A new reply gets another editor once its live document is open. A menu pressed in that moment can leave the screen.
  await room.opened;
};
export const stored = (room: Room) => {
  const draft = room.content();
  return draft && { to: draft.to.map(({ address }) => address), cc: draft.cc.map(({ address }) => address), body: draft.body };
};
export const send = (page: Page) => page.locator(".reply").getByRole("button", { name: "Senden", exact: true }).click();
export const startNote = async (page: Page) => {
  const box = page.locator(".reply");
  await box
    .getByRole("radio", { name: "Interne Notiz" })
    .or(box.getByRole("button", { name: "Interne Notiz", exact: true }))
    .first()
    .click();
  await page.locator(NOTE).waitFor();
};
/** The notice of the open reply that another one stands in this conversation. */
export const notice = (page: Page) => page.locator(".reply .mail-inline-draft-notice:visible");
export const openOther = (page: Page) => notice(page).getByRole("button", { name: "Vorhandenen Antwortentwurf öffnen" });
export const switchFailed = (page: Page) => page.locator(".reply [data-mail-reply-switch-failed]");
export const copies = (page: Page) => page.locator("[data-mail-reply-meanwhile]");

export const answered = async ({ page, room }: Mail, message: keyof typeof MESSAGE) => {
  await reply(page, MESSAGE[message]);
  await editorHasFocus(page);
  await answers(page, message === "customer" ? CUSTOMER.name : TEAM.name);
  await page.keyboard.type("Schon weg");
  await untilStored(page, room, "Schon weg");
};
/** Presses Undo in the notification, whose answer waits. */
export const pressUndo = async ({ page, hold }: Mail) => {
  const undo = hold("/scheduled-sends/Dlv001/cancel");
  await page.locator("[data-k2b-toast-container]").getByRole("button", { name: "Rückgängig" }).click();
  await undo.reached;
  return undo;
};
/** Answers a message and sends the reply. The next reply's empty editor stands then. */
export const sentReply = async (mail: Mail, message: keyof typeof MESSAGE) => {
  const { page } = mail;
  await answered(mail, message);
  const next = page.waitForResponse("**/draft-seeds");
  await send(page);
  await next;
  await answers(page, TEAM.name);
  await editorHasFocus(page);
};
export const undoOnItsWay = async (mail: Mail, sent: keyof typeof MESSAGE) => {
  await sentReply(mail, sent);
  return pressUndo(mail);
};
export const toast = (page: Page, text: string) => page.locator("[data-k2b-toast-container]").getByText(text).first();
