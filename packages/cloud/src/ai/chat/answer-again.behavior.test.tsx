import { expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import type { AiStoredMessage } from "../types";
import { truncatedAnswer } from "./stop-notice.test-fixture";

const domTest = isServer ? test.skip : test;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const question: AiStoredMessage = {
  ...truncatedAnswer,
  id: "question",
  shortId: "Qst001",
  seq: 1,
  message: { role: "user", content: ["Check my version."] },
  stopReason: null,
  usage: null,
  loopDoneReason: null,
  meta: {},
};
const answer = (text: string, more: Partial<AiStoredMessage>): AiStoredMessage => ({
  ...truncatedAnswer,
  seq: 2,
  message: { role: "assistant", content: text ? [{ type: "text", text }] : [] },
  stopReason: null,
  loopDoneReason: "error",
  ...more,
});

const mount = async (messages: AiStoredMessage[], locale: string) => {
  const dom = createDomTestHarness();
  const { Chat, LocaleProvider } = await import("@k2b/ui");
  const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");
  const refusals: string[] = [];
  const pressed: string[] = [];
  const host = (name: string) => async () => {
    pressed.push(name);
    const refusal = refusals.shift();
    if (refusal) throw new Error(refusal);
  };
  const Timeline = () => {
    const timeline = createAiChatTimeline({ messages: () => messages, activeTurn: () => null });
    return <Chat.Timeline items={timeline()} />;
  };
  const dispose = render(
    () => (
      <LocaleProvider locale={locale}>
        <AiChatActionsProvider actions={{ onRetryMessage: host("retry"), onContinueTurn: host("continue") }}>
          <Timeline />
        </AiChatActionsProvider>
      </LocaleProvider>
    ),
    dom.root,
  );
  return {
    refusals,
    pressed,
    press: async (label: string) => {
      // The quiet icon of the answer can have the same name; the button with words is the one of the notice.
      const button = [...dom.root.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
      if (!button) throw new Error(`No button "${label}"`);
      button.click();
      await settle();
    },
    alerts: () => [...dom.root.querySelectorAll('[role="alert"]')].map((node) => node.textContent),
    cleanup: () => {
      dispose();
      dom.cleanup();
    },
  };
};

const interrupted = { turnError: { code: "interrupted" as const } };
for (const [name, history, labels] of [
  ["an interrupted answer", [question, answer("I check", { meta: interrupted })], { en: "Try again", de: "Noch einmal versuchen" }],
  ["a question without an answer", [{ ...question, meta: interrupted }], { en: "Try again", de: "Noch einmal versuchen" }],
  [
    "an answer that the person stopped",
    [question, answer("I check", { loopDoneReason: "aborted" })],
    { en: "Answer again", de: "Neu antworten" },
  ],
] as const)
  for (const [locale, reason] of [
    ["en", "Other messages are waiting in this chat. Send or remove them first."],
    ["de", "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst."],
  ] as const)
    domTest(`${name} says at its button why it was not answered again (${locale})`, async () => {
      const view = await mount([...history], locale);
      try {
        expect(view.alerts()).toEqual([]);
        view.refusals.push(reason);
        await view.press(labels[locale]);
        expect(view.alerts()).toEqual([reason]);
        // The next press starts without the old reason.
        await view.press(labels[locale]);
        expect(view.alerts()).toEqual([]);
        expect(view.pressed).toEqual(["retry", "retry"]);
      } finally {
        view.cleanup();
      }
    });

const notSent = "Die Anfrage konnte nicht gesendet werden. Bitte erneut versuchen.";
const waiting = "In diesem Chat warten noch andere Nachrichten. Sende oder entferne sie zuerst.";
const again = { label: "Noch einmal versuchen", refusal: waiting, shown: waiting };
const goOn = { label: "Weiterarbeiten", refusal: "offline", shown: notSent };
for (const [name, presses] of [
  ["Continue, then Try again", [goOn, again]],
  ["Try again, then Continue", [again, goOn]],
] as const)
  domTest(`the notice shows only why the newest press did not work: ${name}`, async () => {
    const view = await mount([question, answer("I check", { meta: interrupted })], "de");
    try {
      for (const press of presses) {
        view.refusals.push(press.refusal);
        await view.press(press.label);
        expect(view.alerts()).toEqual([press.shown]);
      }
      // A press that works takes the reason of the other button away too.
      await view.press(presses[0].label);
      expect(view.alerts()).toEqual([]);
    } finally {
      view.cleanup();
    }
  });

domTest("Continue after an interrupted answer says at its button that it was not sent", async () => {
  const view = await mount([question, answer("I check", { meta: interrupted })], "de");
  try {
    view.refusals.push("offline");
    await view.press("Weiterarbeiten");
    expect(view.pressed).toEqual(["continue"]);
    expect(view.alerts()).toEqual([notSent]);
  } finally {
    view.cleanup();
  }
});
