import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiConversation } from "@k2b/cloud/ai";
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
/** What Cloud answers to "Edit": the draft that the entry moved into. */
const moved: AiConversation["draft"] = { content: [{ type: "text", text: own.text }], revision: 8, updatedAt: null };
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
/** What Cloud says about the entry when the removal itself got no clear answer. */
const receiptOf = (answer: { state: "sending" | "submitted" | "failed"; error?: string | null } | null) =>
  spyOn(assistantApi, "queuedMessageSendReceipt").mockResolvedValue((answer && { id: "q1", turnId: null, ...answer }) as never);

/** The queue as the chat mounts it, with a host that records what the queue asks of the chat. */
const mount = (options: { draft?: boolean; locale?: "de" | "en"; closed?: boolean } = {}) => {
  const dom = createDomTestHarness();
  cleanup.push(dom.cleanup);
  const calls: string[] = [];
  const [entries, setEntries] = createSignal<readonly AssistantQueueEntry[]>([own, automation]);
  const [sendingId, setSendingId] = createSignal<string | null>(null);
  const [failedIds, setFailedIds] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const host: AssistantQueueHost = {
    conversationId: () => "chat01",
    reload: async () => {
      calls.push("reload");
    },
    generation: () => 0,
    hasDraft: () => options.draft ?? false,
    moveIntoField: async (id, generation, take) => {
      if (options.closed) return null;
      const result = await take(7);
      calls.push(`move:${id}:${generation}:${result.state}:${("draft" in result && result.draft?.revision) || "-"}`);
      return result;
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
  return { host, dom, calls, button, sendingId, failedIds, busy, setEntries };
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
    .mockResolvedValueOnce(null)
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

test("Edit lets Cloud move the entry into the draft, and asks first when the field holds a draft", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(moved);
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
  expect(empty.calls).toEqual(["move:chat01:0:removed:8", "reload"]);
});

// The entry is either in the queue or in the draft. After a lost answer the receipt says which; the list on the page
// never decides: here it stays as it was, as after a failed read.
for (const [reason, error] of [
  ["without an answer", new TypeError("Failed to fetch")],
  ["with a gateway's 503", new Error("Failed to remove queued message")],
] as const)
  test(`Edit asks for the receipt when the move ends ${reason}`, async () => {
    const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockRejectedValue(error);
    cleanup.push(() => cancel.mockRestore());
    for (const [answer, state, words] of [
      [{ state: "failed", error: "cancelled" }, "removed", null],
      [null, "removed", null],
      [{ state: "failed", error: null }, "queued", "Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt."],
      [{ state: "submitted" }, "sent", "Diese Nachricht wurde schon gesendet."],
      [{ state: "sending" }, "sent", "Diese Nachricht wurde schon gesendet."],
    ] as const) {
      const receipt = receiptOf(answer);
      const queue = mount();
      queue.button("q1", "Bearbeiten").click();
      await flush();
      expect(receipt).toHaveBeenCalledWith("chat01", "q1");
      expect(queue.calls).toEqual([`move:chat01:0:${state}:-`, "reload", ...(words ? [`fail:${words}`] : [])]);
      expect(queue.busy()).toBe(false);
      receipt.mockRestore();
    }
  });

test("Edit leaves the entry alone while the field cannot take anything", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(moved);
  cleanup.push(() => cancel.mockRestore());
  const { button, calls, busy } = mount({ closed: true });
  button("q1", "Bearbeiten").click();
  await flush();
  expect(cancel).not.toHaveBeenCalled();
  expect(calls).toEqual(["fail:Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt."]);
  expect(busy()).toBe(false);
});

for (const [what, code, locale, edit, reason, stays] of [
  [
    "a file",
    "draft_file_changed",
    "de",
    "Bearbeiten",
    "Die Datei „beleg.pdf“ wurde inzwischen geändert oder gelöscht.",
    "Die Nachricht ist noch vorgemerkt.",
  ],
  [
    "a file",
    "draft_file_changed",
    "en",
    "Edit",
    "The file “beleg.pdf” was changed or deleted in the meantime.",
    "The message is still queued.",
  ],
  [
    "the draft",
    "draft_changed",
    "de",
    "Bearbeiten",
    "Der Entwurf wurde in einem anderen Fenster geändert.",
    "Die Nachricht ist noch vorgemerkt.",
  ],
] as const)
  for (const mine of [true, false])
    test(`Edit leaves ${mine ? "one's own" : "a program's"} message in the queue if ${what} changed (${locale})`, async () => {
      const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockRejectedValue(new AssistantApiError(reason, code));
      const receipt = receiptOf({ state: "failed", error: null });
      cleanup.push(
        () => cancel.mockRestore(),
        () => receipt.mockRestore(),
      );
      const queue = mount({ locale });
      if (!mine) queue.setEntries([{ ...own, ...automation, id: own.id, state: "failed", error: "sender_key_ended" }]);
      queue.button("q1", edit).click();
      await flush();
      expect(cancel).toHaveBeenCalledWith("chat01", "q1", { draftRevision: 7 });
      expect(queue.calls).toEqual(["move:chat01:0:queued:-", "reload", `fail:${reason} ${stays}`]);
      expect(queue.busy()).toBe(false);
    });

test("Edit says where the message can be while Cloud answers nothing at all", async () => {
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
    "move:chat01:0:unknown:-",
    "reload",
    "fail:Cloud hat nicht geantwortet, deshalb weiß diese Seite nicht, wo die Nachricht jetzt ist. Lade die Seite neu, sobald Cloud wieder antwortet.",
  ]);
});

test("Edit asks about its own chat when another one opened before the lost answer", async () => {
  const request = Promise.withResolvers<null>();
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockReturnValue(request.promise);
  const receipt = receiptOf({ state: "failed", error: null });
  cleanup.push(
    () => cancel.mockRestore(),
    () => receipt.mockRestore(),
  );
  const { host, button, calls } = mount();
  button("q1", "Bearbeiten").click();
  // The queue of the other chat does not list the entry, which is still queued in its own.
  host.conversationId = () => "chat02";
  request.reject(new TypeError("Failed to fetch"));
  await flush();
  expect(receipt).toHaveBeenCalledWith("chat01", "q1");
  expect(calls[0]).toBe("move:chat01:0:queued:-");
});

test("Edit tells the field what it held before the question, so later words stay", async () => {
  const cancel = spyOn(assistantApi, "cancelQueuedMessage").mockResolvedValue(moved);
  const { host, button, calls } = mount({ draft: true });
  const confirm = spyOn(prompts, "confirm").mockImplementation(async () => {
    host.generation = () => 1;
    return true;
  });
  cleanup.push(
    () => cancel.mockRestore(),
    () => confirm.mockRestore(),
  );
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual(["move:chat01:0:removed:8", "reload"]);
});
