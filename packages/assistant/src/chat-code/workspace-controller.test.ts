import { afterEach, expect, mock, test } from "bun:test";
import { createChatWorkspace } from "./workspace-controller";
import { resourceTab, type WorkspaceTab, webTab } from "./workspace-state";

const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
  else Reflect.deleteProperty(globalThis, "window");
});

test("resource guards protect close, chat switch and a remote removal; stored tabs keep identity without cached titles", async () => {
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { history: { state: null, replaceState() {} }, location: { href: "https://cloud.example/app/assistant" } },
  });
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
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      open,
      history: { state: null, replaceState() {} },
      location: { href: "https://cloud.example/app/assistant" },
    },
  });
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
