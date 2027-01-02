import { expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import type { AiStoredMessage } from "../types";
import type { AiChatMessageDialogs } from "./message-actions";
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
  // The code that asks before a retry loads with the first press; loaded here, a press takes no longer than the others.
  await import("./retry-question");
  const refusals: string[] = [];
  const pressed: string[] = [];
  const held: Promise<void>[] = [];
  const host = (name: string) => async () => {
    pressed.push(name);
    await held.shift();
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
  const button = (label: string) => {
    // The quiet icon of the answer can have the same name; the button with words is the one of the notice.
    const found = [...dom.root.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  return {
    refusals,
    pressed,
    /** The next press waits for its answer until the returned function is called. */
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held.push(promise);
      return resolve;
    },
    disabled: (label: string) => button(label).disabled,
    press: async (label: string) => {
      button(label).click();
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

/** A step, and then no words: the notice offers "Answer again" beside Continue. */
const noAnswer: AiStoredMessage[] = [
  answer("", {
    message: { role: "assistant", content: [{ type: "tool_call", id: "read", name: "read_file", args: { path: "/a.csv" } }] },
    loopDoneReason: null,
  }),
  answer("", {
    id: "result",
    shortId: "Res001",
    seq: 3,
    message: { role: "tool_result", callId: "read", name: "read_file", result: "a", isError: false },
    loopDoneReason: null,
  }),
  answer("", { id: "empty", shortId: "Emp001", seq: 4, loopDoneReason: "stop" }),
];
for (const [name, history, labels] of [
  ["an interrupted answer", [question, answer("I check", { meta: interrupted })], ["Noch einmal versuchen", "Weiterarbeiten"]],
  ["a turn that ended without an answer", [question, ...noAnswer], ["Neu antworten", "Weiterarbeiten"]],
] as const)
  for (const [first, second] of [labels, [labels[1], labels[0]]] as const)
    domTest(`${name}: while "${first}" is on its way, "${second}" waits`, async () => {
      const view = await mount([...history], "de");
      try {
        const release = view.hold();
        view.refusals.push("offline");
        await view.press(first);
        expect(view.disabled(second)).toBe(true);
        await view.press(second);
        expect(view.pressed).toHaveLength(1);
        release();
        await settle();
        expect(view.alerts()).toHaveLength(1);
        expect(view.disabled(second)).toBe(false);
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

test("an edited message names the newest message from when the person agreed, also when the dialog came back for it", async () => {
  const { createAiUserMessageActions } = await import("./user-message");
  let newest = "answer";
  let asks = true;
  const sent: unknown[] = [];
  const dialogs: Parameters<AiChatMessageDialogs["editAndRetry"]>[0][] = [];
  const unused = () => {
    throw new Error("Not this dialog");
  };
  const edit = createAiUserMessageActions(
    question,
    {
      newestMessageId: () => newest,
      onRetryMessage: async (_, input) => void sent.push(input?.newestMessageId),
      messageDialogs: { editAndRetry: (input) => void dialogs.push(input), feedback: unused, messageInfo: unused, fork: unused },
    },
    "de",
    async (_, onAsk) => {
      if (asks) await onAsk?.();
      return true;
    },
  ).find(({ id }) => id === "edit")!;
  const words = { text: "Neu", leave: () => {} };

  // A message that arrived behind the open dialog is part of the question, so the person agreed to it.
  await edit.onSelect!();
  newest = "behind the dialog";
  await dialogs[0]!.send({}, words);
  expect(dialogs[1]?.draft).toEqual({ text: "Neu", send: true });
  newest = "after the question";
  await dialogs[1]!.send({}, words);
  expect(sent).toEqual(["behind the dialog"]);

  // A second try asks again and names what is the newest message then. Without a question the dialog stays.
  asks = false;
  await dialogs[1]!.send({}, words);
  expect(dialogs).toHaveLength(2);
  expect(sent).toEqual(["behind the dialog", "after the question"]);
});

domTest("the edit dialog says why the message was not sent again", async () => {
  const dom = createDomTestHarness();
  const { createAiUserMessageActions } = await import("./user-message");
  const reason = "In diesem Chat gibt es neuere Nachrichten.";
  const actions = createAiUserMessageActions(
    question,
    {
      onRetryMessage: async () => {
        throw new Error(reason);
      },
    },
    "de",
    async () => true,
  );
  try {
    actions.find(({ id }) => id === "edit")!.onSelect!();
    const send = () => [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Noch einmal versuchen");
    for (let n = 0; n < 100 && !send(); n++) await settle();
    send()!.click();
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(reason);
  } finally {
    dom.cleanup();
  }
});
