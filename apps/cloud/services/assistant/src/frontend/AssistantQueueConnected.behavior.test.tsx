import { afterEach, expect, spyOn, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { AssistantApiError, assistantApi } from "../api/client";
import type { AssistantQueueEntry } from "./AssistantQueue";
import type { AssistantQueueHost } from "./AssistantQueueConnected";

const bootstrap = createDomTestHarness();
const { LocaleProvider } = await import("@k2b/ui");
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
  mayEdit: true,
  maySend: true,
  mayRemove: true,
};
const automation: AssistantQueueEntry = {
  id: "q2",
  text: "Briefing für Montag",
  origin: { kind: "automation", id: "a1", name: "Morgen-Briefing" },
  state: "pending",
  authorIsViewer: false,
  mayEdit: false,
  maySend: true,
  mayRemove: true,
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
/** What Cloud says about the entry when the removal itself got no clear answer. */
const receiptOf = (answer: { state: "sending" | "submitted" | "failed"; error?: string | null } | null) =>
  spyOn(assistantApi, "queuedMessageSendReceipt").mockResolvedValue((answer && { id: "q1", turnId: null, ...answer }) as never);

/** The queue as the chat mounts it, with a host that records what the queue asks of the chat. */
const mount = (options: { takeBack?: () => ReturnType<AssistantQueueHost["takeBack"]> } = {}) => {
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
    takeBack: async (chat, id) => {
      calls.push(`take back:${chat}:${id}`);
      return options.takeBack ? options.takeBack() : { missingFiles: [] };
    },
    readDraft: async (chat) => {
      calls.push(`read:${chat}`);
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
        <LocaleProvider locale="de">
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

test("sending a message with a file of a former Project again says in the chat why it cannot go and what helps", async () => {
  const send = spyOn(assistantApi, "sendQueuedMessageNow").mockResolvedValue({
    id: "q1",
    state: "failed",
    turnId: null,
    error: "project_file_gone",
  } as never);
  cleanup.push(() => send.mockRestore());
  const { button, calls, setEntries } = mount();
  setEntries([{ ...own, state: "failed", error: "project_file_gone" }]);
  button("q1", "Erneut senden").click();
  await flush();
  expect(calls).toEqual([
    "reload",
    "fail:Nicht gesendet: Sie nennt eine Datei aus einem Projekt, und Projekte gibt es nicht mehr. Bearbeite die Nachricht und sende sie erneut.",
  ]);
});

test("Edit puts a message with a file of a former Project into the field and says that the file is gone", async () => {
  const { button, calls, setEntries } = mount();
  setEntries([{ ...own, state: "failed", error: "project_file_gone" }]);
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual([
    "take back:chat01:q1",
    "reload",
    "fail:Nicht gesendet: Sie nennt eine Datei aus einem Projekt, und Projekte gibt es nicht mehr. Bearbeite die Nachricht und sende sie erneut.",
  ]);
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
  expect(cancel).toHaveBeenCalledWith("chat01", "q2");
  expect(calls).toEqual(["reload"]);
  button("q2", "Entfernen").click();
  await flush();
  expect(calls).toEqual(["reload", "reload", "fail:Nicht erlaubt."]);
  expect(busy()).toBe(false);
});

test("Edit moves one's own entry back into the draft in one step, without a question", async () => {
  const { button, calls } = mount();
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual(["take back:chat01:q1", "reload"]);
});

test("Edit takes back what a program wrote when that program may not go on", async () => {
  const { button, calls, setEntries } = mount();
  setEntries([{ ...own, ...automation, id: own.id, mayEdit: true, state: "failed", error: "sender_key_ended" }]);
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual(["take back:chat01:q1", "reload"]);
});

test("Edit leaves the entry in the queue when the text in the field could not be saved first", async () => {
  const { button, calls, busy } = mount({ takeBack: async () => null });
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual(["take back:chat01:q1"]);
  expect(busy()).toBe(false);
});

test("Edit names the files that were changed or deleted", async () => {
  const { button, calls } = mount({ takeBack: async () => ({ missingFiles: ["angebot.pdf", "foto.png"] }) });
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual([
    "take back:chat01:q1",
    "reload",
    "fail:Der Text steht wieder im Feld, aber ohne Dateien, die geändert oder gelöscht wurden: angebot.pdf, foto.png",
  ]);
});

// The text moves together with the entry, so after a lost answer it stands either in the queue or in the stored draft. The
// page reads both again, and the receipt says what became of the entry.
for (const [reason, error] of [
  ["without an answer", new TypeError("Failed to fetch")],
  ["with a gateway's 503", new Error("Failed to take the message back")],
] as const)
  test(`Edit reads the stored draft and the queue again when it ends ${reason}`, async () => {
    const lost = ["take back:chat01:q1", "read:chat01", "reload"];
    for (const [answer, calls] of [
      [{ state: "failed", error: "cancelled" }, lost],
      [null, lost],
      [{ state: "failed", error: null }, [...lost, "fail:Cloud konnte die Nachricht nicht herausnehmen. Sie ist noch vorgemerkt."]],
      [{ state: "submitted" }, [...lost, "fail:Diese Nachricht wurde schon gesendet."]],
      [{ state: "sending" }, [...lost, "fail:Diese Nachricht wurde schon gesendet."]],
    ] as const) {
      const receipt = receiptOf(answer);
      const queue = mount({ takeBack: () => Promise.reject(error) });
      queue.button("q1", "Bearbeiten").click();
      await flush();
      expect(receipt).toHaveBeenCalledWith("chat01", "q1");
      expect(queue.calls).toEqual([...calls]);
      expect(queue.busy()).toBe(false);
      receipt.mockRestore();
    }
  });

test("Edit says where the text can be while Cloud answers nothing at all", async () => {
  const receipt = spyOn(assistantApi, "queuedMessageSendReceipt").mockRejectedValue(new TypeError("Failed to fetch"));
  cleanup.push(() => receipt.mockRestore());
  const { button, calls } = mount({ takeBack: () => Promise.reject(new TypeError("Failed to fetch")) });
  button("q1", "Bearbeiten").click();
  await flush();
  expect(calls).toEqual([
    "take back:chat01:q1",
    "read:chat01",
    "reload",
    "fail:Cloud hat nicht geantwortet. Die Nachricht ist noch vorgemerkt oder steht wieder in deinem Entwurf. Lade die Seite neu, um sie zu sehen.",
  ]);
});

test("Edit asks about its own chat when another one opened before the lost answer", async () => {
  const request = Promise.withResolvers<{ missingFiles: string[] }>();
  const receipt = receiptOf({ state: "failed", error: null });
  cleanup.push(() => receipt.mockRestore());
  const { host, button, calls } = mount({ takeBack: () => request.promise });
  button("q1", "Bearbeiten").click();
  host.conversationId = () => "chat02";
  request.reject(new TypeError("Failed to fetch"));
  await flush();
  expect(receipt).toHaveBeenCalledWith("chat01", "q1");
  expect(calls).toContain("read:chat01");
  expect(calls).not.toContain("read:chat02");
});
