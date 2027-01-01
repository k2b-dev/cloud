import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../packages/ui/test/browser";
import { INTENT_ANSWER } from "./mail-draft-room.test-fixture";
import {
  addressed,
  answers,
  COPY,
  CUSTOMER,
  changeIsOver,
  close,
  copies,
  editorHasFocus,
  endWaits,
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
  switchFailed,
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

// Longer than the editor is high, with the caret in the middle of it.
const LONG = Array.from({ length: 24 }, (_, line) => `Zeile ${line + 1} der Antwort`).join("\n");
const withMark = (mark: string) => LONG.replace("Zeile 11", `Zeile 11${mark}`);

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
    test(`a live document that was replaced keeps its text until Mail answers again, at ${width} px`, async () => {
      const mail = await openMail(width, { mode: "shared" });
      const { page, room } = mail;
      try {
        await longReply(mail, "shared");
        await replacedByTheServer(mail);
        const answers = await mail.silence("**/drafts/DrfNew");
        await endWaits(page);
        await switchFailed(page).getByText("Mail hat nicht geantwortet.").waitFor();
        await page.keyboard.type("warte r", { delay: 15 });
        await nothingEnded(page);
        answers();
        await page.locator(".reply .mail-target").getByText("+1").waitFor();
        await switchFailed(page).waitFor({ state: "detached" });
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

  test("the open reply follows a change whose answer got lost", async () => {
    const mail = await openMail(1440);
    const { page, room } = mail;
    try {
      await longReply(mail, "stored");
      const change = room.hold(INTENT_ANSWER);
      await replyAll(page);
      await change.reached;
      await endWaits(page);
      await page.locator(".reply .mail-target").getByText("+1").waitFor();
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
