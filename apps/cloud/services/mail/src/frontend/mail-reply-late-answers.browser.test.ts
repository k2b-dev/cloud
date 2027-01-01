import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { waitInPage } from "../../../../../../packages/ui/test/browser";
import type { MailboxPageData } from "../service/workspace";
import { answerDraftRoom } from "./mail-draft-room.test-fixture";
import { MAIL_V2_PATH, mailV2Suite, rowLink } from "./mail-v2-suite.test-fixture";

/**
 * Mail's server answers late, with an error or not at all, while the person already writes on (#7716). Words stay in the
 * reply they were written for, and a reply goes to the people who were chosen last: on the screen, in the stored draft,
 * and when it is sent.
 */
const { open, errorsOf } = mailV2Suite();

// The newest message is from the team, the oldest from the customer, whose colleague reads along.
const PATH = `${MAIL_V2_PATH}?conversation=Demo01&forwarded=1&oldestCopy=1`;
const CUSTOMER = { name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" };
const COPY = { name: "Jonas Hartwig", address: "hartwig@holzwerk-brandt.example" };
const TEAM = { name: "Team", address: "team@solberg-kramer.example" };
const MESSAGE = { customer: "DemoMsg1", team: "DemoMsg3" } as const;
const WIDTHS = [390, 1440];
/** How long the reply box waits for an answer before it says that none came. */
const ANSWER_MS = 10_000;

const EDITOR = '.reply [data-mail-reply-box="mail"] .cm-content';
const NOTE = '.reply [data-mail-reply-box="note"] textarea';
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

/** Opens the conversation as Mail's server keeps it: one reply at a time, which waits after Send until it is taken back. */
const openMail = async (width: number) => {
  const gates: { path: string; gate: ReturnType<typeof newGate> }[] = [];
  const replies: { to: string; cc: string; body: string }[] = [];
  let room!: Room;
  let source: string = MESSAGE.team;
  let sending = false;
  const names = (people: { address: string }[]) => people.map(({ address }) => address).join();
  const page = await open(PATH, width, undefined, async (page) => {
    await page.addInitScript(holdWaits, ANSWER_MS);
    room = await answerDraftRoom(page, { mode: "lock", recipients: (intent) => recipientsFor(intent, source) });
    await page.route("**/workspace-detail/Demo01**", async (route) => {
      const response = await route.fetch();
      const data: MailboxPageData = await response.json();
      const last = data.detailMessages.at(-1)!;
      const draft = room.content();
      await route.fulfill({
        response,
        json: {
          ...data,
          conversationDrafts:
            draft && !sending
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
          detailMessages: sending
            ? [
                ...data.detailMessages,
                {
                  ...last,
                  id: "DemoSent",
                  attachments: [],
                  delivery: {
                    submissionId: "Dlv001",
                    draftId: "DrfNew",
                    state: "undo_window",
                    attempt: 0,
                    maxAttempts: 5,
                    scheduledAt: last.internalDate,
                    undoUntil: last.internalDate,
                    acceptedAt: null,
                    lastErrorCode: null,
                    lastErrorMessage: null,
                    acceptedRecipients: [],
                    rejectedRecipients: [],
                  },
                },
              ]
            : data.detailMessages,
        },
      });
    });
    await page.route("**/scheduled-sends/Dlv001/cancel", (route) => {
      sending = false;
      return route.fulfill({ json: { draftId: "DrfNew", state: "cancelled" } });
    });
    await page.route("**/commands", (route) => {
      sending = true;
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
        if (outcome === "none") return void (await page.evaluate(() => (window as unknown as { endWaits: () => void }).endWaits()));
        gate.outcome.resolve(outcome);
        await gate.answered.promise;
      },
    };
  };
  await page.locator(EDITOR).first().waitFor({ state: "attached" });
  return { page, room, hold, replies };
};
const newGate = () => ({
  reached: Promise.withResolvers<void>(),
  outcome: Promise.withResolvers<Outcome>(),
  answered: Promise.withResolvers<void>(),
});
type Mail = Awaited<ReturnType<typeof openMail>>;

/** A request can still be on its way through a route above; its page closing is no error of the next test. */
const close = async (page: Page) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.close();
};
const letter = (page: Page, id: string) => page.locator(`[data-letter="${id}"]`);
const reply = (page: Page, id: string) => letter(page, id).getByRole("button", { name: "Antworten", exact: true }).click();
const fromMenu = async (page: Page, id: string, name: string) => {
  await letter(page, id).getByRole("button", { name: "Nachrichtenaktionen" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
};
const replyAll = (page: Page) => fromMenu(page, MESSAGE.customer, "Allen antworten");
const written = (page: Page) =>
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
const shows = (page: Page, text: string) => page.locator(EDITOR).getByText(text, { exact: false }).first().waitFor({ timeout: 10_000 });
const editorHasFocus = (page: Page) =>
  waitInPage(page, "the caret in the reply", () =>
    Boolean(document.activeElement?.matches('.reply [data-mail-reply-box="mail"] .cm-content')),
  );
const changeIsOver = (page: Page) =>
  waitInPage(page, "the end of the change", () => !document.querySelector(".reply [data-mail-reply-box=mail][aria-busy=true]"));
/** The person the open reply names first, and how many more get it. */
const addressed = async (page: Page) =>
  (await page.locator(".reply .mail-target").first().innerText()).replace(/\s+/g, " ").trim().replace(/^An /, "");
const answers = (page: Page, name: string) => page.locator(".reply .mail-target strong").getByText(name, { exact: true }).waitFor();
/** Lets the box store at once what it would store when its own 700 ms are over: back online, it runs the same save. */
const storeNow = (page: Page) => page.evaluate(() => void window.dispatchEvent(new Event("online")));
const untilStored = async (page: Page, room: Room, body: string) => {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline && room.content()?.body !== body) {
    await storeNow(page);
    await Bun.sleep(50);
  }
  expect(room.content()?.body).toBe(body);
};
const stored = (room: Room) => {
  const draft = room.content();
  return draft && { to: draft.to.map(({ address }) => address), cc: draft.cc.map(({ address }) => address), body: draft.body };
};
const send = (page: Page) => page.locator(".reply").getByRole("button", { name: "Senden", exact: true }).click();
const startNote = async (page: Page) => {
  const box = page.locator(".reply");
  await box
    .getByRole("radio", { name: "Interne Notiz" })
    .or(box.getByRole("button", { name: "Interne Notiz", exact: true }))
    .first()
    .click();
  await page.locator(NOTE).waitFor();
};
/** The notice of the open reply that another one stands in this conversation. */
const notice = (page: Page) => page.locator(".reply .mail-inline-draft-notice:visible");
const openOther = (page: Page) => notice(page).getByRole("button", { name: "Vorhandenen Antwortentwurf öffnen" });
const switchFailed = (page: Page) => page.locator(".reply [data-mail-reply-switch-failed]");
const copies = (page: Page) => page.locator("[data-mail-reply-meanwhile]");

/** Answers a message, sends the reply, and presses Undo, whose answer waits. The next reply's empty editor stands then. */
const undoOnItsWay = async ({ page, room, hold }: Mail, sent: keyof typeof MESSAGE) => {
  await reply(page, MESSAGE[sent]);
  await editorHasFocus(page);
  await answers(page, sent === "customer" ? CUSTOMER.name : TEAM.name);
  await page.keyboard.type("Schon weg");
  await untilStored(page, room, "Schon weg");
  const next = page.waitForResponse("**/draft-seeds");
  await send(page);
  await next;
  await answers(page, TEAM.name);
  await editorHasFocus(page);
  const undo = hold("/scheduled-sends/Dlv001/cancel");
  await page.locator("[data-k2b-toast-container]").getByRole("button", { name: "Rückgängig" }).click();
  await undo.reached;
  return undo;
};
const toast = (page: Page, text: string) => page.locator("[data-k2b-toast-container]").getByText(text).first();

describe("an Undo whose answer comes while the person writes to somebody else", () => {
  for (const width of WIDTHS)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`leaves the open reply, its words and its caret alone at ${width} px: ${outcome}`, async () => {
        const mail = await openMail(width);
        const { page, room, replies } = mail;
        try {
          const undo = await undoOnItsWay(mail, "customer");
          await reply(page, MESSAGE.team);
          await editorHasFocus(page);
          await page.keyboard.type("Hallo zusammen, passt", { delay: 15 });
          for (let step = 0; step < "passt".length; step++) await page.keyboard.press("ArrowLeft");
          await undo.answer(outcome);
          if (outcome === "late") await openOther(page).waitFor();
          else await toast(page, outcome === "failed" ? "Mail antwortet gerade nicht." : "Mail hat nicht geantwortet.").waitFor();
          await page.keyboard.type("Montag ", { delay: 15 });
          await editorHasFocus(page);
          const words = "Hallo zusammen, Montag passt";
          expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: TEAM.name, text: words });
          await storeNow(page);
          // fixed wait: a save that stores these words in the other reply has asked for it by then
          await page.waitForTimeout(200);
          expect(replies.filter(({ to, body }) => to === CUSTOMER.address && body !== "" && body !== "Schon weg")).toEqual([]);
          expect(room.content()?.body).toBe("Schon weg");
          if (outcome === "late") {
            // Its text has room beside or above the way to the other reply, which one step back with the keyboard reaches.
            expect((await notice(page).locator("span").first().boundingBox())!.width).toBeGreaterThan(220);
            await page.keyboard.press("Shift+Tab");
            await waitInPage(page, "the focus on the way to the other reply", () =>
              Boolean(document.activeElement?.closest(".mail-inline-draft-notice")),
            );
            await page.keyboard.press("Enter");
            await shows(page, "Schon weg");
            await answers(page, CUSTOMER.name);
            expect(await written(page)).toBe("Schon weg");
            await copies(page).getByText(words).waitFor();
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const width of WIDTHS)
    test(`opens the returned reply with the caret in it when nobody writes, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await undo.answer("late");
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        expect(await notice(page).count()).toBe(0);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`leaves an internal note alone and offers the returned reply beside it, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await startNote(page);
        await page.keyboard.type("Nur für", { delay: 15 });
        await undo.answer("late");
        await openOther(page).waitFor();
        await page.keyboard.type(" uns", { delay: 15 });
        expect(await page.locator(NOTE).inputValue()).toBe("Nur für uns");
        expect(room.content()?.body).toBe("Schon weg");
        await openOther(page).click();
        await shows(page, "Schon weg");
        await answers(page, CUSTOMER.name);
      } finally {
        await close(page);
      }
    }, 60_000);

  test("a reply that is still being prepared for the chosen message stays that reply", async () => {
    const mail = await openMail(1440);
    const { page } = mail;
    try {
      const undo = await undoOnItsWay(mail, "team");
      const seed = mail.hold("/draft-seeds");
      await reply(page, MESSAGE.customer);
      await seed.reached;
      await undo.answer("late");
      await seed.answer("late");
      await openOther(page).waitFor();
      await answers(page, CUSTOMER.name);
      await page.keyboard.type("Guten Tag");
      expect(await written(page)).toBe("Guten Tag");
      await openOther(page).click();
      await shows(page, "Schon weg");
      await answers(page, TEAM.name);
      await copies(page).getByText("Guten Tag").waitFor();
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const width of WIDTHS)
    test(`Reply pressed right after Send answers the chosen message, not the one that Mail prepared, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await reply(page, MESSAGE.team);
        await editorHasFocus(page);
        await page.keyboard.type("Schon weg");
        await untilStored(page, room, "Schon weg");
        const seed = mail.hold("/draft-seeds");
        await send(page);
        await seed.reached;
        await reply(page, MESSAGE.customer);
        await seed.answer("late");
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        await page.keyboard.type("Guten Tag");
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: "Guten Tag" });
        expect(room.content()?.body).toBe("Schon weg");
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const outcome of ["failed", "none"] as const)
    test(`an Undo that does not work says so after the conversation was left: ${outcome}`, async () => {
      const mail = await openMail(1440);
      const { page } = mail;
      try {
        const undo = await undoOnItsWay(mail, "customer");
        await rowLink(page, "Lackfabrik Nordhaus").click();
        await letter(page, MESSAGE.customer).waitFor({ state: "detached" });
        await undo.answer(outcome);
        await toast(page, outcome === "failed" ? "Mail antwortet gerade nicht." : "Mail hat nicht geantwortet.").waitFor();
      } finally {
        await close(page);
      }
    }, 60_000);

  test("what was started comes back after the conversation was left and opened again", async () => {
    const mail = await openMail(1440);
    const { page } = mail;
    try {
      const undo = await undoOnItsWay(mail, "customer");
      await reply(page, MESSAGE.team);
      await page.keyboard.type("Hallo zusammen");
      await undo.answer("late");
      await openOther(page).waitFor();
      await rowLink(page, "Lackfabrik Nordhaus").click();
      await letter(page, MESSAGE.customer).waitFor({ state: "detached" });
      await page.goBack();
      await shows(page, "Schon weg");
      await answers(page, CUSTOMER.name);
      await copies(page).getByText("Hallo zusammen").waitFor();
    } finally {
      await close(page);
    }
  }, 60_000);
});

// Longer than the editor is high, with the caret in the middle of it.
const LONG = Array.from({ length: 24 }, (_, line) => `Zeile ${line + 1} der Antwort`).join("\n");
const withMark = (mark: string) => LONG.replace("Zeile 11", `Zeile 11${mark}`);

describe("a change between Reply and Reply all whose answer is on its way", () => {
  /** A long reply to the customer with the caret in its middle: stored already, or still held back by an earlier send. */
  const longReply = async (mail: Mail, kind: "stored" | "held back") => {
    const { page, room } = mail;
    if (kind === "held back") {
      await reply(page, MESSAGE.team);
      await editorHasFocus(page);
      await page.keyboard.type("Schon weg");
      await untilStored(page, room, "Schon weg");
      const next = page.waitForResponse("**/draft-seeds");
      await send(page);
      await next;
      await editorHasFocus(page);
    }
    await reply(page, MESSAGE.customer);
    await answers(page, CUSTOMER.name);
    await editorHasFocus(page);
    await page.keyboard.insertText(LONG);
    if (kind === "stored") await untilStored(page, room, LONG);
    for (let line = 24; line > 11; line--) await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    for (let step = 0; step < " der Antwort".length; step++) await page.keyboard.press("ArrowLeft");
  };
  const asked = { stored: "/drafts/DrfNew/intent", "held back": "/draft-seeds" } as const;

  for (const [width, kind] of [
    [390, "stored"],
    [1440, "stored"],
    [1440, "held back"],
  ] as const)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`Reply after Reply all goes to one person, with the caret at its place, at ${width} px: ${kind}, ${outcome}`, async () => {
        const mail = await openMail(width);
        const { page, room } = mail;
        try {
          await longReply(mail, kind);
          const change = mail.hold(asked[kind]);
          await replyAll(page);
          await change.reached;
          await reply(page, MESSAGE.customer);
          await change.answer(outcome);
          await changeIsOver(page);
          await editorHasFocus(page);
          await page.keyboard.type("X");
          expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: withMark("X") });
          if (kind === "stored") {
            await untilStored(page, room, withMark("X"));
            expect(stored(room)).toMatchObject({ to: [CUSTOMER.address], cc: [] });
            const sent = page.waitForRequest("**/commands");
            await send(page);
            expect((await sent).postDataJSON()).toMatchObject({ draftId: "DrfNew" });
            expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [], body: withMark("X") });
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const width of WIDTHS)
    test(`the last of three quick choices counts, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await longReply(mail, "stored");
        const first = mail.hold("/drafts/DrfNew/intent");
        await replyAll(page);
        await first.reached;
        await reply(page, MESSAGE.customer);
        await replyAll(page);
        await first.answer("late");
        await page.locator(".reply .mail-target").getByText("+1").waitFor();
        await changeIsOver(page);
        // The other order: the change back is on its way when Reply all is chosen again.
        const back = mail.hold("/drafts/DrfNew/intent");
        await reply(page, MESSAGE.customer);
        await back.reached;
        await replyAll(page);
        await back.answer("late");
        await changeIsOver(page);
        await editorHasFocus(page);
        await page.keyboard.type("X");
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: `${CUSTOMER.name} +1`, text: withMark("X") });
        await untilStored(page, room, withMark("X"));
        await send(page);
        expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [COPY.address], body: withMark("X") });
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`words of an internal note stay in the note while the reply below it changes, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await longReply(mail, "stored");
        const change = mail.hold("/drafts/DrfNew/intent");
        await replyAll(page);
        await change.reached;
        await startNote(page);
        await page.keyboard.type("Nur für", { delay: 15 });
        const changed = page.waitForResponse("**/drafts/DrfNew/intent");
        await change.answer("late");
        await changed;
        await changeIsOver(page);
        await page.keyboard.type(" uns", { delay: 15 });
        expect(await page.locator(NOTE).inputValue()).toBe("Nur für uns");
        expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [COPY.address], body: LONG });
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const [width, kind] of [
    [390, "stored"],
    [1440, "stored"],
    [390, "held back"],
  ] as const)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`Reply all takes no letters until it is decided, and none go elsewhere, at ${width} px: ${kind}, ${outcome}`, async () => {
        const mail = await openMail(width);
        const { page, room } = mail;
        try {
          await longReply(mail, kind);
          const change = mail.hold(asked[kind]);
          await replyAll(page);
          await change.reached;
          // "r" is the key for Reply elsewhere on the page.
          await page.keyboard.type("warte r", { delay: 15 });
          await page.keyboard.press("Enter");
          expect(await written(page)).toBe(LONG);
          await page.locator(".reply [data-mail-reply-box=mail][aria-busy=true]").waitFor();
          await change.answer(outcome);
          if (outcome === "late") await page.locator(".reply .mail-target").getByText("+1").waitFor();
          else await switchFailed(page).waitFor();
          await editorHasFocus(page);
          await page.keyboard.type("X");
          expect(await written(page)).toBe(withMark("X"));
          expect(await addressed(page)).toBe(outcome === "late" ? `${CUSTOMER.name} +1` : CUSTOMER.name);
          if (kind === "stored") {
            await untilStored(page, room, withMark("X"));
            expect(stored(room)?.cc).toEqual(outcome === "late" ? [COPY.address] : []);
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);
});
