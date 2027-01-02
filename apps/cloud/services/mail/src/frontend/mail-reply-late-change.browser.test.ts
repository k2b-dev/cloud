import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled, waitInPage } from "../../../../../../packages/ui/test/browser";
import { DRAFT_BODY } from "../lib/draft-document";
import { INTENT_ANSWER } from "./mail-draft-room.test-fixture";
import {
  addressed,
  answers,
  COPY,
  CUSTOMER,
  changeIsOver,
  close,
  copies,
  EDITOR,
  editorHasFocus,
  endWaits,
  forward,
  type Mail,
  MESSAGE,
  mailWithLateAnswers,
  NOTE,
  notice,
  pressUndo,
  reply,
  replyAll,
  send,
  sentReply,
  shows,
  startNote,
  stored,
  storeNow,
  switchFailed,
  TEAM,
  untilStored,
  WIDTHS,
  written,
} from "./mail-reply-late.test-fixture";
import { mailV2Suite } from "./mail-v2-suite.test-fixture";

/**
 * Mail's server answers a change between Reply, Reply all and Forward late, with an error or not at all (#7716). A reply
 * goes to the people who were chosen last: on the screen, in the stored draft, and when it is sent.
 */
const { open, errorsOf } = mailV2Suite();
const openMail = mailWithLateAnswers(open);
/** The reply takes no letters and says why: the server has changed it, and the person has to choose who gets it. */
const recipientsOpen = (page: Page) => page.locator(".reply .mail-reply-box-status-text").getByText("Empfänger noch offen").waitFor();

// Longer than the editor is high, with the caret in the middle of it.
const LONG = Array.from({ length: 24 }, (_, line) => `Zeile ${line + 1} der Antwort`).join("\n");
const withMark = (mark: string) => LONG.replace("Zeile 11", `Zeile 11${mark}`);

const ADDED = "buchhaltung@beispiel.example";
const field = (page: Page) => page.locator(".reply .mail-reply-frame-to input");
const fieldHasFocus = (page: Page) =>
  waitInPage(page, "the caret in the field for recipients", () =>
    Boolean(document.activeElement?.matches(".reply .mail-reply-frame-to input")),
  );
/** Somebody in an open field for recipients. Their tooltip holds the same text, so the text alone can find two. */
const recipient = (page: Page, { name, address }: { name?: string; address: string }) =>
  page.locator(".reply").getByRole("button", { name: `${name ? `${name} <${address}>` : address} bearbeiten`, exact: true });
/** Discard stands in the bar of a wide reply, and in its menu on a phone. */
const discard = async (page: Page, width: number) => {
  const box = page.locator(".reply");
  if (width > 390) return box.getByRole("button", { name: "Antwort verwerfen", exact: true });
  await box.getByRole("button", { name: "Mehr", exact: true }).click();
  return page.getByRole("menuitem", { name: "Antwort verwerfen", exact: true });
};
const discardIsOff = async (page: Page, width: number) => {
  const off = await (await discard(page, width)).isDisabled();
  if (width <= 390) await page.keyboard.press("Escape");
  return off;
};
const pressDiscard = async (page: Page, width: number) => (await discard(page, width)).click();
const untilAddressed = async (page: Page, room: Mail["room"], expected: { to: string[]; cc: string[] }) => {
  const people = () => ({ to: stored(room)?.to, cc: stored(room)?.cc });
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline && !Bun.deepEquals(people(), expected)) {
    await storeNow(page);
    await Bun.sleep(50);
  }
  expect(people()).toEqual(expected);
};

describe("a change between Reply and Reply all whose answer is on its way", () => {
  /** A long reply to the customer with the caret in its middle: stored already, or still held back by an earlier send. */
  const longReply = async (mail: Mail, kind: keyof typeof asked) => {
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
    if (kind !== "held back") await untilStored(page, room, LONG);
    for (let line = 24; line > 11; line--) await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    for (let step = 0; step < " der Antwort".length; step++) await page.keyboard.press("ArrowLeft");
  };
  const asked = { stored: "/drafts/DrfNew/intent", shared: "/drafts/DrfNew/intent", "held back": "/draft-seeds" } as const;
  const modeOf = (kind: keyof typeof asked) => ({ mode: kind === "shared" ? "shared" : "lock" }) as const;

  for (const [width, kind] of [
    [390, "stored"],
    [1440, "stored"],
    [1440, "shared"],
    [1440, "held back"],
  ] as const)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`Reply after Reply all goes to one person, with the caret at its place, at ${width} px: ${kind}, ${outcome}`, async () => {
        const mail = await openMail(width, modeOf(kind));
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
          if (kind !== "held back") {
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
    [390, "shared"],
    [1440, "shared"],
    [390, "held back"],
  ] as const)
    for (const outcome of ["late", "failed", "none"] as const)
      test(`Reply all takes no letters until it is decided, and none go elsewhere, at ${width} px: ${kind}, ${outcome}`, async () => {
        const mail = await openMail(width, modeOf(kind));
        const { page, room } = mail;
        try {
          await longReply(mail, kind);
          const height = () => page.locator(".reply").evaluate((element) => element.getBoundingClientRect().height);
          await page.locator(".reply .mail-quote-card-remove:enabled").waitFor();
          const before = await height();
          const change = mail.hold(asked[kind]);
          await replyAll(page);
          await change.reached;
          // "r" is the key for Reply elsewhere on the page.
          await page.keyboard.type("warte r", { delay: 15 });
          await page.keyboard.press("Enter");
          expect(await written(page)).toBe(LONG);
          await page.locator(".reply [data-mail-reply-box=mail][aria-busy=true]").waitFor();
          const reason = page.locator(".reply .mail-reply-box-status-text");
          expect(await reason.innerText()).toBe("Antwort wird geändert …");
          expect((await reason.boundingBox())!.width).toBeGreaterThan(100);
          // The messages below the reply stay where they are.
          expect(await height()).toBe(before);
          await change.answer(outcome);
          if (outcome === "late") await page.locator(".reply .mail-target").getByText("+1").waitFor();
          else await switchFailed(page).waitFor();
          await editorHasFocus(page);
          await page.keyboard.type("X");
          expect(await written(page)).toBe(withMark("X"));
          expect(await addressed(page)).toBe(outcome === "late" ? `${CUSTOMER.name} +1` : CUSTOMER.name);
          if (kind !== "held back") {
            await untilStored(page, room, withMark("X"));
            expect(stored(room)?.cc).toEqual(outcome === "late" ? [COPY.address] : []);
          }
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const width of WIDTHS)
    for (const last of ["Reply all", "Reply after Reply all failed"] as const)
      test(`${last} counts although somebody else writes in the draft meanwhile, at ${width} px`, async () => {
        const mail = await openMail(width, { mode: "shared" });
        const { page, room } = mail;
        const held = () => mail.hold("/drafts/DrfNew/intent");
        try {
          await longReply(mail, "shared");
          const all = held();
          await replyAll(page);
          await all.reached;
          let change = all;
          if (last !== "Reply all") {
            // The server may still carry the failed change out, so Mail asks for it once more before the way back.
            const again = held();
            change = held();
            await reply(page, MESSAGE.customer);
            await all.answer("failed");
            await again.answer("late");
            await change.reached;
          }
          room.write((live) => live.getText(DRAFT_BODY).insert(LONG.length, "\nVon Jonas"));
          const refused = page.waitForResponse((response) => response.url().endsWith("/drafts/DrfNew/intent") && response.status() === 409);
          await change.answer("late");
          await refused;
          await changeIsOver(page);
          await editorHasFocus(page);
          await page.keyboard.type("X");
          const words = `${withMark("X")}\nVon Jonas`;
          const everybody = last === "Reply all";
          expect({ to: await addressed(page), text: await written(page), failed: await switchFailed(page).count() }).toEqual({
            to: everybody ? `${CUSTOMER.name} +1` : CUSTOMER.name,
            text: words,
            failed: 0,
          });
          await untilStored(page, room, words);
          expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: everybody ? [COPY.address] : [], body: words });
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const width of WIDTHS)
    test(`Reply all chosen while the live document of the reply is still opening counts, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        const opening = room.hold("GET /document");
        await reply(page, MESSAGE.customer);
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        await page.keyboard.type("Nur an dich");
        await opening.reached;
        await replyAll(page);
        opening.release();
        await page.locator(".reply .mail-target").getByText("+1").waitFor();
        await changeIsOver(page);
        await editorHasFocus(page);
        await page.keyboard.type("!");
        await untilStored(page, room, "Nur an dich!");
        expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [COPY.address], body: "Nur an dich!" });
        expect(await switchFailed(page).count()).toBe(0);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const [width, kind] of [
    [390, "stored"],
    [1440, "stored"],
    [1440, "shared"],
    [390, "empty"],
    [1440, "empty"],
  ] as const)
    test(`half an address goes along into the changed reply, at ${width} px: ${kind}`, async () => {
      const mail = await openMail(width, { mode: kind === "shared" ? "shared" : "lock" });
      const { page, room } = mail;
      const copy = page.getByRole("combobox", { name: "Cc-Empfänger" });
      try {
        await reply(page, MESSAGE.customer);
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        if (kind !== "empty") {
          await page.keyboard.type("Nur an dich");
          await untilStored(page, room, "Nur an dich");
        }
        await page.locator(".reply .mail-target").click();
        await page.locator(".reply").getByRole("button", { name: "Cc", exact: true }).click();
        await copy.click();
        await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
        await replyAll(page);
        await recipient(page, COPY).waitFor();
        await changeIsOver(page);
        await waitInPage(page, "the caret in the field for copies", () =>
          Boolean(document.activeElement?.matches('.reply [aria-label="Cc-Empfänger"]')),
        );
        expect(await copy.inputValue()).toBe(ADDED.slice(0, 8));
        await page.keyboard.type(ADDED.slice(8), { delay: 15 });
        await page.keyboard.press("Enter");
        await recipient(page, { address: ADDED }).waitFor();
        if (kind !== "empty") await untilAddressed(page, room, { to: [CUSTOMER.address], cc: [COPY.address, ADDED] });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    for (const [name, press, intent, folded] of [
      ["Reply", reply, "reply", false],
      ["Reply, with the recipients folded in,", reply, "reply", true],
      ["Forward", forward, "forward", false],
    ] as const)
      test(`${name} on another message keeps half an address until it is discarded, at ${width} px`, async () => {
        const { page } = await openMail(width);
        try {
          await reply(page, MESSAGE.team);
          await answers(page, TEAM.name);
          await editorHasFocus(page);
          expect(await discardIsOff(page, width)).toBe(true);
          await page.locator(".reply .mail-target").click();
          await field(page).click();
          await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
          if (folded) {
            await page.locator(".reply").getByRole("button", { name: "Adressfelder einklappen" }).click();
            await field(page).waitFor({ state: "hidden" });
          }
          await press(page, MESSAGE.customer);
          await switchFailed(page).getByText("bezieht sich auf eine andere Nachricht").waitFor();
          expect(await field(page).inputValue()).toBe(ADDED.slice(0, 8));

          expect(await discardIsOff(page, width)).toBe(false);
          await pressDiscard(page, width);
          const question = page.getByRole("dialog").filter({ hasText: "Was du geschrieben hast, geht verloren." });
          const empty = page.waitForResponse("**/draft-seeds");
          await question.getByRole("button", { name: "Entwurf verwerfen", exact: true }).click();
          await empty;
          await page.locator(EDITOR).first().waitFor({ state: "attached" });
          await switchFailed(page).waitFor({ state: "detached" });
          expect(await field(page).inputValue()).toBe("");

          const opened = page.waitForRequest("**/draft-seeds");
          await press(page, MESSAGE.customer);
          expect((await opened).postDataJSON().origin.input).toMatchObject({ intent, sourceMessageId: MESSAGE.customer });
          if (intent === "forward")
            await page.locator("[data-mail-compose-window] .cm-content").getByText("Weitergeleitete Nachricht").first().waitFor();
          else {
            await answers(page, CUSTOMER.name);
            expect(await field(page).inputValue()).toBe("");
          }
          expect(await switchFailed(page).count()).toBe(0);
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  test("a forward with half an address leaves the forwarded text out of the reply it becomes", async () => {
    const { page } = await openMail(1440);
    const choose = async (name: string) => {
      await page.locator(".reply").getByRole("button", { name: "Mehr", exact: true }).click();
      await page.getByRole("menuitemradio", { name, exact: true }).click();
    };
    try {
      await reply(page, MESSAGE.customer);
      await answers(page, CUSTOMER.name);
      await editorHasFocus(page);
      await choose("Weiterleiten");
      await shows(page, "Weitergeleitete Nachricht");
      await changeIsOver(page);
      await field(page).click();
      await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
      await choose("Antworten");
      // The fields stay open for the half address, so the person stands in the field.
      await recipient(page, CUSTOMER).waitFor();
      await changeIsOver(page);
      expect({ text: await written(page), field: await field(page).inputValue() }).toEqual({ text: "", field: ADDED.slice(0, 8) });
    } finally {
      await close(page);
    }
  }, 60_000);

  test("the caret stays in the text although a field holds half an address", async () => {
    const mail = await openMail(1440, { mode: "shared" });
    const { page, room } = mail;
    try {
      await reply(page, MESSAGE.customer);
      await answers(page, CUSTOMER.name);
      await editorHasFocus(page);
      await page.keyboard.type("Nur an dich");
      await untilStored(page, room, "Nur an dich");
      await page.locator(".reply .mail-target").click();
      await field(page).click();
      await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
      await page.locator(EDITOR).first().click();
      await page.keyboard.press("ControlOrMeta+End");
      await replyAll(page);
      await recipient(page, COPY).waitFor();
      await changeIsOver(page);
      await editorHasFocus(page);
      await page.keyboard.type("!");
      expect({ text: await written(page), field: await field(page).inputValue() }).toEqual({
        text: "Nur an dich!",
        field: ADDED.slice(0, 8),
      });
    } finally {
      await close(page);
    }
  }, 60_000);

  /** The live document of the reply ends, as it does on the server: the open editor has heard of it then. */
  const replacedByTheServer = async (mail: Mail) => {
    const { page, room } = mail;
    const change = room.hold(INTENT_ANSWER);
    await replyAll(page);
    await change.reached;
    await room.replaced;
    await settled(page);
    return change;
  };
  const nothingEnded = async (page: Page) => {
    expect(await written(page)).toBe(LONG);
    await editorHasFocus(page);
    expect(await notice(page).count()).toBe(0);
    expect(await page.locator(".reply [data-mail-draft-hint]").count()).toBe(0);
  };

  for (const width of WIDTHS)
    test(`a live document that the change replaces ends unnoticed, with the caret at its place, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        await longReply(mail, "shared");
        const change = await replacedByTheServer(mail);
        await page.keyboard.type("warte r", { delay: 15 });
        await nothingEnded(page);
        change.release();
        await page.locator(".reply .mail-target").getByText("+1").waitFor();
        await changeIsOver(page);
        await editorHasFocus(page);
        await page.keyboard.type("X");
        expect(await written(page)).toBe(withMark("X"));
        await untilStored(page, room, withMark("X"));
        expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [COPY.address], body: withMark("X") });
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`a live document that was replaced keeps its text until the person chooses, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        await longReply(mail, "shared");
        const change = await replacedByTheServer(mail);
        await endWaits(page);
        await switchFailed(page).getByText("Mail hat nicht geantwortet.").waitFor();
        change.release();
        await recipientsOpen(page);
        await page.keyboard.type("warte r", { delay: 15 });
        await nothingEnded(page);
        await switchFailed(page).getByRole("button", { name: "Erneut versuchen" }).click();
        await page.locator(".reply .mail-target").getByText("+1").waitFor();
        await changeIsOver(page);
        expect(await switchFailed(page).count()).toBe(0);
        await editorHasFocus(page);
        await page.keyboard.type("X");
        expect(await written(page)).toBe(withMark("X"));
        await untilStored(page, room, withMark("X"));
        expect(stored(room)?.cc).toEqual([COPY.address]);
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const [width, mode] of [
    [390, "lock"],
    [1440, "lock"],
    [390, "shared"],
    [1440, "shared"],
  ] as const)
    test(`the open text stays and goes on when Mail answers nothing at all, at ${width} px: ${mode}`, async () => {
      const mail = await openMail(width, { mode });
      const { page, room } = mail;
      try {
        await longReply(mail, "stored");
        const change = mail.hold("/drafts/DrfNew/intent");
        await replyAll(page);
        await change.reached;
        const again = await mail.silence("**/drafts/DrfNew");
        await endWaits(page);
        await switchFailed(page).getByText("Mail hat nicht geantwortet.").waitFor();
        await editorHasFocus(page);
        await page.keyboard.type("X");
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: withMark("X") });
        // What was written since stays too when the draft could be read at last.
        again();
        await untilStored(page, room, withMark("X"));
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: withMark("X") });
        await editorHasFocus(page);
        expect(stored(room)?.cc).toEqual([]);
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);

  test("Reply all chosen again takes over a change whose answer got lost", async () => {
    const mail = await openMail(1440);
    const { page, room } = mail;
    try {
      await longReply(mail, "stored");
      const change = room.hold(INTENT_ANSWER);
      await replyAll(page);
      await change.reached;
      await endWaits(page);
      await switchFailed(page).getByText("Mail hat nicht geantwortet.").waitFor();
      change.release();
      await replyAll(page);
      await page.locator(".reply .mail-target").getByText("+1").waitFor();
      await changeIsOver(page);
      expect(await switchFailed(page).count()).toBe(0);
      await editorHasFocus(page);
      await page.keyboard.type("X");
      await untilStored(page, room, withMark("X"));
      expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [COPY.address], body: withMark("X") });
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const [width, outcome] of [
    [390, "late"],
    [1440, "late"],
    [1440, "failed"],
    [1440, "none"],
  ] as const)
    test(`a reply that Undo brings back takes letters at once, and hears nothing of the change, at ${width} px: ${outcome}`, async () => {
      const mail = await openMail(width);
      const { page, room } = mail;
      try {
        await sentReply(mail, "customer");
        await reply(page, MESSAGE.customer);
        await answers(page, CUSTOMER.name);
        await editorHasFocus(page);
        await page.keyboard.type("Noch etwas");
        const change = mail.hold("/draft-seeds");
        await replyAll(page);
        await change.reached;
        const undo = await pressUndo(mail);
        await undo.answer("late");
        await shows(page, "Schon weg");
        await editorHasFocus(page);
        await page.keyboard.press("End");
        await page.keyboard.type("!");
        expect(await written(page)).toBe("Schon weg!");
        await change.answer(outcome);
        await page.keyboard.type("!");
        await untilStored(page, room, "Schon weg!!");
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: "Schon weg!!" });
        expect(await switchFailed(page).count()).toBe(0);
        await copies(page).getByText("Noch etwas").waitFor();
        expect(errorsOf.get(page)).toEqual([]);
      } finally {
        await close(page);
      }
    }, 60_000);
});

describe("a change whose answer did not come within ten seconds", () => {
  /**
   * "Nur an dich" is stored for the customer. Reply all was chosen, and nobody knows what became of it. With `readsWait`,
   * whoever reads the draft after that gets an answer only once the change has come through.
   */
  const replyAllGotLost = async (mail: Mail, { readsWait = false } = {}) => {
    const { page, room } = mail;
    await reply(page, MESSAGE.customer);
    await answers(page, CUSTOMER.name);
    await editorHasFocus(page);
    await page.keyboard.type("Nur an dich");
    await untilStored(page, room, "Nur an dich");
    const change = mail.hold("/drafts/DrfNew/intent");
    await replyAll(page);
    await change.reached;
    const read = readsWait ? await mail.silence("**/drafts/DrfNew") : () => undefined;
    await endWaits(page);
    await switchFailed(page).getByText("Mail hat nicht geantwortet.").waitFor();
    return { ...change, read };
  };
  /** The server answers the lost request now. In a shared draft the open editor has heard of the new document then. */
  const comesThrough = async ({ page, room }: Mail, change: Awaited<ReturnType<typeof replyAllGotLost>>, mode: "lock" | "shared") => {
    const answer = page.waitForResponse("**/drafts/DrfNew/intent");
    await change.answer("late");
    expect((await answer).status()).toBe(200);
    expect(stored(room)?.cc).toEqual([COPY.address]);
    change.read();
    if (mode === "lock") return;
    await recipientsOpen(page);
    // One message says what happened. The text has no second one about its document.
    expect(await page.locator(".reply [data-mail-draft-hint]").count()).toBe(0);
  };
  const PRESSES = {
    "at the message": (page: Page) => reply(page, MESSAGE.customer),
    "in the reply's own menu": async (page: Page) => {
      await page.locator(".reply").getByRole("button", { name: "Mehr", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Antworten", exact: true }).click();
    },
  };

  for (const [width, mode, press] of [
    [390, "lock", "at the message"],
    [1440, "lock", "in the reply's own menu"],
    [390, "shared", "at the message"],
    [1440, "shared", "at the message"],
    [1440, "shared", "in the reply's own menu"],
  ] as const)
    for (const order of ["before", "after"] as const)
      test(`Reply, chosen ${press}, counts although the server carries Reply all out ${order} it, at ${width} px: ${mode}`, async () => {
        const mail = await openMail(width, { mode });
        const { page, room } = mail;
        try {
          const change = await replyAllGotLost(mail);
          if (order === "before") await comesThrough(mail, change, mode);
          await PRESSES[press](page);
          await changeIsOver(page);
          expect(await switchFailed(page).count()).toBe(0);
          if (order === "after") {
            const refused = page.waitForResponse("**/drafts/DrfNew/intent");
            await change.answer("late");
            expect((await refused).status()).toBe(409);
          }
          await editorHasFocus(page);
          await page.keyboard.type(" allein");
          const words = "Nur an dich allein";
          expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: words });
          await untilStored(page, room, words);
          expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [], body: words });
          const sent = page.waitForResponse("**/commands");
          await send(page);
          expect((await sent).status()).toBe(200);
          expect(stored(room)).toEqual({ to: [CUSTOMER.address], cc: [], body: words });
          expect(errorsOf.get(page)).toEqual([]);
        } finally {
          await close(page);
        }
      }, 60_000);

  for (const mode of ["lock", "shared"] as const)
    test(`Send never goes to people whom the screen does not show: ${mode}`, async () => {
      const mail = await openMail(1440, { mode });
      const { page } = mail;
      try {
        const change = await replyAllGotLost(mail);
        await comesThrough(mail, change, mode);
        expect(await addressed(page)).toBe(CUSTOMER.name);
        const button = page.locator(".reply").getByRole("button", { name: "Senden", exact: true });
        if (mode === "shared") expect(await button.isDisabled()).toBe(true);
        else {
          const refused = page.waitForResponse("**/commands");
          await button.click();
          expect((await refused).status()).toBe(409);
        }
        expect({ to: await addressed(page), text: await written(page) }).toEqual({ to: CUSTOMER.name, text: "Nur an dich" });
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`an address that somebody types stays in its field, with the caret, at ${width} px`, async () => {
      const mail = await openMail(width);
      const { page } = mail;
      try {
        const change = await replyAllGotLost(mail, { readsWait: true });
        await page.locator(".reply .mail-target").click();
        await field(page).click();
        await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
        await comesThrough(mail, change, "lock");
        await page.keyboard.type(ADDED.slice(8), { delay: 15 });
        await fieldHasFocus(page);
        expect(await field(page).inputValue()).toBe(ADDED);
        await page.keyboard.press("Enter");
        await recipient(page, { address: ADDED }).waitFor();
        await fieldHasFocus(page);
        expect(await written(page)).toBe("Nur an dich");
        // The next save hears that the draft is another one by now. The notice says so, and nothing here goes away.
        await storeNow(page);
        await notice(page).first().waitFor();
        await fieldHasFocus(page);
        await recipient(page, { address: ADDED }).waitFor();
        // That notice is the only one, also after a choice that the changed draft does not allow.
        const notices = async () => ({ draft: await notice(page).count(), change: await switchFailed(page).count() });
        expect(await notices()).toEqual({ draft: 1, change: 0 });
        await reply(page, MESSAGE.customer);
        await changeIsOver(page);
        expect(await notices()).toEqual({ draft: 1, change: 0 });
      } finally {
        await close(page);
      }
    }, 60_000);

  test("letters typed in a shared draft after that rule the lost change out", async () => {
    const mail = await openMail(1440, { mode: "shared" });
    const { page, room } = mail;
    try {
      const change = await replyAllGotLost(mail);
      await page.keyboard.type(" und gleich");
      const words = "Nur an dich und gleich";
      await untilStored(page, room, words);
      const refused = page.waitForResponse("**/drafts/DrfNew/intent");
      await change.answer("late");
      expect((await refused).status()).toBe(409);
      await editorHasFocus(page);
      await page.keyboard.type("!");
      await untilStored(page, room, `${words}!`);
      expect(await addressed(page)).toBe(CUSTOMER.name);
      expect(stored(room)?.cc).toEqual([]);
      expect(await page.locator(".reply [data-mail-draft-hint]").count()).toBe(0);
    } finally {
      await close(page);
    }
  }, 60_000);

  for (const width of WIDTHS)
    test(`half an address stays in its field when the live document is replaced, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        const change = await replyAllGotLost(mail);
        await page.locator(".reply .mail-target").click();
        await field(page).click();
        await page.keyboard.type(ADDED.slice(0, 8), { delay: 15 });
        await comesThrough(mail, change, "shared");
        await page.keyboard.type("r", { delay: 15 });
        await fieldHasFocus(page);
        expect(await field(page).inputValue()).toBe(ADDED.slice(0, 8));
        expect(await written(page)).toBe("Nur an dich");
        // The changed reply takes over with the half address, and the person finishes it there.
        await switchFailed(page).getByRole("button", { name: "Erneut versuchen" }).click();
        await recipient(page, COPY).waitFor();
        await changeIsOver(page);
        await fieldHasFocus(page);
        expect(await field(page).inputValue()).toBe(ADDED.slice(0, 8));
        await page.keyboard.type(ADDED.slice(8), { delay: 15 });
        await page.keyboard.press("Enter");
        await untilAddressed(page, room, { to: [CUSTOMER.address, ADDED], cc: [COPY.address] });
        expect(stored(room)?.body).toBe("Nur an dich");
        expect(await written(page)).toBe("Nur an dich");
      } finally {
        await close(page);
      }
    }, 60_000);

  for (const width of WIDTHS)
    test(`a recipient that somebody changes goes along when the live document is replaced, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        const change = await replyAllGotLost(mail);
        await page.locator(".reply .mail-target").click();
        await recipient(page, CUSTOMER).click();
        await fieldHasFocus(page);
        // A whole address, not confirmed yet: leaving the field must not change a reply that takes nothing now.
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type(ADDED, { delay: 15 });
        await comesThrough(mail, change, "shared");
        await switchFailed(page).getByRole("button", { name: "Erneut versuchen" }).click();
        await recipient(page, COPY).waitFor();
        await changeIsOver(page);
        await fieldHasFocus(page);
        expect(await field(page).inputValue()).toBe(ADDED);
        await page.keyboard.press("Enter");
        await untilAddressed(page, room, { to: [ADDED], cc: [COPY.address] });
      } finally {
        await close(page);
      }
    }, 60_000);
});
