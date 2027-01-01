import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiDraftContentPart } from "@k2b/cloud/ai";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { AssistantApiError, assistantApi } from "../api/client";
import type { AssistantQueueEntry } from "./AssistantQueue";
import type { AssistantQueueHost } from "./AssistantQueueConnected";

const bootstrap = createDomTestHarness();
const { LocaleProvider, prompts } = await import("@k2b/ui");
const { default: AssistantQueueConnected } = await import("./AssistantQueueConnected");
bootstrap.cleanup();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
});

const own: AssistantQueueEntry = {
  id: "q1",
  text: "Und markiere die Buchungen über 300 €",
  origin: { kind: "person", id: "u1", name: "Lena Vogt" },
  state: "pending",
  authorIsViewer: true,
};
const automation: AssistantQueueEntry = {
  id: "q2",
  text: "Briefing für Montag",
  origin: { kind: "automation", id: "a1", name: "Morgen-Briefing" },
  state: "pending",
  authorIsViewer: false,
};
const content: AiDraftContentPart[] = [{ type: "text", text: own.text }];
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
/** What Cloud says about the entry when the removal itself got no clear answer. */
const receiptOf = (answer: { state: "sending" | "submitted" | "failed"; error?: string | null } | null) =>
  spyOn(assistantApi, "queuedMessageSendReceipt").mockResolvedValue((answer && { id: "q1", turnId: null, ...answer }) as never);

/** The queue as the chat mounts it, with a host that records what the queue asks of the chat. */
const mount = (options: { draft?: boolean; content?: AiDraftContentPart[]; locale?: "de" | "en"; draftRefused?: string | null } = {}) => {
  const dom = createDomTestHarness();
  cleanup.push(dom.cleanup);
  const calls: string[] = [];
  const fieldContents: (readonly AiDraftContentPart[])[] = [];
  const drafts: { id: string; parts: readonly AiDraftContentPart[] | null }[] = [];
  const [entries, setEntries] = createSignal<readonly AssistantQueueEntry[]>([own, automation]);
  const [sendingId, setSendingId] = createSignal<string | null>(null);
  const [failedIds, setFailedIds] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const host: AssistantQueueHost = {
    conversationId: () => "chat01",
    content: (id) => (id === own.id ? (options.content ?? content) : undefined),
    reload: async () => {
      calls.push("reload");
    },
    generation: () => 0,
    hasDraft: () => options.draft ?? false,
    saveDraft: async (id, parts) => {
      drafts.push({ id, parts });
      return options.draftRefused === undefined ? { revision: 7 } : null;
    },
    draftRefusal: () => options.draftRefused ?? null,
    putIntoField: (id, parts) => {
      calls.push(`field:${id}:${parts.map((part) => (part.type === "text" ? part.text : "")).join("")}`);
      fieldContents.push(parts);
    },
    fail: (message) => calls.push(`fail:${message}`),
    sendingId,
    setSendingId,
    failedIds,
    setFailedIds,
    busy,
    setBusy,
  };
  cleanup.push(
    render(
      () => (
        <LocaleProvider locale={options.locale ?? "de"}>
          <AssistantQueueConnected host={host} entries={entries()} layout="line" />
        </LocaleProvider>
      ),
      dom.root,
    ),
  );
  const button = (id: string, name: string) =>
    dom.root.querySelector<HTMLButtonElement>(`[data-entry="${id}"] button[aria-label="${name}"]`)!;
  return { host, dom, calls, fieldContents, drafts, button, sendingId, failedIds, busy, setEntries };
};

test("Send now holds the ring until Cloud answers, then reads the queue again", async () => {
  let answer: (value: { id: string; state: "submitted"; turnId: string }) => void = () => {};
  const send = spyOn(assistantApi, "sendQueuedMessageNow").mockImplementation(
    () => new Promise((resolve) => (answer = resolve as typeof answer)) as never,
  );
  cleanup.push(() => send.mockRestore());
  const { button, sendingId, calls, dom } = mount();
  button("q2", "Jetzt senden").click();
  expect(send).toHaveBeenCalledWith("chat01", "q2");
  expect(sendingId()).toBe("q2");
  expect(dom.root.querySelector('[data-entry="q2"] [role="status"]')).not.toBeNull();
  answer({ id: "q2", state: "submitted", turnId: "t1" });
  await flush();
  expect(sendingId()).toBeNull();
  expect(calls).toEqual(["reload"]);
});

test("a lost answer asks for the receipt; an entry Cloud did not send offers Send again", async () => {
  const send = spyOn(assistantApi, "sendQueuedMessageNow").mockRejectedValue(new Error("network"));
  const receipt = spyOn(assistantApi, "queuedMessageSendReceipt").mockResolvedValue({ id: "q1", state: "failed", turnId: null } as never);
  cleanup.push(
    () => send.mockRestore(),
    () => receipt.mockRestore(),
  );
  const { button, failedIds } = mount();
  button("q1", "Jetzt senden").click();
  await flush();
  expect(receipt).toHaveBeenCalledWith("chat01", "q1");
  expect([...failedIds()]).toEqual(["q1"]);
  expect(button("q1", "Erneut senden")).not.toBeNull();
});

test("Remove takes an entry out for everyone's entries and reads the queue again; a failure is reported", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage")
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new AssistantApiError("Nicht erlaubt.", "FORBIDDEN"));
  const receipt = receiptOf({ state: "failed", error: null });
  cleanup.push(
    () => cancel.mockRestore(),
    () => receipt.mockRestore(),
  );
  const { button, calls, busy } = mount();
  button("q2", "Entfernen").click();
  await flush();
  expect(cancel).toHaveBeenCalledWith("chat01", "q2", undefined);
  expect(calls).toEqual(["reload"]);
  button("q2", "Entfernen").click();
  await flush();
  expect(calls).toEqual(["reload", "reload", "fail:Nicht erlaubt."]);
  expect(busy()).toBe(false);
});

test("Edit moves one's own entry into the field, and asks first when the field holds a draft", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(undefined);
  const confirm = spyOn(prompts, "confirm").mockResolvedValue(false);
  cleanup.push(
    () => cancel.mockRestore(),
    () => confirm.mockRestore(),
  );
  const withDraft = mount({ draft: true });
  withDraft.button("q1", "Bearbeiten").click();
  await flush();
  // Declined: the entry stays queued and the draft stays.
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
  expect(withDraft.calls).toEqual([]);

  const empty = mount();
  empty.button("q1", "Bearbeiten").click();
  await flush();
  expect(cancel).toHaveBeenCalledWith("chat01", "q1", { draftRevision: 7 });
  expect(empty.calls).toEqual([`field:chat01:${own.text}`, "reload"]);
});

test("Edit returns to its original chat and preserves edits made during removal", async () => {
  const request = Promise.withResolvers<void>();
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockReturnValue(request.promise);
  cleanup.push(() => cancel.mockRestore());
  const { host, button } = mount();
  const put = spyOn(host, "putIntoField");
  button("q1", "Bearbeiten").click();
  host.conversationId = () => "chat02";
  host.generation = () => 1;
  request.resolve();
  await flush();
  expect(put).toHaveBeenCalledWith("chat01", content, true);
});

// Cloud drops the text with the entry, so after a lost answer only its receipt says where the text is. The list on the
// page never decides: here it stays as it was, as after a failed read.
for (const [reason, error] of [
  ["without an answer", new TypeError("Failed to fetch")],
  ["with a gateway's 503", new Error("Failed to remove queued message")],
] as const)
  test(`Edit keeps the text in exactly one place when the removal ends ${reason}`, async () => {
    const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockRejectedValue(error);
    cleanup.push(() => cancel.mockRestore());
    for (const [answer, calls] of [
      [{ state: "failed", error: "cancelled" }, [`field:chat01:${own.text}`, "reload"]],
      [null, [`field:chat01:${own.text}`, "reload"]],
      [{ state: "failed", error: null }, ["reload", "fail:Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt."]],
      [{ state: "submitted" }, ["reload", "fail:Diese Nachricht wurde schon gesendet."]],
      [{ state: "sending" }, ["reload", "fail:Diese Nachricht wurde schon gesendet."]],
    ] as const) {
      const receipt = receiptOf(answer);
      const queue = mount();
      queue.button("q1", "Bearbeiten").click();
      await flush();
      expect(receipt).toHaveBeenCalledWith("chat01", "q1");
      expect(queue.calls).toEqual([...calls]);
      // The draft took the message before the removal; if the message did not leave the queue, the draft gets back its own.
      const inField = calls[0].startsWith("field:");
      expect(queue.drafts.map(({ parts }) => parts)).toEqual(inField ? [content] : [content, null]);
      expect(queue.busy()).toBe(false);
      receipt.mockRestore();
    }
  });

// Cloud drops the files of an entry with it, so the draft must hold them before the entry goes.
for (const [locale, edit, refused, words] of [
  [
    "de",
    "Bearbeiten",
    "Die Datei „beleg.pdf“ wurde inzwischen geändert oder gelöscht.",
    "Die Datei „beleg.pdf“ wurde inzwischen geändert oder gelöscht. Die Nachricht ist noch vorgemerkt.",
  ],
  [
    "en",
    "Edit",
    "The file “beleg.pdf” was changed or deleted in the meantime.",
    "The file “beleg.pdf” was changed or deleted in the meantime. The message is still queued.",
  ],
  ["de", "Bearbeiten", null, "Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt."],
] as const)
  for (const mine of [true, false])
    test(`Edit leaves ${mine ? "one's own" : "a program's"} message in the queue if the draft refuses it (${locale}, ${refused ? "file" : "other"})`, async () => {
      const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(undefined);
      cleanup.push(() => cancel.mockRestore());
      const withFile: AiDraftContentPart[] = [
        { type: "text", text: own.text },
        { type: "file", path: "beleg.pdf", mediaType: "application/pdf", size: 6, version: 1 },
      ];
      const queue = mount({ content: withFile, locale, draftRefused: refused });
      if (!mine) queue.setEntries([{ ...own, ...automation, id: own.id, state: "failed", error: "sender_key_ended" }]);
      queue.button("q1", edit).click();
      await flush();
      expect(queue.drafts).toEqual([{ id: "chat01", parts: withFile }]);
      expect(cancel).not.toHaveBeenCalled();
      expect(queue.fieldContents).toEqual([]);
      expect(queue.calls).toEqual([`fail:${words}`]);
      expect(queue.busy()).toBe(false);
    });

for (const [what, code, reason] of [
  ["a file", "draft_file_changed", "Die Datei „beleg.pdf“ wurde inzwischen geändert oder gelöscht."],
  ["another window", "draft_changed", "Der Entwurf wurde in einem anderen Fenster geändert."],
] as const)
  test(`Edit leaves the entry in the queue if ${what} changed after the draft was saved, and the field keeps its own`, async () => {
    const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockRejectedValue(new AssistantApiError(reason, code));
    const receipt = receiptOf({ state: "failed", error: null });
    cleanup.push(
      () => cancel.mockRestore(),
      () => receipt.mockRestore(),
    );
    const { button, calls, drafts, busy } = mount();
    button("q1", "Bearbeiten").click();
    await flush();
    expect(cancel).toHaveBeenCalledWith("chat01", "q1", { draftRevision: 7 });
    expect(calls).toEqual(["reload", `fail:${reason} Die Nachricht ist noch vorgemerkt.`]);
    expect(drafts.map(({ parts }) => parts)).toEqual([content, null]);
    expect(busy()).toBe(false);
  });

test("Edit removes the entry only after the draft has it", async () => {
  const saved = Promise.withResolvers<{ revision: number }>();
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(undefined);
  cleanup.push(() => cancel.mockRestore());
  const { host, button, calls } = mount();
  host.saveDraft = () => saved.promise;
  button("q1", "Bearbeiten").click();
  await flush();
  expect(cancel).not.toHaveBeenCalled();
  saved.resolve({ revision: 7 });
  await flush();
  expect(cancel).toHaveBeenCalledWith("chat01", "q1", { draftRevision: 7 });
  expect(calls).toEqual([`field:chat01:${own.text}`, "reload"]);
});

test("Edit puts the text into the field and says so while Cloud answers nothing at all", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockRejectedValue(new TypeError("Failed to fetch"));
  const receipt = spyOn(assistantApi, "queuedMessageSendReceipt").mockRejectedValue(new TypeError("Failed to fetch"));
  cleanup.push(
    () => cancel.mockRestore(),
    () => receipt.mockRestore(),
  );
  const { button, calls } = mount();
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual([
    `field:chat01:${own.text}`,
    "reload",
    "fail:Cloud hat nicht geantwortet. Der Text steht wieder im Feld, die Nachricht ist vielleicht noch vorgemerkt.",
  ]);
});

test("Edit asks about its own chat when another one opened before the lost answer", async () => {
  const request = Promise.withResolvers<void>();
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockReturnValue(request.promise);
  const receipt = receiptOf({ state: "failed", error: null });
  cleanup.push(
    () => cancel.mockRestore(),
    () => receipt.mockRestore(),
  );
  const { host, button } = mount();
  const put = spyOn(host, "putIntoField");
  button("q1", "Bearbeiten").click();
  // The queue of the other chat does not list the entry, which is still queued in its own.
  host.conversationId = () => "chat02";
  host.content = () => undefined;
  request.reject(new TypeError("Failed to fetch"));
  await flush();
  expect(receipt).toHaveBeenCalledWith("chat01", "q1");
  expect(put).not.toHaveBeenCalled();
});

test("Edit keeps words that came into the field while its question was open", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(undefined);
  const { host, button } = mount({ draft: true });
  const confirm = spyOn(prompts, "confirm").mockImplementation(async () => {
    host.generation = () => 1;
    return true;
  });
  cleanup.push(
    () => cancel.mockRestore(),
    () => confirm.mockRestore(),
  );
  const put = spyOn(host, "putIntoField");
  button("q1", "Bearbeiten").click();
  await flush();
  expect(put).toHaveBeenCalledWith("chat01", content, true);
});

test("Edit returns checked quotes together with the person's words to the composer", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(undefined);
  cleanup.push(() => cancel.mockRestore());
  const quoted: AiDraftContentPart[] = [
    { type: "quote", messageId: "Ans001", from: "assistant", text: "Der offene Betrag ist 300 €." },
    { type: "text", text: own.text },
  ];
  const { button, fieldContents, calls } = mount({ content: quoted });
  button("q1", "Bearbeiten").click();
  await flush();
  expect(cancel).toHaveBeenCalledWith("chat01", "q1", { draftRevision: 7 });
  expect(fieldContents).toEqual([quoted]);
  expect(calls).toEqual([`field:chat01:${own.text}`, "reload"]);
});
