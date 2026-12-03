import { expect, mock, test } from "bun:test";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

// A chat's settings from its "…": a save hands the saved chat on and says so; asking to archive from them asks first,
// as the menu's own archive does, and archives only on yes.
let answer: unknown;
mock.module("../rare-dialogs", () => ({
  openAssistantChatSettingsV2: () => Promise.resolve(answer),
  openAssistantPrefsModal: () => Promise.resolve(undefined),
}));
// The chat's resting alarms, as Core lists them.
mock.module("../wakeups", () => ({ restingWakeups: async () => "Der Wecker „Montag 7:00“ ruht, solange der Chat archiviert ist." }));
// The modules read browser globals as they load.
const bootstrap = createDomTestHarness();
const { confirmedCount, createAssistantChatDeeds } = await import("./assistant-chat-deeds");
const { createAssistantLiveHub } = await import("../assistant-live");
const { assistantApi } = await import("../../api/client");
const { LocaleProvider } = await import("@k2b/ui");
bootstrap.cleanup();

type Chat = Parameters<ReturnType<typeof createAssistantChatDeeds>["edit"]>[0];
const chat = { id: "chat01", title: "Angebot Küche", description: "", pinnedAt: null } as Chat;
const mount = (queued?: number) => {
  const dom = createDomTestHarness();
  const updated: unknown[] = [];
  const archived: unknown[] = [];
  let deeds!: ReturnType<typeof createAssistantChatDeeds>;
  const dispose = render(
    () => (
      <LocaleProvider locale="de">
        {(() => {
          deeds = createAssistantChatDeeds({
            basePath: "/app/assistant",
            locale: () => "de",
            live: createAssistantLiveHub(),
            projects: () => [],
            conversations: () => [],
            activeConversationId: () => null,
            archiveBlocker: () => null,
            queuedMessageCount: () => queued,
            openConversation: async () => true,
            onUpdated: (conversation) => void updated.push(conversation),
            onArchived: (conversation) => void archived.push(conversation),
          });
          return null;
        })()}
      </LocaleProvider>
    ),
    dom.root,
  );
  return {
    dom,
    deeds,
    updated,
    archived,
    cleanup: async () => {
      dispose();
      await dom.settlePopupTimers();
      dom.cleanup();
    },
  };
};
const waitFor = async (condition: () => boolean) => {
  // The test's own timeout bounds the wait.
  while (!condition()) await Bun.sleep(10);
};

test("a saved chat goes on to the list and the person hears it was saved", async () => {
  const saved = { ...chat, title: "Angebot Küche Lindqvist" };
  answer = { action: "save", conversation: saved };
  const view = mount();
  try {
    await view.deeds.edit(chat);
    expect(view.updated).toEqual([saved]);
    await waitFor(() => view.dom.document.body.textContent?.includes("Chat gespeichert") === true);
  } finally {
    await view.cleanup();
  }
});

test("archiving from the settings asks first and archives only on yes", async () => {
  answer = { action: "archive", conversation: chat };
  const archive = mock(async () => undefined);
  const original = assistantApi.archiveConversation;
  assistantApi.archiveConversation = archive as never;
  const view = mount();
  try {
    const done = view.deeds.edit(chat);
    await waitFor(() => view.dom.document.querySelector('[role="alertdialog"]') !== null);
    expect(archive).not.toHaveBeenCalled();
    const yes = [...view.dom.document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) =>
      button.textContent?.includes("Chat archivieren"),
    );
    yes!.click();
    await done;
    expect(archive).toHaveBeenCalledTimes(1);
    expect(view.archived).toHaveLength(1);
  } finally {
    assistantApi.archiveConversation = original;
    await view.cleanup();
  }
});

test("the archive question names the queue it discards and the resting alarms, and is red only when something goes", async () => {
  const archive = mock(async () => undefined);
  const original = assistantApi.archiveConversation;
  assistantApi.archiveConversation = archive as never;
  try {
    for (const [queued, words, danger] of [
      [2, "2 wartende Nachrichten werden verworfen.", true],
      [undefined, "Wartende Nachrichten werden verworfen.", true],
      [0, null, false],
    ] as const) {
      const view = mount(queued);
      try {
        const done = view.deeds.archive(chat);
        await waitFor(() => view.dom.document.querySelector('[role="alertdialog"]') !== null);
        const question = view.dom.document.querySelector<HTMLElement>('[role="alertdialog"]')!;
        if (words) expect(question.textContent).toContain(words);
        else expect(question.textContent).not.toContain("verworfen");
        expect(question.textContent).toContain("Der Wecker „Montag 7:00“ ruht");
        const yes = [...question.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
          button.textContent?.includes("Chat archivieren"),
        )!;
        expect(yes.hasAttribute("data-danger")).toBe(danger);
        yes.click();
        await done;
      } finally {
        await view.cleanup();
      }
    }
    expect(archive).toHaveBeenCalledTimes(3);
  } finally {
    assistantApi.archiveConversation = original;
  }
});

test("a queue read that refreshes has no confirmed count, so its old empty snapshot never hides the warning", async () => {
  const read = (state: { loading?: boolean; stale?: boolean; refreshing?: boolean; error?: unknown }, data: readonly unknown[]) => ({
    loading: () => state.loading ?? false,
    stale: () => state.stale ?? false,
    refreshing: () => state.refreshing ?? false,
    error: () => state.error ?? null,
    data: () => data,
  });
  expect(confirmedCount(read({}, [1, 2]))).toBe(2);
  expect(confirmedCount(read({}, []))).toBe(0);
  for (const state of [{ refreshing: true }, { loading: true }, { stale: true }, { error: new Error("x") }])
    expect(confirmedCount(read(state, []))).toBeUndefined();
  // Archiving while the empty snapshot refreshes: the question warns and its button is red.
  const archive = mock(async () => undefined);
  const original = assistantApi.archiveConversation;
  assistantApi.archiveConversation = archive as never;
  const view = mount(confirmedCount(read({ refreshing: true }, [])));
  try {
    const done = view.deeds.archive(chat);
    await waitFor(() => view.dom.document.querySelector('[role="alertdialog"]') !== null);
    const question = view.dom.document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(question.textContent).toContain("Wartende Nachrichten werden verworfen.");
    const yes = [...question.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Chat archivieren"),
    )!;
    expect(yes.hasAttribute("data-danger")).toBe(true);
    yes.click();
    await done;
  } finally {
    assistantApi.archiveConversation = original;
    await view.cleanup();
  }
});
