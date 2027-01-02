import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { aiRecordingPath } from "@k2b/cloud/ai/solid";
import { beginNavigation } from "@k2b/ssr/nav";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import type { ChatWorkspaceSnapshot } from "../chat-workspace";
import { createChatWorkspace } from "./workspace-controller";
import { fileTab, resourceTab, type WorkspaceTab, webTab, workspaceTabId } from "./workspace-state";

let dom: ReturnType<typeof createDomTestHarness>;
beforeEach(() => {
  dom = createDomTestHarness();
  dom.window.history.replaceState(null, "", "/app/assistant");
});
afterEach(() => dom.cleanup());

test("binding a chat preserves the pending link and the previous history entry", async () => {
  const previous = "/app/assistant/panel?conversation=old&workspace=old-tab";
  dom.window.history.replaceState(null, "", previous);
  const controller = createChatWorkspace(undefined, {
    store: {
      load: async () => ({ revision: 1, state: { tabs: [], layout: null, front: null } }),
      save: async () => ({ conflict: false, revision: 2 }),
    },
  });
  const intent = beginNavigation();
  try {
    controller.bindChat("next");
    await Promise.resolve();
    expect(intent.signal.aborted).toBe(false);
    expect(dom.window.location.pathname + dom.window.location.search).toBe(previous);
  } finally {
    intent.finish();
  }
});

test("resource guards protect close, chat switch and a remote removal; stored tabs keep identity without cached titles", async () => {
  let allowed = false;
  const notifications: (boolean | undefined)[] = [];
  let calls = 0;
  const savedTitles: string[][] = [];
  const controller = createChatWorkspace(undefined, {
    initial: { chatId: "chat", snapshot: { revision: 0, state: { tabs: [], layout: null, front: null } } },
    store: {
      load: async () => ({ revision: 0, state: { tabs: [], layout: null, front: null } }),
      save: async (_chat, input) => {
        savedTitles.push(input.state.tabs.map((tab) => tab.title));
        if (++calls === 1) return { conflict: true, revision: 1, state: { tabs: [], layout: null, front: null } };
        return { conflict: false, revision: input.revision + 1 };
      },
    },
  });
  const tab = resourceTab("chat", { type: "sketches.item", id: "one" }, "Private cached title");
  controller.open(tab);
  const unregister = controller.registerLeaveGuard(tab.key, (notify) => {
    notifications.push(notify);
    return allowed;
  });
  controller.close(tab.key);
  controller.bindChat("other");
  expect(controller.state().tabs).toHaveLength(1);
  expect(notifications).toEqual([true, true]);
  await controller.saved();
  expect(notifications).toEqual([true, true, false]);
  expect(controller.state().tabs).toHaveLength(1);
  await controller.saved();
  expect(savedTitles).toEqual([[""], [""]]);
  allowed = true;
  controller.close(tab.key);
  await controller.saved();
  unregister();
  expect(controller.state().tabs).toEqual([]);
});

test("the controller refuses unsupported web addresses before opening or saving", async () => {
  const open = mock(() => null);
  const save = mock(async () => ({ conflict: false as const, revision: 1 }));
  dom.window.open = open;
  const controller = createChatWorkspace(undefined, {
    initial: { chatId: "chat", snapshot: { revision: 0, state: { tabs: [], layout: null, front: null } } },
    store: {
      load: async () => {
        throw new Error("unused");
      },
      save,
    },
  });
  for (const url of ["javascript:void(0)", `data:text/plain,${"a".repeat(501)}`, "https://"]) {
    const tab: WorkspaceTab = { kind: "web", key: JSON.stringify(["web", "chat", url]), conversationId: "chat", url, title: "Page" };
    controller.open(tab);
    controller.openInBrowser(url);
  }
  await controller.saved();
  expect(controller.state().tabs).toEqual([]);
  expect(open).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  const url = `https://example.test/${"a".repeat(501)}`;
  controller.open(webTab("chat", url));
  expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
  expect(controller.state().tabs).toEqual([]);
});

test("the tab of a recording is not stored with the chat, and the address opens it again", async () => {
  const empty = { revision: 0, state: { tabs: [], layout: null, front: null } };
  const saved: ChatWorkspaceSnapshot["state"][] = [];
  const store = {
    load: async () => empty,
    save: async (_chat: string, input: { state: ChatWorkspaceSnapshot["state"]; revision: number }) => {
      saved.push(input.state);
      return { conflict: false as const, revision: input.revision + 1 };
    },
  };
  const file = fileTab("chat", "/report.pdf");
  const recording = fileTab("chat", aiRecordingPath({ id: "Rec001", name: "Recording.wav" }));
  const controller = createChatWorkspace(undefined, { initial: { chatId: "chat", snapshot: empty }, store });
  controller.open(file);
  controller.open(recording);
  controller.togglePin(recording.key);
  await controller.saved();
  expect(controller.state().active).toBe(recording.key);
  expect(saved.at(-1)!.tabs.map((tab) => tab.key)).toEqual([file.key]);
  expect(JSON.stringify(saved)).not.toContain("Rec001");
  expect(JSON.stringify(saved.at(-1)!.layout)).not.toContain(workspaceTabId(recording.key));

  const reloaded = createChatWorkspace(dom.window.location.href, {
    initial: { chatId: "chat", snapshot: { revision: 1, state: saved.at(-1)! } },
    store,
  });
  expect(reloaded.state().tabs.map((tab) => tab.key)).toEqual([file.key, recording.key]);
  expect(reloaded.state().active).toBe(recording.key);
});

test("nothing remembers the tabs of a chat that its person lost, and they come back with the access", async () => {
  const page = webTab("gone", "https://example.test/prices");
  const file = fileTab("gone", "/report.pdf");
  const address = (chat: string, tab?: WorkspaceTab | null) =>
    `/app/assistant?conversation=${chat}${tab ? `&workspace=${encodeURIComponent(tab.key)}` : ""}`;
  const shownAddress = () => dom.window.location.pathname + dom.window.location.search;
  // A link opened the file, and then the person went to another tab.
  dom.window.history.replaceState(null, "", `${address("gone", page)}&artifact=${encodeURIComponent("/report.pdf")}`);
  const calls: string[] = [];
  const failed = mock(() => {});
  let held: ((answer: { conflict: false; revision: number }) => void) | undefined;
  const controller = createChatWorkspace(dom.window.location.href, {
    initial: { chatId: "gone", snapshot: { revision: 1, state: { tabs: [], layout: null, front: null } } },
    onSaveError: failed,
    store: {
      load: async (chat) => {
        calls.push(`load ${chat}`);
        return {
          revision: 7,
          state: { tabs: [{ id: workspaceTabId(file.key), key: file.key, title: "Report" }], layout: null, front: null },
        };
      },
      save: (chat) => {
        calls.push(`save ${chat}`);
        return new Promise((resolve) => {
          held = resolve;
        });
      },
    },
  });
  // One save is under way, a later change waits for its turn, and a tab has unsaved text.
  controller.open(file);
  const saving = controller.saved();
  await Promise.resolve();
  controller.open(page);
  const closed = controller.registerLeaveGuard(file.key, () => false);
  expect(calls).toEqual(["save gone"]);

  controller.bindChat(null, { lost: "gone" });
  // A tab takes its question away when it closes.
  closed();
  held!({ conflict: false, revision: 2 });
  await saving;
  await controller.saved();

  expect(controller.state().tabs).toEqual([]);
  expect(shownAddress()).toBe(address("gone"));
  expect(calls).toEqual(["save gone"]);
  expect(failed).not.toHaveBeenCalled();

  // Back to an earlier entry of that chat.
  for (const earlier of [
    address("gone", page),
    address("gone", file),
    `${address("gone")}&artifact=${encodeURIComponent("/report.pdf")}`,
  ]) {
    dom.window.history.replaceState(null, "", earlier);
    controller.restore();
    expect(controller.state().tabs).toEqual([]);
    expect(shownAddress()).toBe(address("gone"));
  }

  controller.bindChat("gone");
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual(["save gone", "load gone"]);
  expect(controller.state().tabs.map((tab) => tab.key)).toEqual([file.key]);
});

test("going from one chat to a lost one saves the tabs of the first, and its unsaved text still holds it", async () => {
  const saved: string[] = [];
  const file = fileTab("mine", "/plan.md");
  const controller = createChatWorkspace(undefined, {
    initial: { chatId: "mine", snapshot: { revision: 0, state: { tabs: [], layout: null, front: null } } },
    store: {
      load: async () => ({ revision: 0, state: { tabs: [], layout: null, front: null } }),
      save: async (chat, input) => {
        saved.push(chat);
        return { conflict: false, revision: input.revision + 1 };
      },
    },
  });
  controller.open(file);
  let allowed = false;
  controller.registerLeaveGuard(file.key, () => allowed);
  controller.bindChat(null, { lost: "gone" });
  expect(controller.state().tabs).toHaveLength(1);
  allowed = true;
  controller.bindChat(null, { lost: "gone" });
  await controller.saved();
  expect(controller.state().tabs).toEqual([]);
  expect(saved).toEqual(["mine"]);
});
