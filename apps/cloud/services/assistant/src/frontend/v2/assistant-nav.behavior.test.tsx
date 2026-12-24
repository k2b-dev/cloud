import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiConversation, AiProject } from "@k2b/cloud/ai";
import type { MenuEntry, NavGroup, NavItem } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";

// The sidebar's deeds on v2: opening a chat, marking it done, and the search on mod+shift+k.
const bootstrap = createDomTestHarness();
const { createAssistantNav } = await import("./assistant-nav");
const { assistantApi } = await import("../../api/client");
const { LocaleProvider } = await import("@k2b/ui");
const { contextCommandsWithShortcuts } = await import("@k2b/cloud/browser/testing");
bootstrap.cleanup();

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const now = "2026-11-20T09:00:00.000Z";
const conversation = (id: string, over: Partial<AiConversation> = {}): AiConversation => ({
  id,
  shortId: id,
  title: `Chat ${id}`,
  titleSource: "user",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: now,
  archivedAt: null,
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  projectId: null,
  draft: { content: [], revision: 0, updatedAt: null },
  createdByUserId: "user01",
  createdAt: now,
  updatedAt: now,
  ...over,
});
const project: AiProject = {
  id: "Proj01",
  shortId: "Proj01",
  name: "Work",
  description: "",
  icon: "ti ti-folders",
  instructions: "",
  defaultModel: null,
  permission: "read",
  revision: 1,
  createdAt: "",
  updatedAt: "",
};

const mount = (chats: AiConversation[], openConversation = async (_id: string) => true) => {
  const dom = createDomTestHarness();
  cleanups.push(() => dom.cleanup());
  const [active, setActive] = createSignal<string | null>(null);
  const [activeProject, setActiveProject] = createSignal<string | null>(null);
  const updated: AiConversation[] = [];
  let nav: ReturnType<typeof createAssistantNav> | undefined;
  const dispose = render(
    () => (
      <LocaleProvider locale="de">
        {(() => {
          nav = createAssistantNav({
            basePath: "/app/assistant",
            conversations: () => chats,
            doneCount: () => 0,
            timeZone: "UTC",
            renderedAt: now,
            activeConversationId: active,
            activeView: () => "chat",
            activeProjectId: activeProject,
            projects: () => [project],
            waitingCount: () => 0,
            hasPersonalCode: () => false,
            placeChats: () => ({ total: 0, items: [] }),
            retryPlaceChats: () => {},
            moreConversations: () => false,
            anyChats: () => true,
            openConversation,
            openProject: async () => true,
            openApprovals: () => {},
            openCode: () => {},
            createProject: () => {},
            editConversation: () => {},
            showDetails: () => {},
            archiveConversation: () => {},
            archiveBlocker: () => null,
            openAllChats: () => {},
            openPreferences: () => {},
            onConversationUpdated: (chat) => void updated.push(chat as AiConversation),
          });
          return null;
        })()}
      </LocaleProvider>
    ),
    dom.root,
  );
  cleanups.push(dispose);
  const items = (groups: readonly NavGroup[]): NavItem[] => groups.flatMap((group) => group.items ?? []);
  const row = (id: string) => items(nav!.groups()).find((item) => item.href?.endsWith(`conversation=${id}`))!;
  // A chat's own menu, as its row opens it.
  const entry = (id: string, label: string) =>
    nav!
      .chatMenu(chats.find((chat) => chat.id === id)!)
      .find((item): item is Extract<MenuEntry, { label: string }> => typeof item === "object" && "label" in item && item.label === label);
  return { dom, row, entry, updated, setActive, setActiveProject };
};
const search = () => contextCommandsWithShortcuts().find((command) => command.id === "assistant.search");
/** What a click on a link hands over: the moves it makes are recorded. */
const navigate = () => {
  const moves: string[] = [];
  return { moves, nav: { push: () => void moves.push("push"), fallback: () => void moves.push("fallback") } };
};
const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition did not settle: ${condition}`);
};

test("a chat opens in place and writes its address; a superseded one moves nothing, a failed one loads as a page, and the open one does nothing", async () => {
  const chats = [conversation("aaaaaa"), conversation("bbbbbb"), conversation("cccccc")];
  const opened: string[] = [];
  const h = mount(chats, async (id) => {
    opened.push(id);
    if (id === "cccccc") throw new Error("offline");
    return id === "aaaaaa";
  });
  const open = async (id: string) => {
    const move = navigate();
    await h.row(id).onNavigate!(move.nav as never);
    return move.moves;
  };
  expect(await open("aaaaaa")).toEqual(["push"]);
  expect(await open("bbbbbb")).toEqual([]);
  expect(await open("cccccc")).toEqual(["fallback"]);
  h.setActive("aaaaaa");
  expect(await open("aaaaaa")).toEqual([]);
  expect(opened).toEqual(["aaaaaa", "bbbbbb", "cccccc"]);
  // A Project or a view in front takes the mark of the open chat away.
  expect(h.row("aaaaaa").current).toBe(true);
  h.setActiveProject("Proj01");
  expect(h.row("aaaaaa").current).toBe(false);
});

test("marking a chat done hands the new chat on and offers to take it back; a failed one leaves the chat and says so", async () => {
  const original = conversation("done01");
  const h = mount([original]);
  const save = spyOn(assistantApi, "setConversationDone").mockImplementation(async (_id, done) => ({ ...original, isDone: done }) as never);
  cleanups.push(() => save.mockRestore());
  await h.entry("done01", "Chat als fertig markieren")!.onClick!();
  expect(h.updated.map((chat) => chat.isDone)).toEqual([true]);
  await waitFor(() => h.dom.document.body.textContent?.includes("Als fertig markiert") === true);
  const undo = [...h.dom.document.querySelectorAll("button")].find((button) => button.textContent?.includes("Rückgängig"))!;
  undo.click();
  await waitFor(() => save.mock.calls.length === 2);
  expect(save.mock.calls.map((call) => call[1])).toEqual([true, false]);

  save.mockImplementation(async () => {
    throw new Error("offline");
  });
  await h.entry("done01", "Chat als fertig markieren")!.onClick!();
  expect(h.updated.map((chat) => chat.isDone)).toEqual([true, false]);
  await waitFor(() => h.dom.document.body.textContent?.includes("Chat konnte nicht aktualisiert werden") === true);
});

test("a running chat cannot be marked done, a pinned one is not offered it, and a done one reopens", () => {
  const h = mount([
    conversation("runs01", { runStatus: "running" }),
    conversation("pinned", { pinnedAt: now }),
    conversation("done02", { isDone: true }),
  ]);
  expect(h.entry("runs01", "Chat als fertig markieren")?.disabled).toBe(true);
  expect(h.entry("pinned", "Chat als fertig markieren")).toBeUndefined();
  expect(h.entry("done02", "Chat wieder öffnen")).toBeDefined();
});

test("the search of every chat holds mod+shift+k while no chat is open, and a Project searches its own chats", () => {
  const h = mount([]);
  expect(search()?.shortcut).toBe("mod+shift+k");
  h.setActive("aaaaaa");
  expect(search()?.shortcut).toBeUndefined();
  expect(search()?.action).toMatchObject({ search: { scope: { appId: "assistant" } } });
  h.setActive(null);
  expect(search()?.shortcut).toBe("mod+shift+k");
  h.setActiveProject("Proj01");
  expect(search()).toMatchObject({
    shortcut: "mod+shift+k",
    action: { search: { scope: { ref: { type: "assistant.project", id: "Proj01" }, label: "Work" } } },
  });
  h.setActiveProject(null);
  expect(search()?.action).toMatchObject({ search: { scope: { appId: "assistant" } } });
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  expect(search()).toBeUndefined();
});
