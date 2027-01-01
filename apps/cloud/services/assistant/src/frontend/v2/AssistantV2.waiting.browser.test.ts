import { describe, expect, test } from "bun:test";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { FIXTURE_QUEUE, layoutProblems, open, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

const TEXTS = {
  de: {
    stopped: "Cloud konnte diese Antwort nicht fertigstellen, zum Beispiel wegen eines Updates.",
    again: "Noch einmal versuchen",
    queueWaiting: "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst.",
    fileChanged: "Die Datei „beleg.pdf“ wurde inzwischen geändert oder gelöscht.",
    staysQueued: "Die Nachricht ist noch vorgemerkt.",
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
    queueWaiting: "Other messages are waiting in this chat. Send or remove them first.",
    fileChanged: "The file “beleg.pdf” was changed or deleted in the meantime.",
    staysQueued: "The message is still queued.",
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

          let removed = 0;
          await page.route(`**/queue/${refusedQueue[0]!.id}*`, (route) => {
            removed += route.request().method() === "DELETE" ? 1 : 0;
            return route.fulfill({ json: { ...refusedQueue[0], state: "failed" } });
          });
          // a file of the message has changed: it stays in the queue, and the person reads which file it is
          await page.route("**/draft", (route) =>
            route.fulfill({ status: 400, json: { message: t.fileChanged, code: "draft_file_changed" } }),
          );
          await queue.getByRole("button", { name: t.edit }).first().click();
          await page.getByText(`${t.fileChanged} ${t.staysQueued}`).waitFor();
          expect(removed).toBe(0);
          await settled(page);
          await shoot(page, `${locale}-${view.name}-file-changed`);
          expect(await layoutProblems(page)).toEqual([]);
          expect(await queue.getByRole("button", { name: t.edit }).count()).toBe(3);
          expect(errors.filter((error) => !error.includes("400"))).toEqual([]);
          errors.length = 0;
          await page.unroute("**/draft");
          await page.route("**/queue", (route) => route.fulfill({ json: refusedQueue.slice(1) }));
          // editing takes the program's message out of the queue and puts its words into the person's own field
          await queue.getByRole("button", { name: t.edit }).first().click();
          await page.waitForFunction(
            (text) => document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value === text,
            "Neue Belege vom Scanner einsortieren",
          );
          expect(removed).toBe(1);
          expect(errors).toEqual([]);
          expect(unanswered).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    });
  }
