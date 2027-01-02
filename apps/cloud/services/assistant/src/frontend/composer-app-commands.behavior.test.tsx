import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import type { AiConversation, AiPeopleModels, AiProject } from "@k2b/cloud/ai";
import type { CloudComposerCommand } from "@k2b/cloud/browser/composer-insert";
import { batch } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";

const bootstrap = createDomTestHarness();
const { LocaleProvider } = await import("@k2b/ui");
const commandsModule = await import("@k2b/cloud/browser/commands");
const events: string[] = [];
const openCommand = mock(async (_id: string, _input: unknown, _options: { returnTo?: string }, _signal?: AbortSignal) => {
  events.push("open");
  return true;
});
mock.module("@k2b/cloud/browser/commands", () => ({ ...commandsModule, openCommand }));
const { default: PageIsland } = await import("./AssistantWorkspace.island");
const { default: PanelIsland } = await import("./AssistantPanel.island");
bootstrap.cleanup();
const command: CloudComposerCommand = {
  id: "spaces.task.compose",
  appId: "spaces",
  appName: "Spaces",
  appIcon: "ti ti-layout-kanban",
  title: "Neue Aufgabe",
  description: "Eine Aufgabe öffnen.",
  icon: "ti ti-checkbox",
  keywords: ["task", "Aufgabe"],
  input: {},
};
const now = "2026-10-10T12:00:00.000Z";
const conversation: AiConversation = {
  id: "chat01",
  shortId: "chat01",
  title: "New chat",
  titleSource: "default",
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
  draft: { content: [], revision: 4, updatedAt: null },
  createdByUserId: "user01",
  createdAt: now,
  updatedAt: now,
};
const project: AiProject = {
  id: "Proj01",
  shortId: "Proj01",
  name: "Summer fair",
  description: "",
  icon: "ti ti-tent",
  instructions: "",
  defaultModel: null,
  permission: "write",
  revision: 1,
  createdAt: now,
  updatedAt: now,
};
const models: AiPeopleModels["options"] = [
  { id: "standard", label: "Standard", description: "", icon: { kind: "mark", text: "AI", color: "0" }, classes: ["balanced"] },
];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  openCommand.mockReset();
  openCommand.mockImplementation(async () => {
    events.push("open");
    return true;
  });
  events.length = 0;
  setSystemTime();
});
const waitFor = async (condition: () => boolean, timeoutMs = 1_000) => {
  for (let i = 0; i < timeoutMs / 10; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error("Condition did not settle");
};
const mount = async (
  options: {
    embedded?: boolean;
    conflict?: boolean;
    /** Answers every draft save, such as a gateway failure without a JSON body. */
    saveResponse?: () => Response;
    loseFirstCreate?: boolean;
    replayedDraft?: AiConversation["draft"];
    project?: boolean;
    newChat?: boolean;
    content?: AiConversation["draft"]["content"];
    saveGate?: Promise<void>;
    createGate?: Promise<void>;
    pendingApprovals?: number;
  } = {},
) => {
  setSystemTime(new Date(now));
  const initial = { ...conversation, draft: { ...conversation.draft, content: options.content ?? [] } };
  const dom = createDomTestHarness();
  cleanups.push(dom.cleanup);
  const path = options.project
    ? "/app/assistant?project=Proj01"
    : options.newChat
      ? "/app/assistant"
      : "/app/assistant?conversation=chat01";
  dom.window.history.replaceState(null, "", path);
  const opened = new WeakSet<HTMLElement>();
  const matches = HTMLElement.prototype.matches;
  Object.defineProperty(HTMLElement.prototype, "matches", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, selector: string): boolean {
      return selector === ":popover-open" ? opened.has(this) : matches.call(this, selector);
    },
  });
  HTMLElement.prototype.showPopover = function () {
    opened.add(this);
    this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
  };
  HTMLElement.prototype.hidePopover = function () {
    opened.delete(this);
    this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
  };
  const shell = dom.document.createElement("script");
  shell.id = "cloud-shell-data";
  shell.textContent = JSON.stringify({ apps: [{ id: "spaces" }], appId: "assistant" });
  dom.document.body.append(shell);
  const saves: unknown[] = [],
    creates: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/capabilities/v1/catalog")
        return Response.json({
          protocolVersion: 2,
          apps: [
            {
              appId: "spaces",
              appName: "Spaces",
              appIcon: command.appIcon,
              appDescription: "Tasks",
              manifest: {
                protocolVersion: 2,
                appId: "spaces",
                manifestHash: "a".repeat(64),
                types: [],
                queries: [],
                actions: [],
                commands: [
                  {
                    localId: "task.compose",
                    title: command.title,
                    description: command.description,
                    icon: command.icon,
                    keywords: command.keywords,
                    inputSchema: { type: "object", properties: {}, additionalProperties: false },
                    path: "/app/spaces",
                  },
                ],
              },
            },
          ],
          page: { hasMore: false },
        });
      if (url.pathname === "/api/ai/conversations" && init?.method === "POST") {
        events.push("create");
        creates.push(JSON.parse(String(init.body)));
        await options.createGate;
        if (options.loseFirstCreate && creates.length === 1) return Response.json({ message: "Response lost" }, { status: 502 });
        return Response.json({
          ...conversation,
          id: "new001",
          shortId: "new001",
          projectId: options.project ? project.id : null,
          draft: options.replayedDraft ?? { content: [], revision: 0, updatedAt: null },
        });
      }
      if (url.pathname.endsWith("/draft") && init?.method === "PUT") {
        events.push("save");
        const body: { content: AiConversation["draft"]["content"]; expectedRevision: number } = JSON.parse(String(init.body));
        saves.push(body);
        await options.saveGate;
        if (options.saveResponse) return options.saveResponse();
        return options.conflict
          ? Response.json({ message: "Draft conflict" }, { status: 409 })
          : Response.json({ content: body.content, revision: body.expectedRevision + 1, updatedAt: now });
      }
      if (url.pathname.endsWith("/dictations") && (init?.method ?? "GET") === "GET") return Response.json({ items: [], nextCursor: null });
      if (url.pathname === "/api/approvals") return Response.json({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
      if (url.pathname.endsWith("/stream") || url.pathname.endsWith("/live"))
        return new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } });
      if (url.pathname.startsWith("/api/ai/skills")) return Response.json({ skills: [] });
      if (url.pathname === "/api/ai/tasks") return Response.json([]);
      if (url.pathname === "/api/ai/conversations/new001" && options.conflict) {
        // Another tab emptied the saved draft of the new chat.
        const changed = { ...conversation, id: "new001", shortId: "new001", draft: { content: [], revision: 1, updatedAt: now } };
        return Response.json({ conversation: changed, messages: [], hasMoreMessages: false, activeTurn: null, timeline: [] });
      }
      if (url.pathname === "/api/ai/conversations/chat01")
        return Response.json({ conversation: initial, messages: [], hasMoreMessages: false, activeTurn: null, timeline: [] });
      return Response.json({ message: "unavailable" }, { status: 503 });
    },
    { preconnect: originalFetch.preconnect },
  );
  cleanups.push(() => {
    globalThis.fetch = originalFetch;
  });
  const active = !options.project && !options.newChat;
  // The panel and the page are two islands.
  const Workspace = options.embedded ? PanelIsland : PageIsland;
  const dispose = render(
    () => (
      <LocaleProvider locale="de">
        <Workspace
          embedded={options.embedded}
          userId="user01"
          cloudUrl="http://localhost"
          status={{
            ok: true,
            enabled: true,
            status: "ok",
            selection: null,
            effectiveDefault: { class: "balanced" },
            classes: [],
            visionModelConfigured: false,
            error: null,
            options: models,
          }}
          models={models}
          timeZone="UTC"
          renderedAt={now}
          initialLiveCursor="s6t.cloud-live-core.0"
          initialConversations={active ? [initial] : []}
          initialQuestions={{ items: [], count: 0 }}
          initialDoneCount={0}
          initialConversationId={active ? conversation.id : null}
          initialArtifactPath={null}
          initialDetail={active ? { conversation: initial, messages: [], hasMoreMessages: false, activeTurn: null, timeline: [] } : null}
          initialContext={null}
          projects={options.project ? [project] : []}
          initialProject={options.project ? project : null}
          initialProjectChats={options.project ? { items: [], page: 1, perPage: 20, total: 0, hasNext: false } : null}
          initialProjectContext={
            options.project
              ? {
                  projectId: project.id,
                  knowledge: [],
                  files: [],
                  references: [],
                  skills: { items: [], page: 1, hasNext: false },
                }
              : null
          }
          approvals={{ page: { items: [], nextCursor: null, count: options.pendingApprovals ?? 0, elsewhere: 0 }, open: false }}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  cleanups.push(dispose);
  delegateEvents(["click", "input", "keydown"]);
  // A Project's view, and its composer with it, loads by itself.
  await waitFor(() => dom.root.querySelector("textarea") !== null);
  const input = dom.root.querySelector<HTMLTextAreaElement>("textarea")!;
  batch(() => {
    input.value = options.content ? `${input.value} /` : "Plan /";
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  input.click();
  const row = () =>
    [...dom.root.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (row) => row.querySelector("strong")?.textContent === "Neue Aufgabe",
    );
  await waitFor(() => (options.embedded ? !input.disabled : Boolean(row())));
  const choose = () => row()!.click();
  return {
    ...dom,
    input,
    row,
    choose,
    saves,
    creates,
    dispose,
    status: () => dom.root.querySelector(".k2b-chat-composer__status")?.textContent,
  };
};

test("choosing an app Command saves the token-free draft with its revision, then opens with the chat return path", async () => {
  const h = await mount();
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 1);
  expect(events).toEqual(["save", "open"]);
  expect(h.saves).toEqual([{ expectedRevision: 4, content: [{ type: "text", text: "Plan" }] }]);
  expect(openCommand).toHaveBeenCalledWith(
    "spaces.task.compose",
    {},
    { returnTo: "/app/assistant?conversation=chat01" },
    expect.any(AbortSignal),
  );
});

test("a save conflict opens nothing and reports why in the composer status line", async () => {
  const h = await mount({ conflict: true });
  h.choose();
  await waitFor(() => Boolean(h.status()?.includes("Nichts wurde geöffnet")));
  expect(h.status()).toContain("Der Entwurf konnte nicht gespeichert werden.");
  expect(openCommand).not.toHaveBeenCalled();
  expect(h.input.value).toBe("Plan /");
  // The draft is now known to conflict: choosing again names the conflict without another request.
  const saves = h.saves.length;
  batch(() => {
    h.input.value = "Plan / /";
    h.input.setSelectionRange(h.input.value.length, h.input.value.length);
    h.input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  h.input.click();
  await waitFor(() => Boolean(h.row()));
  h.choose();
  await waitFor(() => Boolean(h.status()?.includes("woanders geändert")));
  expect(h.saves).toHaveLength(saves);
  expect(openCommand).not.toHaveBeenCalled();
});

test("an unreachable app leaves the row, slash list, and original value available for retry", async () => {
  openCommand.mockRejectedValueOnce(new Error("Offline"));
  const h = await mount();
  h.choose();
  await waitFor(() => Boolean(h.row()?.textContent?.includes("Spaces ist gerade nicht erreichbar.")));
  expect(h.input.value).toBe("Plan /");
  expect(h.root.querySelector('[role="listbox"]')).not.toBeNull();
  // What stays on screen is saved again, so a reload keeps the slash.
  await waitFor(() => h.saves.length === 2);
  expect(h.saves[1]).toEqual({ expectedRevision: 5, content: [{ type: "text", text: "Plan /" }] });
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 2);
});

test("a Command whose code cannot load keeps the slash and saves the live draft again", async () => {
  openCommand.mockResolvedValueOnce(false);
  const h = await mount();
  h.choose();
  await waitFor(() => h.saves.length === 2);
  expect(h.saves).toEqual([
    { expectedRevision: 4, content: [{ type: "text", text: "Plan" }] },
    { expectedRevision: 5, content: [{ type: "text", text: "Plan /" }] },
  ]);
  expect(h.input.value).toBe("Plan /");
  expect(h.row()).toBeDefined();
  expect(h.root.querySelector('[role="listbox"]')).not.toBeNull();
  expect(openCommand.mock.calls[0]?.[3]?.aborted).toBe(true);
});

test("a project composer creates a chat without navigating, saves there, and returns to it", async () => {
  const h = await mount({ project: true });
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 1);
  expect(events).toEqual(["create", "save", "open"]);
  expect(h.creates).toEqual([{ projectId: "Proj01", requestId: expect.any(String) }]);
  expect(h.saves).toEqual([{ expectedRevision: 0, content: [{ type: "text", text: "Plan" }] }]);
  expect(openCommand).toHaveBeenCalledWith(
    "spaces.task.compose",
    {},
    { returnTo: "/app/assistant?conversation=new001" },
    expect.any(AbortSignal),
  );
  expect(h.window.location.search).toBe("?project=Proj01");
});

test("a plain new chat creates its target before saving and keeps the saved draft on screen", async () => {
  const h = await mount({ newChat: true });
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 1);
  expect(events).toEqual(["create", "save", "open"]);
  expect(h.root.querySelector("textarea")?.value).toBe("Plan ");
  expect(openCommand).toHaveBeenCalledWith(
    "spaces.task.compose",
    {},
    { returnTo: "/app/assistant?conversation=new001" },
    expect.any(AbortSignal),
  );
});

test("cancelling an app Command while a plain chat is being created preserves later edits", async () => {
  let release!: () => void;
  const createGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ newChat: true, createGate });
  h.choose();
  await waitFor(() => h.creates.length === 1);
  expect(h.input.readOnly).toBe(true);
  h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => !h.input.readOnly);
  expect(h.input.disabled).toBe(false);
  batch(() => {
    h.input.value = "New edits after cancel";
    h.input.setSelectionRange(h.input.value.length, h.input.value.length);
    h.input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  release();
  await waitFor(() => h.saves.length === 1);
  await Bun.sleep(50);
  expect(h.root.querySelector("textarea")?.value).toBe("New edits after cancel");
  expect(h.saves).toEqual([{ expectedRevision: 0, content: [{ type: "text", text: "New edits after cancel" }] }]);
  expect(openCommand).not.toHaveBeenCalled();
});

test("cancelling an app Command while a project chat is being created gives editing back at once", async () => {
  let release!: () => void;
  const createGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ project: true, createGate });
  h.choose();
  await waitFor(() => h.creates.length === 1);
  expect(h.input.readOnly).toBe(true);
  h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  // Editing returns before the chat exists, not when its creation ends.
  await waitFor(() => !h.input.readOnly);
  expect(h.input.disabled).toBe(false);
  release();
  await waitFor(() => h.saves.length === 1);
  expect(openCommand).not.toHaveBeenCalled();
});

test("an unreachable app from a plain new chat names the failure in the status line of the chat it created", async () => {
  openCommand.mockRejectedValueOnce(new Error("Offline"));
  const h = await mount({ newChat: true });
  h.choose();
  // The draft moved to the new chat as it was saved, without "/…", so the list it was chosen in is gone; the status
  // line says what happened.
  await waitFor(() => Boolean(h.status()?.includes("Spaces ist gerade nicht erreichbar.")));
  expect(h.root.querySelector("textarea")?.value).toBe("Plan ");
});

test("retrying from a project reuses its pending chat", async () => {
  openCommand.mockRejectedValueOnce(new Error("Offline"));
  const h = await mount({ project: true });
  h.choose();
  await waitFor(() => Boolean(h.row()?.textContent?.includes("Spaces ist gerade nicht erreichbar.")));
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 2);
  expect(h.creates).toHaveLength(1);
  // Saved without the token, saved again with it after the failure, then saved without it for the retry.
  expect(events).toEqual(["create", "save", "save", "save", "open"]);
});

test("saving an app-opening draft preserves inline references and attachments through the revisioned path", async () => {
  const reference = {
    type: "resource" as const,
    ref: { type: "notebooks.note", id: "note01" },
    title: "Q3 plan",
    icon: "ti ti-note",
    href: "/app/notebooks/note01",
    inline: true,
  };
  const file = { type: "file" as const, path: "/report.pdf", mediaType: "application/pdf", size: 12, version: 2 };
  const h = await mount({ content: [{ type: "text", text: "Read " }, reference, file] });
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 1);
  expect(h.saves).toEqual([
    { expectedRevision: 4, content: [{ type: "text", text: "Read " }, reference, { type: "text", text: " " }, { ...file, inline: false }] },
  ]);
});

test("moving to another chat while the draft saves frees the new chat's composer at once and opens nothing", async () => {
  let release!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ saveGate });
  h.choose();
  await waitFor(() => events.includes("save"));
  const newChat = [...h.root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Neuer Chat" || button.getAttribute("aria-label") === "Neuer Chat",
  );
  expect(newChat).toBeDefined();
  newChat!.click();
  await waitFor(() => h.window.location.search !== "?conversation=chat01");
  await waitFor(() => !h.input.readOnly);
  release();
  await Bun.sleep(50);
  expect(h.status()).toBeFalsy();
  expect(openCommand).not.toHaveBeenCalled();
});

test("a composer that goes away while the draft saves, such as for Approvals, opens nothing", async () => {
  let release!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ saveGate });
  h.choose();
  await waitFor(() => events.includes("save"));
  h.dispose();
  release();
  await Bun.sleep(50);
  expect(openCommand).not.toHaveBeenCalled();
});

test("a queued app-opening save does not mark edits made after Escape as saved", async () => {
  let release!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ saveGate });
  await waitFor(() => h.saves.length === 1, 3_000);
  h.choose();
  expect(h.input.readOnly).toBe(true);
  h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => !h.input.readOnly);
  batch(() => {
    h.input.value = "Newer plan";
    h.input.setSelectionRange(h.input.value.length, h.input.value.length);
    h.input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  release();
  // The queued save keeps its snapshot; the newer text follows it, and nothing marks it saved before that.
  await waitFor(() => h.saves.length >= 3, 3_000);
  expect(h.saves[1]).toEqual({ expectedRevision: 5, content: [{ type: "text", text: "Plan" }] });
  expect(h.saves[2]).toEqual({ expectedRevision: 6, content: [{ type: "text", text: "Newer plan" }] });
  expect(openCommand).not.toHaveBeenCalled();
}, 10_000);

test("opening Approvals while an app Command creates a plain chat keeps Approvals and its URL", async () => {
  let release!: () => void;
  const createGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ newChat: true, createGate, pendingApprovals: 1 });
  h.choose();
  await waitFor(() => h.creates.length === 1);
  const approvals = h.root.querySelector<HTMLAnchorElement>('a[href="/app/assistant?approvals=1"]');
  expect(approvals).not.toBeNull();
  approvals!.click();
  await waitFor(() => h.window.location.search === "?approvals=1");
  // Waiting for you on v2: its pane stands where the chat was.
  const heading = h.root.querySelector('[data-k2-part="Pane"][aria-label="Wartet auf dich"]');
  expect(heading).not.toBeNull();
  expect(h.root.querySelector("textarea")).toBeNull();
  const href = h.window.location.href;
  release();
  await waitFor(() => h.saves.length === 1);
  await Bun.sleep(50);
  expect(h.window.location.href).toBe(href);
  expect(h.root.querySelector('[data-k2-part="Pane"][aria-label="Wartet auf dich"]') === heading).toBe(true);
  expect(h.root.querySelector("textarea")).toBeNull();
  expect(openCommand).not.toHaveBeenCalled();
});

test("Escape while the app link resolves saves the live draft again, so a reload keeps its slash", async () => {
  openCommand.mockImplementation(
    (_id, _input, _options, signal) =>
      new Promise<boolean>((resolve) => {
        signal?.addEventListener("abort", () => resolve(false), { once: true });
      }),
  );
  const h = await mount();
  h.choose();
  await waitFor(() => openCommand.mock.calls.length === 1);
  expect(h.saves).toEqual([{ expectedRevision: 4, content: [{ type: "text", text: "Plan" }] }]);
  h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => h.saves.length === 2);
  expect(h.saves[1]).toEqual({ expectedRevision: 5, content: [{ type: "text", text: "Plan /" }] });
  expect(h.input.value).toBe("Plan /");
});

test("a lost creation response keeps its identity when the edited draft retries", async () => {
  const h = await mount({ newChat: true, loseFirstCreate: true });
  h.choose();
  await waitFor(() => h.creates.length === 1 && Boolean(h.status()));
  h.input.value = "Later edits /";
  h.input.setSelectionRange(h.input.value.length, h.input.value.length);
  h.input.dispatchEvent(new Event("input", { bubbles: true }));
  h.input.click();
  await waitFor(() => Boolean(h.row()));
  h.choose();
  await waitFor(() => h.creates.length === 2 && h.saves.length > 0);
  expect(h.creates[1]).toEqual(h.creates[0]);
  expect(h.creates[0]).toMatchObject({ requestId: expect.any(String) });
  expect(JSON.stringify(h.saves)).toContain("Later edits");
});

test("the panel live guard holds a dirty composer and an in-flight save until confirmation", async () => {
  let release!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = await mount({ embedded: true, saveGate });
  const canLeave = () => {
    const detail = { allowed: true };
    h.window.dispatchEvent(new h.window.CustomEvent("cloud.panel.before-leave", { detail }));
    return detail.allowed;
  };
  try {
    expect(canLeave()).toBe(false);
    h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    [...h.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Entwürfe speichern")!
      .click();
    await waitFor(() => events.includes("save"));
    expect(canLeave()).toBe(false);
    release();
    await waitFor(canLeave);
    expect(h.saves).toHaveLength(1);
  } finally {
    release();
  }
});

for (const project of [false, true]) {
  test(`a create replay preserves local and remote drafts without saving over the remote revision (project: ${project})`, async () => {
    const h = await mount({
      embedded: true,
      newChat: !project,
      project,
      loseFirstCreate: true,
      replayedDraft: { content: [{ type: "text", text: "Remote draft B" }], revision: 1, updatedAt: now },
    });
    h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const leave = { allowed: true };
    h.window.dispatchEvent(new h.window.CustomEvent("cloud.panel.before-leave", { detail: leave }));
    expect(leave.allowed).toBe(false);
    [...h.root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Entwürfe speichern")!
      .click();
    await waitFor(() => h.creates.length === 1 && Boolean(h.root.textContent?.includes("Erstellen der Unterhaltung ist unklar")));
    const retry = [...h.root.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Erstellen erneut versuchen",
    );
    expect(retry).toBeDefined();
    retry!.click();
    await waitFor(() => h.root.textContent?.includes("Der gespeicherte Entwurf wurde geändert.") ?? false);
    expect(h.input.value).toBe("Plan /");
    expect(h.root.textContent).toContain("Remote draft B");
    expect(h.creates).toHaveLength(2);
    expect(h.creates[1]).toEqual(h.creates[0]);
    expect(h.saves).toHaveLength(0);
  });
}

const savePanelDrafts = async (h: Awaited<ReturnType<typeof mount>>) => {
  h.input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  h.window.dispatchEvent(new h.window.CustomEvent("cloud.panel.before-leave", { detail: { allowed: true } }));
  await waitFor(() => [...h.root.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Entwürfe speichern"));
  [...h.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Entwürfe speichern")!.click();
};

test("a new chat whose draft save fails without a conflict keeps the text and shows one localized error, no conflict", async () => {
  const h = await mount({
    embedded: true,
    newChat: true,
    saveResponse: () => new Response("Bad Gateway — upstream unavailable", { status: 502 }),
  });
  await savePanelDrafts(h);
  await waitFor(() => h.saves.length === 1 && Boolean(h.root.querySelector('[role="alert"]:not([data-k2-news])')));
  expect(h.root.querySelector('[role="alert"]:not([data-k2-news])')?.textContent).toContain("Der Entwurf konnte nicht gespeichert werden.");
  expect(h.root.textContent).not.toContain("Failed to save conversation draft");
  expect(h.root.textContent).not.toContain("Der gespeicherte Entwurf wurde geändert.");
  expect(h.input.value).toBe("Plan /");
  expect(h.creates).toHaveLength(1);
});

test("a real draft conflict shows only the conflict notice, naming an empty saved draft", async () => {
  const h = await mount({ embedded: true, newChat: true, conflict: true });
  await savePanelDrafts(h);
  await waitFor(() => h.root.textContent?.includes("Der gespeicherte Entwurf wurde geändert.") ?? false);
  // v2's Workspace holds an empty live region for news; no alert of the page itself.
  expect([...h.root.querySelectorAll('[role="alert"]:not([data-k2-news])')].map((alert) => alert.textContent)).toEqual([]);
  expect(h.root.textContent).not.toContain("Draft conflict");
  expect(h.root.textContent).toContain("Der gespeicherte Entwurf ist leer.");
  const notice = h.root.querySelector(".k2b-notice-card[data-tone='warning'][role='status']");
  expect([...(notice?.querySelectorAll("button") ?? [])].map((button) => button.textContent?.trim())).toEqual([
    "Meinen Text behalten",
    "Gespeicherten Entwurf übernehmen",
  ]);
  expect(h.input.value).toBe("Plan /");
});
