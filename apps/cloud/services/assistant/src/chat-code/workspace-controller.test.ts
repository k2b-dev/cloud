import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { beginNavigation } from "@k2b/ssr/nav";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { createChatWorkspace } from "./workspace-controller";
import { resourceTab, type WorkspaceTab, webTab } from "./workspace-state";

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
