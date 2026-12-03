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
// The modules read browser globals as they load.
const bootstrap = createDomTestHarness();
const { createAssistantChatDeeds } = await import("./assistant-chat-deeds");
const { createAssistantLiveHub } = await import("../assistant-live");
const { assistantApi } = await import("../../api/client");
const { LocaleProvider } = await import("@k2b/ui");
bootstrap.cleanup();

type Chat = Parameters<ReturnType<typeof createAssistantChatDeeds>["edit"]>[0];
const chat = { id: "chat01", title: "Angebot Küche", description: "", pinnedAt: null } as Chat;
const mount = () => {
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
            queuedMessageCount: () => undefined,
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
