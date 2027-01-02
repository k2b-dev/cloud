import { describe, expect, test } from "bun:test";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { FIXTURE_QUEUE, layoutProblems, open, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

const TEXTS = {
  de: {
    stopped: "Cloud konnte diese Antwort nicht fertigstellen, zum Beispiel wegen eines Updates.",
    again: "Noch einmal versuchen",
    chatChanged: "In diesem Chat gibt es neuere Nachrichten. Sie bleiben, und diese Nachricht wurde nicht neu beantwortet.",
    editAgain: "Bearbeiten und neu senden",
    sendEdited: "Neu senden",
    queueWaiting: "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst.",
    fileGone: "Der Text steht wieder im Feld, aber ohne Dateien, die geändert oder gelöscht wurden: beleg.pdf",
    unknown: "Cloud hat nicht geantwortet. Die Nachricht ist noch vorgemerkt oder steht wieder in deinem Entwurf.",
    queue: "Vorgemerkte Nachrichten",
    keyEnded:
      "Nicht gesendet: Der API Key, mit dem sie gesendet wurde, ist abgelaufen oder widerrufen. Bearbeite sie, um sie selbst zu senden.",
    blocked:
      "Nicht gesendet: Dein Konto durfte Cloud nicht nutzen, als diese Nachricht an der Reihe war. Bearbeite sie, um sie erneut zu senden.",
    edit: "Bearbeiten",
    remove: "Entfernen",
    send: "Jetzt senden",
    resend: "Erneut senden",
  },
  en: {
    stopped: "Cloud could not finish this answer, for example because of an update.",
    again: "Try again",
    chatChanged: "This chat has newer messages. They stay, and this message was not answered again.",
    editAgain: "Edit and try again",
    sendEdited: "Send again",
    queueWaiting: "Other messages are waiting in this chat. Send or remove them first.",
    fileGone: "The text is back in the field without files that were changed or deleted: beleg.pdf",
    unknown: "Cloud did not answer. The message is either still queued or back in your draft.",
    queue: "Queued messages",
    keyEnded: "Not sent: the API key it was sent with has ended. Edit it to send it yourself.",
    blocked: "Not sent: your account could not use Cloud when it was this message’s turn. Edit it to send it again.",
    edit: "Edit",
    remove: "Remove",
    send: "Send now",
    resend: "Send again",
  },
} as const;

const queued = (n: number, text: string, more: object = {}) => ({
  ...FIXTURE_QUEUE[0]!,
  id: `5b0c1c52-4a0f-4f3e-9a51-6f1d2c3b4a0${n}`,
  text,
  content: [{ type: "text", text }],
  ...more,
});
/** A program's message whose API key ended, the person's own from when they could not use Cloud, and one that waits. */
const refusedQueue = [
  queued(1, "Neue Belege vom Scanner einsortieren", {
    origin: { kind: "automation", id: "a1", name: "Scanner" },
    authorIsViewer: false,
    state: "failed",
    error: "sender_key_ended",
  }),
  queued(3, "Und schick mir die Summe je Kostenstelle als Tabelle.", { state: "failed", error: "sender_blocked" }),
  queued(4, "Danach bitte die Belege ablegen."),
];

for (const locale of ["de", "en"] as const)
  for (const view of [wide, phone]) {
    const t = TEXTS[locale];
    describe(`${locale} ${view.name}`, () => {
      test("an interrupted answer says why, is answered again only after a click, and shows there why Cloud refused", async () => {
        const { context, page, errors, posted, unanswered } = await open(view, "/app/assistant", {
          locale,
          interrupted: true,
        });
        try {
          await page.getByText(t.stopped).waitFor();
          // what was written before stays
          await page.getByText("Gern, hier ist der Entwurf:").waitFor();
          const again = page.getByRole("button", { name: t.again, exact: true });
          await again.waitFor();
          await settled(page);
          await shoot(page, `${locale}-${view.name}-answer-stopped`);
          expect(await layoutProblems(page)).toEqual([]);
          const retries = () => posted.filter((call) => call.path.endsWith("/retry"));
          expect(retries()).toEqual([]);
          await page.route("**/messages/*/retry", (route) => {
            posted.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
            return route.fulfill({ status: 409, json: { message: t.queueWaiting, code: "queue_waiting" } });
          });
          await again.click();
          // the message before the answer goes out again, once
          await until(() => retries().length > 0);
          expect(retries().map((call) => call.path)).toEqual([`/api/ai/conversations/${FIXTURE_OPEN_ID}/messages/m3/retry`]);
          // the reason stands in the notice with the button, once on the page, and the button can be pressed again
          const reason = page.locator(".ai-turn__notice [role=alert]");
          await reason.waitFor();
          expect(await reason.textContent()).toBe(t.queueWaiting);
          expect(await page.getByText(t.queueWaiting).count()).toBe(1);
          await again.waitFor();
          expect(await again.isEnabled()).toBe(true);
          await settled(page);
          await shoot(page, `${locale}-${view.name}-try-again-refused`);
          expect(await layoutProblems(page)).toEqual([]);
          // the edit dialog keeps what the person wrote and says why Cloud refused it
          await page.route("**/messages/*/retry", (route) =>
            route.fulfill({ status: 409, json: { message: t.chatChanged, code: "chat_changed" } }),
          );
          await page.getByRole("button", { name: t.editAgain, exact: true }).last().click();
          const dialog = page.getByRole("dialog", { name: t.editAgain });
          await dialog.getByRole("textbox").fill("Nur für Mai");
          await dialog.getByRole("button", { name: t.sendEdited, exact: true }).click();
          await dialog.getByText(t.chatChanged).waitFor();
          expect(await dialog.getByRole("textbox").inputValue()).toBe("Nur für Mai");
          await settled(page);
          await shoot(page, `${locale}-${view.name}-edit-refused`);
          expect(await layoutProblems(page)).toEqual([]);
          expect(errors.filter((error) => !error.includes("409"))).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

      test("a message whose sender may not go on shows the reason and is edited or removed", async () => {
        const { context, page, errors, unanswered } = await open(view, "/app/assistant", {
          locale,
          busy: true,
          queue: refusedQueue,
        });
        try {
          const queue = page.getByRole("region", { name: t.queue });
          await queue.waitFor();
          // closed, the head already says that something was not sent
          expect(await queue.locator(".gq-head .gq-sign").getAttribute("title")).toBe(t.keyEnded);
          await queue.locator(".gq-head").click();
          expect(await queue.locator(".gq-reason").allTextContents()).toEqual([t.keyEnded, t.blocked]);
          // the same sender cannot send it, so only the message that waits offers "send"
          expect(await queue.getByRole("button", { name: t.send }).count()).toBe(1);
          expect(await queue.getByRole("button", { name: t.resend }).count()).toBe(0);
          expect(await queue.getByRole("button", { name: t.edit }).count()).toBe(3);
          expect(await queue.getByRole("button", { name: t.remove }).count()).toBe(3);
          // the reason is read whole, also on a phone
          for (const reason of await queue.locator(".gq-reason").all())
            expect(
              await reason.evaluate(
                (element) => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
              ),
            ).toBe(true);
          await settled(page);
          await shoot(page, `${locale}-${view.name}-queue-refused`);
          expect(await layoutProblems(page)).toEqual([]);

          // Cloud moves the message into the draft in one step. Without any answer the page says where it can be.
          const moves: string[] = [];
          let lost = true;
          await page.route(`**/queue/${refusedQueue[0]!.id}/**`, (route) => {
            if (lost) return route.abort();
            moves.push(`${route.request().method()} ${new URL(route.request().url()).pathname.split("/").at(-1)}`);
            const { content } = refusedQueue[0]!;
            return route.fulfill({ json: { draft: { content, revision: 9, updatedAt: null }, content, missingFiles: ["beleg.pdf"] } });
          });
          await queue.getByRole("button", { name: t.edit }).first().click();
          await page.getByText(t.unknown).waitFor();
          await settled(page);
          await shoot(page, `${locale}-${view.name}-edit-unknown`);
          expect(await layoutProblems(page)).toEqual([]);
          expect(await queue.getByRole("button", { name: t.edit }).count()).toBe(3);
          lost = false;
          errors.length = 0;
          await page.route("**/queue", (route) => route.fulfill({ json: refusedQueue.slice(1) }));
          // editing takes the program's message out of the queue and puts its words into the person's own field
          await queue.getByRole("button", { name: t.edit }).first().click();
          await page.waitForFunction(
            (text) => document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value === text,
            "Neue Belege vom Scanner einsortieren",
          );
          // a file of the message no longer exists: the person reads which one
          await page.getByText(t.fileGone).waitFor();
          expect(moves).toEqual(["POST take-back"]);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    });
  }
