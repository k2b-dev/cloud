import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ai from "@k2b/cloud/ai";
import * as live from "@k2b/cloud/ai/live";
import * as capabilityServer from "@k2b/cloud/capabilities/server";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as server from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { Hono } from "hono";
import { fromJSON } from "seroval";
import { type ComponentProps, createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import * as chatContext from "../chat-context";
import * as chatWorkspace from "../chat-workspace-service";
import * as projectContext from "../project-context";
import * as sidebar from "../sidebar";
import type AssistantWorkspace from "./AssistantWorkspace.island";

const root = mkdtempSync(join(tmpdir(), "assistant-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");
// After the Solid plugin: the shared Code page and Cloud's SSR are .tsx.
const cloudSsr = await import("@k2b/cloud/ssr");
const { codePageFixture } = await import("@k2b/cloud/ssr/code-page/code-page.fixture");
const { LocaleProvider } = await import("@k2b/ui");
const { default: AssistantAppsV2 } = await import("./v2/AssistantAppsV2");

/** Only for parsing the HTML: the SSR render itself runs without browser globals. */
const parser = (() => {
  const dom = createDomTestHarness();
  dom.cleanup();
  return new dom.window.DOMParser();
})();
/** The Code seed the workspace island carries to the browser. */
const islandProps = (html: string): ComponentProps<typeof AssistantWorkspace> => {
  const island = parser
    .parseFromString(html, "text/html")
    .querySelector('solid-island:is([data-file="AssistantWorkspace.island.tsx"], [data-file="AssistantPanel.island.tsx"])');
  return fromJSON(JSON.parse(island?.firstChild?.nodeValue?.replace(/^ssr-props:/, "") ?? "null"));
};
const codeSeed = (html: string) => {
  const island = parser
    .parseFromString(html, "text/html")
    .querySelector('solid-island:is([data-file="AssistantWorkspace.island.tsx"], [data-file="AssistantPanel.island.tsx"])');
  const props: ComponentProps<typeof AssistantWorkspace> = fromJSON(
    JSON.parse(island?.firstChild?.nodeValue?.replace(/^ssr-props:/, "") ?? "null"),
  );
  return props.code;
};
/** The page's My apps & automations on v2: its pane stands and holds the rows' place while the view's code loads. */
const appsLoading = /data-k2-part="Pane"[^>]*aria-label="Code"[\s\S]*?data-k2-part="Loading"/;
/** What a loaded Code destination shows from its seed, rendered the way the browser does after the code arrives. */
const renderSeeded = <P extends object>(component: (props: P) => import("solid-js").JSX.Element, props: P) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        return createComponent(component, props);
      },
    }),
  );

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Test",
  sn: "Reader",
  displayName: "Test Reader",
  mail: "reader@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const project = {
  id: "22222222-2222-4222-8222-222222222222",
  shortId: "project123",
  name: "Selected project",
  description: "",
  icon: "ti ti-folders",
  instructions: "",
  defaultModel: null,
  permission: "read",
  revision: 1,
  createdAt: "2026-09-04T00:00:00.000Z",
  updatedAt: "2026-09-04T00:00:00.000Z",
} satisfies ai.AiProject;
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  setSystemTime();
});
beforeEach(() => {
  // Core's Code queries and overview reads answer empty unless a test says otherwise; no test reaches a real Core.
  codeInvoke = spyOn(capabilityServer, "invokeCapabilityWithDataSchema");
  spies.push(codeInvoke);
  mockCodeQueries([]);
  spies.push(
    spyOn(server.codeOverview, "managed").mockResolvedValue({ items: [], nextCursor: null, partial: false }),
    spyOn(server.codeOverview, "days").mockResolvedValue({ items: [] }),
    spyOn(server.codeOverview, "failures").mockResolvedValue({ items: [] }),
  );
  spies.push(spyOn(ai, "getAiChatQuotas").mockResolvedValue({ enabled: false, balances: [] }));
  spies.push(
    spyOn(rail, "readRailSnapshot").mockResolvedValue({
      revision: 0,
      visibility: {},
      shortcuts: [],
      showNames: true,
      managedShortcuts: [],
    }),
  );
  spies.push(spyOn(live.aiLive, "cursor").mockResolvedValue("s6t.cloud-live-core.0"));
  spies.push(
    spyOn(ai, "assistantAiSettingsState").mockResolvedValue({
      ok: true,
      enabled: false,
      status: "ok",
      selection: null,
      effectiveDefault: { class: "balanced" },
      classes: [],
      visionModelConfigured: false,
      audioModelConfigured: false,
      error: null,
      firecrawlConfigured: false,
      options: [],
    }),
  );
  spies.push(spyOn(ai, "listAssistantAiModels").mockResolvedValue([]));
  spies.push(spyOn(ai, "getLiveDictationStatus").mockResolvedValue({ available: false, reason: "not_configured" }));
  spies.push(spyOn(server, "loadPendingApprovals").mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 }));
  spies.push(
    spyOn(ai.aiUserPrefs, "get").mockResolvedValue({
      userId: user.id,
      memoryEnabled: true,
      memoryLearningEnabled: false,
      suggestNextMessage: true,
      selection: null,
      about: { name: "", role: "", answerStyle: null },
      updatedAt: project.updatedAt,
    }),
  );
  spies.push(spyOn(services.coreSettings, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(services, "get").mockResolvedValue("https://cloud.example.test"));
});

const request = (href = "https://cloud.example.test/app/assistant?project=project123") => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user, sessionKind: "app" });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("credentialScopes", []);
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/assistant", ...handler);
  app.get("/app/assistant/panel", ...handler);
  app.get("/app/assistant/code/:codeId", ...handler);
  return app.request(href);
};

test("missing or revoked selected project returns opaque HTML404 despite a stale sidebar", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [{ ...project, id: project.shortId }],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [],
    }),
  );
  spies.push(spyOn(ai.aiProjects, "getByShortId").mockResolvedValue(null));
  const chats = spyOn(ai.aiConversations, "listConversationsPage");
  spies.push(chats);
  const response = await request();
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("location")).toBeNull();
  expect(await response.text()).not.toContain(project.name);
  expect(chats).not.toHaveBeenCalled();
});

test("authorized project omitted by sidebar cap remains in the rendered workspace with public IDs", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [],
    }),
  );
  const lookup = spyOn(ai.aiProjects, "getByShortId").mockResolvedValue(project);
  const chats = spyOn(ai.aiConversations, "listConversationsPage").mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    perPage: 20,
    hasNext: false,
  });
  spies.push(lookup, chats);
  spies.push(
    spyOn(projectContext, "loadAssistantProjectContextSnapshot").mockImplementation(async (authority) => {
      expect(authority).toMatchObject({
        actor: { kind: "user", sessionKind: "app" },
        accessSubject: { type: "user", userId: user.id },
        credentialKind: "session",
        scopes: [],
      });
      return {
        projectId: project.shortId,
        knowledge: [],
        files: [],
        references: [],
        skills: { items: [], page: 1, hasNext: false },
      };
    }),
  );
  const response = await request();
  expect(response.status).toBe(200);
  expect(lookup).toHaveBeenCalledWith(
    project.shortId,
    expect.objectContaining({
      credentialKind: "session",
      scopes: [],
      actor: { kind: "user", user, sessionKind: "app" },
      accessSubject: { type: "user", userId: user.id },
    }),
  );
  expect(chats).toHaveBeenCalledWith({ ownerUserId: user.id, projectId: project.id, page: 1, perPage: 20 });
  const html = await response.text();
  expect(html).toContain(project.name);
  expect(html).toContain(project.shortId);
  expect(html).not.toContain(project.id);
});

test("a Project's settings at ?project=…&settings=1 draw their models and access on the first picture, without a loader", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [],
    }),
  );
  const admin = {
    ...project,
    permission: "admin" as const,
    description: "Belege und Rechnungen der Werkstatt",
    instructions: "Prüfe jede Rechnung gegen ihr Angebot.",
    defaultModel: { class: "balanced" as const },
  };
  const models = {
    status: "ok" as const,
    selection: null,
    effectiveDefault: { class: "balanced" as const },
    classes: [{ class: "balanced" as const, variantId: "standard" }],
    options: [],
  };
  spies.push(
    spyOn(ai.aiProjects, "getByShortId").mockResolvedValue(admin),
    spyOn(ai.aiConversations, "listConversationsPage").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 20, hasNext: false }),
    spyOn(projectContext, "loadAssistantProjectContextSnapshot").mockResolvedValue({
      projectId: admin.shortId,
      knowledge: [],
      files: [],
      references: [],
      skills: { items: [], page: 1, hasNext: false },
    }),
    spyOn(ai, "peopleAiModels").mockResolvedValue(models),
  );
  const access = spyOn(ai.aiProjects, "listAccess").mockResolvedValue([]);
  spies.push(access);
  const html = await (await request("https://cloud.example.test/app/assistant?project=project123&settings=1")).text();
  expect(access).toHaveBeenCalledWith(admin.id, expect.objectContaining({ accessSubject: { type: "user", userId: user.id } }), "en");
  expect(islandProps(html).initialProjectSettings).toBe(true);
  expect(islandProps(html).initialProjectSettingsSeed).toEqual({ models, access: [] });
  expect(html).toMatch(/data-k2-part="Pane"[^>]*aria-label="Project settings"/);
  expect(html).not.toMatch(/data-k2-part="Pane"[^>]*aria-label="Project settings"[\s\S]*?data-k2-part="Loading"/);
  // The textareas carry the saved words as their content in the server's HTML, not only as a `value` attribute, which
  // browsers ignore: no field stands empty until the page comes alive.
  expect(html).toMatch(/<textarea[^>]*>\n?Belege und Rechnungen der Werkstatt<\/textarea>/);
  expect(html).toMatch(/<textarea[^>]*>\n?Prüfe jede Rechnung gegen ihr Angebot.<\/textarea>/);
  // The default model is v2's Select, with the saved class and its subtitle as the hint in the server's first picture.
  expect(html).toMatch(/data-k2-part="Select"[\s\S]*?class="k2-input-value"[^>]*>[\s\S]*?Balanced[\s\S]*?For most tasks/);
  expect(html).not.toContain("No Project default");
});

const chat = {
  id: "chat1",
  shortId: "chat1",
  title: "Offer Q4",
  titleSource: "default",
  description: "",
  descriptionSource: "default",
  keywords: [],
  pinnedAt: null,
  done: null,
  isDone: false,
  lastUsedAt: "2026-10-08T09:00:00.000Z",
  archivedAt: null,
  runStatus: "idle",
  runError: null,
  unreadCompletion: false,
  projectId: null,
  draft: { content: [], revision: 0, updatedAt: null },
  createdByUserId: user.id,
  createdAt: "2026-10-08T09:00:00.000Z",
  updatedAt: "2026-10-08T09:00:00.000Z",
} satisfies ai.AiConversation;
const approval = {
  id: "33333333-3333-4333-8333-333333333333",
  app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
  action: "draft.send",
  assurance: "confirm" as const,
  sentence: "Mail: Send the Q4 offer",
  review: null,
  requester: { kind: "chat" as const, appId: "assistant", title: "Offer Q4", href: "/app/assistant?conversation=chat1" },
  remember: { chat: false, always: false, website: false },
  createdAt: "2026-10-08T09:00:00.000Z",
  expiresAt: "2026-10-09T09:00:00.000Z",
};

test.each(["/app/assistant", "/app/assistant/panel"])(
  "%s reads personal answer metadata for the signed-in viewer during SSR",
  async (path) => {
    setSystemTime(new Date("2026-11-07T09:00:00Z"));
    spies.push(
      spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
        counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
        projects: [],
        doneCount: 0,
        questions: { items: [], count: 0 },
        conversations: [chat],
      }),
    );
    spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(chat));
    spies.push(spyOn(ai.aiConversations, "markConversationViewed").mockResolvedValue(true));
    spies.push(spyOn(ai.aiConversations, "listConversationTimeline").mockResolvedValue([]));
    spies.push(spyOn(chatContext, "loadAssistantChatContextSnapshot").mockResolvedValue(null));
    spies.push(
      spyOn(chatWorkspace, "loadAssistantChatWorkspace").mockResolvedValue({ state: { tabs: [], layout: null, front: null }, revision: 0 }),
    );
    const state = spyOn(ai, "loadAiStreamState").mockResolvedValue({
      type: "state",
      conversation: chat,
      messages: [],
      hasMoreMessages: false,
      activeTurn: null,
    });
    spies.push(state);
    const response = await request(`https://cloud.example.test${path}?conversation=${chat.shortId}`);
    expect(response.status).toBe(200);
    expect(state).toHaveBeenCalledWith(expect.objectContaining({ id: chat.id }), user.id, { locale: expect.any(String), userId: user.id });
  },
);

test("the live cursor is read before any read of the first view, so no change between them is lost", async () => {
  // The contract of `aiLive` (packages/cloud/src/ai/live.ts): cursor first, then the snapshot. A cursor read beside the
  // snapshot would miss an event that lands between the two, and the sidebar and chat would stay stale.
  let cursorRead = false;
  const readsBeforeCursor: string[] = [];
  const watch = (name: string) => {
    if (!cursorRead) readsBeforeCursor.push(name);
  };
  spies.push(
    spyOn(live.aiLive, "cursor").mockImplementation(async () => {
      // Several turns of the event loop, so a read started beside the cursor would show here.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      cursorRead = true;
      return "s6t.cloud-live-core.0";
    }),
  );
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockImplementation(async () => {
      watch("sidebar");
      return {
        counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
        projects: [],
        doneCount: 0,
        questions: { items: [], count: 0 },
        conversations: [chat],
      };
    }),
  );
  spies.push(
    spyOn(ai.aiConversations, "getConversationByShortId").mockImplementation(async () => {
      watch("chat");
      return chat;
    }),
  );
  spies.push(spyOn(ai.aiConversations, "markConversationViewed").mockResolvedValue(true));
  spies.push(spyOn(ai.aiConversations, "listConversationTimeline").mockResolvedValue([]));
  spies.push(spyOn(chatContext, "loadAssistantChatContextSnapshot").mockResolvedValue(null));
  spies.push(
    spyOn(chatWorkspace, "loadAssistantChatWorkspace").mockResolvedValue({ state: { tabs: [], layout: null, front: null }, revision: 0 }),
  );
  spies.push(
    spyOn(ai, "loadAiStreamState").mockResolvedValue({
      type: "state",
      conversation: chat,
      messages: [],
      hasMoreMessages: false,
      activeTurn: null,
    }),
  );
  const response = await request(`https://cloud.example.test/app/assistant?conversation=${chat.shortId}`);
  expect(response.status).toBe(200);
  expect(cursorRead).toBe(true);
  expect(readsBeforeCursor).toEqual([]);
});

test("?approvals=1 renders Waiting for you without selecting a chat, and the row stays when nothing waits", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  const lookup = spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null);
  spies.push(lookup);
  const pending = spyOn(server, "loadPendingApprovals").mockResolvedValue({ items: [approval], nextCursor: null, count: 1, elsewhere: 0 });
  spies.push(pending);
  const response = await request("https://cloud.example.test/app/assistant?approvals=1");
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(pending).toHaveBeenCalledWith(expect.anything(), { app: "assistant" });
  // The view replaces the chat: no chat is loaded, so the first open chat is not selected behind it.
  expect(lookup).not.toHaveBeenCalled();
  expect(html).toContain("Waiting for you");
  expect(html).not.toContain('data-k2-part="Done"');
  expect(html).toContain("Send the Q4 offer");
  expect(html).toContain('href="/app/assistant?approvals=1"');
  // Waiting for you opens no chat: the phone bar has no chat's "…".
  expect(html).not.toContain("data-page-menu");
  expect(html).toMatch(
    /href="\/app\/assistant\?approvals=1"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/app\/assistant\?approvals=1"/,
  );

  // Nothing waits: the row keeps its place, so the footer never moves; the view itself stays closed.
  pending.mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
  const plain = await (await request("https://cloud.example.test/app/assistant")).text();
  expect(plain).toContain('href="/app/assistant?approvals=1"');
  expect(plain).not.toContain('data-k2-part="Done"');
});

const codeItem = {
  id: "c_week01",
  owner: { kind: "person", userId: user.id },
  title: "Weekly sales report",
  serviceAccountId: null,
  state: "active",
  activeVersionId: null,
  createdBy: user.id,
  createdAt: "2026-10-12T07:00:00.000Z",
  permission: "editor",
};
/** Core's public Code queries as the page calls them, with the person's credentials. */
let codeInvoke: ReturnType<typeof spyOn<typeof capabilityServer, "invokeCapabilityWithDataSchema">>;
const mockCodeQueries = (items: unknown[], options: { fail?: boolean } = {}) => {
  codeInvoke.mockImplementation(async (invocation, schema) => {
    if (options.fail) return { ok: false, error: { code: "APP_UNAVAILABLE", message: "Core is unavailable", status: 503 } };
    const data =
      invocation.capabilityId === "code.list"
        ? { items, nextCursor: null }
        : {
            items: [{ id: "run-1", state: "succeeded", createdAt: "2026-10-26T07:00:00.000Z", endedAt: "2026-10-26T07:00:04.000Z" }],
            nextCursor: null,
          };
    return { ok: true, data: { data: schema.parse(data) } };
  });
  return codeInvoke;
};

test("My apps & automations shows only for a person with Code, and ?code=1 seeds their list from the server", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  const invoke = mockCodeQueries([]);
  // No Code: no entry and no empty section.
  const none = await (await request("https://cloud.example.test/app/assistant")).text();
  expect(invoke).toHaveBeenCalledWith(
    { appId: "core", capabilityId: "code.list", kind: "query", input: { owner: { kind: "person", userId: user.id }, limit: 1 } },
    expect.anything(),
    expect.objectContaining({ locale: "en" }),
  );
  expect(none).not.toContain('href="/app/assistant?code=1"');

  mockCodeQueries([codeItem]);
  const withCode = await (await request("https://cloud.example.test/app/assistant")).text();
  expect(withCode).toContain('href="/app/assistant?code=1"');
  const view = await (await request("https://cloud.example.test/app/assistant?code=1")).text();
  // The page's island brings My apps, so the server's list is the first picture: no loader.
  expect(view).not.toMatch(appsLoading);
  expect(view).toContain("Weekly sales report");
  expect(view).not.toContain("Your Code runs as you, with your rights and no more.");
  const seed = codeSeed(view);
  expect(seed).toMatchObject({ has: true, open: true, page: { items: [{ id: "c_week01", title: "Weekly sales report" }] } });
  const list = renderSeeded(AssistantAppsV2, {
    onCreateInChat: () => undefined,
    userId: user.id,
    timeZone: "UTC",
    initial: seed?.page,
  });
  expect(list).toContain("Weekly sales report");
  expect(view).toMatch(/href="\/app\/assistant\?code=1"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/app\/assistant\?code=1"/);
});

test("Gustav's settings at ?prefs=<tab> render as the page's own view, so a reload keeps the tab and opens no chat", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  mockCodeQueries([]);
  const prefs = {
    userId: user.id,
    memoryEnabled: true,
    suggestNextMessage: false,
    memoryLearningEnabled: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: "2026-11-14T08:00:00.000Z",
  };
  spies.push(spyOn(ai.aiUserPrefs, "get").mockResolvedValue(prefs));
  const html = await (await request("https://cloud.example.test/app/assistant?prefs=chat")).text();
  // The server reads the settings, so the first picture shows the tab's fields, without a loader; no chat opens behind it.
  expect(html).not.toMatch(/data-k2-part="Pane"[^>]*aria-label="Personalize"[\s\S]*?data-k2-part="Loading"/);
  expect(html).toMatch(/data-k2-part="Pane"[^>]*aria-label="Personalize"/);
  expect(islandProps(html).initialPrefs).toMatchObject({ prefs, access: { baseUrl: "https://cloud.example.test/api/ai/openai/v1" } });
  expect(islandProps(html).initialPrefsTab).toBe("chat");
  expect(islandProps(html).initialConversationId).toBeNull();
  // An unknown tab is no settings view.
  const unknown = await (await request("https://cloud.example.test/app/assistant?prefs=nothing")).text();
  expect(islandProps(unknown).initialPrefsTab).toBeNull();
});

test("a Skill's editor at ?prefs=skills&skill=… shows its instructions in the first picture, in the editor's field", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  mockCodeQueries([]);
  spies.push(
    spyOn(ai.aiUserPrefs, "get").mockResolvedValue({
      userId: user.id,
      memoryEnabled: true,
      suggestNextMessage: false,
      memoryLearningEnabled: true,
      selection: null,
      about: { name: "", role: "", answerStyle: null },
      updatedAt: "2026-11-14T08:00:00.000Z",
    }),
  );
  spies.push(
    spyOn(ai, "loadPublicAiSkill").mockResolvedValue({
      skill: {
        source: null,
        id: "SkL123",
        shortId: "SkL123",
        name: "angebote-pruefen",
        description: "Prüft ein Angebot vor dem Versand.",
        permission: "admin",
        enabled: true,
        manualOnly: false,
        revision: 1,
        referenceCount: 0,
        createdAt: "2026-11-14T08:00:00.000Z",
        updatedAt: "2026-11-14T08:00:00.000Z",
        instructions: "**Prüfe jedes Angebot**, bevor es rausgeht.",
        extraFrontmatter: {},
        references: [],
      },
      access: [],
      projects: [],
    }),
  );
  const html = await (await request("https://cloud.example.test/app/assistant?prefs=skills&skill=SkL123")).text();
  // The instructions stand in the editor's field and in the layer that shows them, so nothing appears late.
  expect(html).toMatch(
    /<textarea[^>]*class="k2b-markdown-editor__input[^"]*"[^>]*>\n?\*\*Prüfe jedes Angebot\*\*, bevor es rausgeht\.<\/textarea>/,
  );
  const layer = /class="k2b-markdown-editor__preview"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  expect(layer.replace(/<[^>]+>/g, "")).toContain("Prüfe jedes Angebot");
});

test('Personalization\'s "About you" comes filled from the server: name, role and style stand in the first picture', async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  mockCodeQueries([]);
  spies.push(
    spyOn(ai.aiUserPrefs, "get").mockResolvedValue({
      userId: user.id,
      memoryEnabled: true,
      suggestNextMessage: false,
      memoryLearningEnabled: true,
      selection: null,
      about: { name: "Mira Solberg", role: "Führt die Buchhaltung der Werkstatt", answerStyle: "short" },
      updatedAt: "2026-11-14T08:00:00.000Z",
    }),
  );
  const html = await (await request("https://cloud.example.test/app/assistant?prefs=personalization")).text();
  // The fields themselves carry the saved values in the server's HTML (not only the island's props), so nothing jumps
  // when the page comes alive.
  expect(html).toMatch(/<input[^>]*value="Mira Solberg"/);
  expect(html).toMatch(/<textarea[^>]*>\n?Führt die Buchhaltung der Werkstatt<\/textarea>/);
  expect(html).toMatch(/data-k2-part="Select"[\s\S]{0,600}?class="k2-input-value"[^>]*>(?:<[^>]+>)*Short and direct/);
  expect(html).not.toMatch(/data-k2-part="Select"[\s\S]{0,600}?class="k2-input-value"[^>]*>(?:<[^>]+>)*No preference/);
});

test("an unknown Code answer keeps the entry, and the list shows its error with a way to retry", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  mockCodeQueries([], { fail: true });
  const plain = await (await request("https://cloud.example.test/app/assistant")).text();
  expect(plain).toContain('href="/app/assistant?code=1"');
  const view = await (await request("https://cloud.example.test/app/assistant?code=1")).text();
  // The failure is the first picture too: no loader, the error with its way to try again.
  expect(view).not.toMatch(appsLoading);
  expect(view).toContain("Your automations could not be loaded.");
  const seed = codeSeed(view);
  // A failed list is part of the seed, so the loaded view shows the error instead of asking Core again.
  expect(seed).toMatchObject({ has: true, open: true, page: null });
  const list = renderSeeded(AssistantAppsV2, { onCreateInChat: () => undefined, userId: user.id, timeZone: "UTC", initial: null });
  expect(list).toContain("Your automations could not be loaded.");
  expect(list).toContain('data-k2-part="Failed"');
  expect(list).toContain("Retry");
});

test("an existing chat still loads at its old address under the name Gustav", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  mockCodeQueries([]);
  const lookup = spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(chat);
  spies.push(lookup);
  spies.push(spyOn(ai.aiConversations, "markConversationViewed").mockResolvedValue(true));
  spies.push(spyOn(ai.aiConversations, "listConversationTimeline").mockResolvedValue([]));
  spies.push(spyOn(ai, "loadAiStreamState").mockResolvedValue({ type: "state", conversation: chat, messages: [], activeTurn: null }));
  spies.push(spyOn(chatContext, "loadAssistantChatContextSnapshot").mockResolvedValue(null));
  spies.push(
    spyOn(chatWorkspace, "loadAssistantChatWorkspace").mockResolvedValue({ state: { tabs: [], layout: null, front: null }, revision: 0 }),
  );
  const response = await request("https://cloud.example.test/app/assistant?conversation=chat1");
  // Same address, no redirect: links and bookmarks to old chats keep working.
  expect(response.status).toBe(200);
  expect(lookup).toHaveBeenCalledWith({ shortId: "chat1", ownerUserId: user.id });
  const html = await response.text();
  expect(html).toContain("<title>Gustav</title>");
  expect(html).toContain(chat.title);
  // The open chat's "…" stands in the shell's phone bar from the first frame (mockup v2-assistant-panel-tabs `.chead`).
  expect(html).toContain("data-page-menu");
});

test("a chat with stored tabs and no tab in its address opens on the chat: the server draws no detail", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  mockCodeQueries([]);
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(chat));
  spies.push(spyOn(ai.aiConversations, "markConversationViewed").mockResolvedValue(true));
  spies.push(spyOn(ai.aiConversations, "listConversationTimeline").mockResolvedValue([]));
  spies.push(spyOn(ai, "loadAiStreamState").mockResolvedValue({ type: "state", conversation: chat, messages: [], activeTurn: null }));
  spies.push(spyOn(chatContext, "loadAssistantChatContextSnapshot").mockResolvedValue(null));
  const tab = { id: "web-1", key: JSON.stringify(["web", chat.shortId, "https://lieferant.example.org/"]), title: "Lieferant" };
  spies.push(
    spyOn(chatWorkspace, "loadAssistantChatWorkspace").mockResolvedValue({
      state: { tabs: [tab], layout: null, front: "web-1" },
      revision: 1,
    }),
  );
  const response = await request("https://cloud.example.test/app/assistant?conversation=chat1");
  expect(response.status).toBe(200);
  const html = await response.text();
  // The page's island, on v2; the stored tab travels with it, and nothing is the open detail before the person opens it.
  expect(html).toContain('data-file="AssistantWorkspace.island.tsx"');
  expect(html).toContain("Lieferant");
  // The tab's own pane stands beside the chat on the wide page, and it is no detail: the chat stays in front.
  const tabsPane = /<section[^>]*data-k2-part="Pane"[^>]*aria-label="Open tabs of the chat"[^>]*>/.exec(html)?.[0];
  expect(tabsPane).toBeDefined();
  expect(tabsPane).not.toContain("data-detail");
});

test("the panel starts without selecting an unrelated recent chat and renders no second shell", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  const lookup = spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null);
  spies.push(lookup);
  const response = await request("https://cloud.example.test/app/assistant/panel");
  expect(response.status).toBe(200);
  expect(response.headers.get("referrer-policy")).toBe("same-origin");
  const html = await response.text();
  expect(lookup).not.toHaveBeenCalled();
  expect(html).toContain("cloud-panel-page");
  expect(html).not.toContain('id="cloud-shell-data"');
  // The panel is its own island with v1's frame, and its chat pane keeps the class its container query reads.
  expect(html).toContain('data-file="AssistantPanel.island.tsx"');
  expect(html).not.toContain('data-file="AssistantWorkspace.island.tsx"');
  expect(html).toContain("assistant-chat-pane");
  // The panel is v2 (PanelLayout ui="v2") without a sidebar: its chats are one step away in "All chats" below.
  expect(html).toContain('data-ui="v2"');
  expect(html).toContain('data-k2-part="Workspace"');
  // History stays in the panel. The separate full-view link opens the host window.
  expect(html).toContain("Open in Gustav");
  expect(html).not.toContain("assistant-starters");
  const allChats = /<a[^>]*assistant-panel-link[^>]*>/.exec(html)?.[0] ?? "";
  expect(allChats).toContain('href="/app/assistant"');
  expect(allChats).toContain('target="_top"');
});

test("a panel conversation selector does not bypass ownership or fall back to another chat", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  const lookup = spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null);
  spies.push(lookup);
  const response = await request("https://cloud.example.test/app/assistant/panel?conversation=foreign");
  expect(response.status).toBe(404);
  expect(lookup).toHaveBeenCalledWith({ shortId: "foreign", ownerUserId: user.id });
  expect(await response.text()).not.toContain(chat.title);
});

test("the panel names the place's Code from the first paint, through the place's own reader", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
  );
  spies.push(spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null));
  const mailbox = { type: "mail.mailbox", id: "m_info" };
  spies.push(
    spyOn(capabilityServer, "getCapabilityCatalogApp").mockResolvedValue({
      ok: true,
      data: {
        appId: "mail",
        appName: "Mail",
        appIcon: "ti ti-mail",
        appDescription: "Mail.",
        manifest: {
          protocolVersion: 2,
          appId: "mail",
          manifestHash: "a".repeat(64),
          types: [{ localId: "mailbox", title: "Mailbox", description: "A mailbox.", icon: "ti ti-mail", reader: "mailbox.read" }],
          queries: [
            {
              localId: "mailbox.read",
              title: "Read mailbox",
              description: "Read one mailbox.",
              inputSchema: {},
              dataSchema: {},
              schemaHash: "b".repeat(64),
              openWorld: false,
            },
          ],
          actions: [],
          commands: [],
        },
      },
    }),
  );
  codeInvoke.mockImplementation(async (invocation, schema) => {
    const data =
      invocation.appId === "mail"
        ? { view: { title: "info@example.test" } }
        : invocation.capabilityId === "code.list"
          ? {
              items: [{ ...codeItem, id: "c_info01", title: "Sort requests", owner: { kind: "resource", ref: mailbox } }],
              nextCursor: null,
            }
          : { items: [], nextCursor: null };
    const links = invocation.appId === "mail" ? [{ rel: "open" as const, href: "/app/mail/m/info" }] : undefined;
    return { ok: true, data: { data: schema.parse(data), ...(links ? { links } : {}) } };
  });
  const context = { v: 1, seq: 1, pageId: "88888888-8888-4888-8888-888888888888", app: "mail", scope: mailbox };
  const html = await (
    await request(`https://cloud.example.test/app/assistant/panel?cloud_panel_context=${encodeURIComponent(JSON.stringify(context))}`)
  ).text();
  expect(codeInvoke).toHaveBeenCalledWith(
    { appId: "core", capabilityId: "code.list", kind: "query", input: { owner: { kind: "resource", ref: mailbox }, limit: 20 } },
    expect.anything(),
    expect.anything(),
  );
  expect(html).toContain("Sort requests");
  expect(html).toContain("of info@example.test");
  expect(html).toContain("Open Mailbox");
  expect(html).toContain('href="/app/mail/m/info"');
});

const mailCatalog = (owners: string[]) =>
  spyOn(capabilityServer, "getCapabilityCatalogApp").mockResolvedValue({
    ok: true,
    data: {
      appId: "mail",
      appName: "Mail",
      appIcon: "ti ti-mail",
      appDescription: "Mail.",
      manifest: {
        protocolVersion: 2,
        appId: "mail",
        manifestHash: "a".repeat(64),
        types: [{ localId: "mailbox", title: "Mailbox", description: "A mailbox.", icon: "ti ti-mail", reader: "mailbox.read" }],
        queries: [
          {
            localId: "mailbox.read",
            title: "Read mailbox",
            description: "Read one mailbox.",
            inputSchema: {},
            dataSchema: {},
            schemaHash: "b".repeat(64),
            openWorld: false,
          },
        ],
        actions: [],
        commands: [],
        code: { owners },
      },
    },
  });
const quietSidebar = () =>
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [chat],
    }),
    spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null),
  );

test("a place that can own Code but has none says so in the panel; other places show nothing", async () => {
  quietSidebar();
  const mailbox = { type: "mail.mailbox", id: "m_info" };
  const catalog = mailCatalog(["mailbox"]);
  spies.push(catalog);
  codeInvoke.mockImplementation(async (invocation, schema) => {
    const data = invocation.appId === "mail" ? { view: { title: "info@example.test" } } : { items: [], nextCursor: null };
    return {
      ok: true,
      data: {
        data: schema.parse(data),
        ...(invocation.appId === "mail" ? { links: [{ rel: "open" as const, href: "/app/mail/m/info" }] } : {}),
      },
    };
  });
  const context = { v: 1, seq: 1, pageId: "88888888-8888-4888-8888-888888888888", app: "mail", scope: mailbox };
  const panel = `https://cloud.example.test/app/assistant/panel?cloud_panel_context=${encodeURIComponent(JSON.stringify(context))}`;
  const html = await (await request(panel)).text();
  expect(html).toContain("info@example.test has no Code yet.");
  expect(html).toMatch(/data-variant="ai"[^>]*>[\s\S]*?ti-sparkles[\s\S]*?>Create</);
  catalog.mockRestore();
  spies.push(mailCatalog([]));
  expect(await (await request(panel)).text()).not.toContain("has no Code yet");
});

test("a personal Code opens at its own address with the shared Code page; a malformed ID is not found", async () => {
  quietSidebar();
  const page = spyOn(cloudSsr, "loadCodePage").mockResolvedValue({
    ...codePageFixture("overview", "en"),
    owner: { kind: "person", ref: null, title: "Weekly sales report", typeTitle: null },
    href: "/app/assistant/code/c_woche1",
  });
  spies.push(page);
  const response = await request("https://cloud.example.test/app/assistant/code/c_woche1");
  expect(response.status).toBe(200);
  expect(page).toHaveBeenCalledWith(expect.anything(), {
    owner: { codeId: "c_woche1" },
    href: "/app/assistant/code/c_woche1",
    canManageOwner: false,
    ui: "v2",
  });
  const html = await response.text();
  // v2: the server draws the shared Code page itself (mockup code-ueberall v4, host Gustav), no loading surface first.
  expect(html).toMatch(/class="cp" data-tab="overview"/);
  expect(html).toMatch(/<h1[^>]*>Weekly sales report<\/h1>/);
  // Gustav adds no head of its own: the page's head names the Code once, "Your Code" under it, the platform's tabs.
  expect(html).toContain('<p class="cp-place">Your Code</p>');
  expect(html).not.toContain("k2-pane-back-name");
  expect(html).toMatch(/<nav class="cp-tabs" aria-label="Parts of this Code"/);
  expect(html).toContain('href="/app/assistant/code/c_woche1?tab=routes"');
  const seed = codeSeed(html);
  expect(seed).toMatchObject({ open: true, detail: { href: "/app/assistant/code/c_woche1", owner: { title: "Weekly sales report" } } });
  // The sidebar marks Code while a Code is open.
  expect(html).toMatch(/href="\/app\/assistant\?code=1"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/app\/assistant\?code=1"/);
  expect((await request("https://cloud.example.test/app/assistant/code/not-a-code")).status).toBe(404);
  // Without a Code to show the page draws no head: the way back names the Code instead, so the name stays on the page.
  for (const state of ["error", "no-access"] as const) {
    page.mockResolvedValue({
      ...codePageFixture(state, "en"),
      owner: { kind: "person", ref: null, title: "Weekly sales report", typeTitle: null },
      href: "/app/assistant/code/c_woche1",
    });
    const failed = await (await request("https://cloud.example.test/app/assistant/code/c_woche1")).text();
    expect(failed).not.toContain("<h1");
    expect(failed).toMatch(/class="k2-pane-back-name" role="heading" aria-level="2">Weekly sales report</);
  }
});

test("the Code list loads today's timeline for each card on the server, for the person's local day", async () => {
  quietSidebar();
  setSystemTime(new Date("2026-11-14T12:00:00.000Z"));
  const day = { from: "2026-11-13T23:00:00.000Z", to: "2026-11-14T23:00:00.000Z" };
  const last = { id: "run-1", state: "succeeded", createdAt: day.from, startedAt: day.from, endedAt: day.from };
  codeInvoke.mockImplementation(async (invocation, schema) => {
    const data =
      invocation.capabilityId === "code.activity.words"
        ? {
            week: "2026-11-09T00:00:00.000Z",
            counters: { items: [], more: 0, moreText: null },
            recent: [],
            timeline: { ...day, marks: [{ at: "2026-11-14T08:00:00.000Z", state: "succeeded", count: 1 }], total: 1 },
          }
        : invocation.capabilityId === "code.list"
          ? { items: [codeItem], nextCursor: null }
          : invocation.capabilityId === "code.run.list"
            ? { items: [last], nextCursor: null }
            : { items: [], nextCursor: null };
    return { ok: true, data: { data: schema.parse(data) } };
  });
  const html = await (await request("https://cloud.example.test/app/assistant?code=1")).text();
  const seed = codeSeed(html);
  expect(seed?.page?.items[0]).toMatchObject({
    id: "c_week01",
    lastRun: last,
    extras: { runs: [last], activity: { timeline: { total: 1 } } },
  });
  const list = renderSeeded(AssistantAppsV2, { userId: user.id, timeZone: "UTC", initial: seed?.page, onCreateInChat: () => {} });
  expect(list).toContain('href="/app/assistant/code/c_week01"');
  expect(codeInvoke.mock.calls.filter(([invocation]) => invocation.capabilityId === "code.run.list")).toHaveLength(1);
  const activity = codeInvoke.mock.calls.find(([invocation]) => invocation.capabilityId === "code.activity.words");
  expect(activity?.[0].input).toEqual({
    codeId: "c_week01",
    day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    timeZone: expect.any(String),
  });
  // The old whole-day count is gone; the timeline carries the day's runs.
  expect(codeInvoke.mock.calls.some(([invocation]) => invocation.capabilityId === "code.run.count")).toBe(false);
});

test.each([
  {
    silent: "the Code of places",
    listed: true,
    words: ["Weekly sales report", "Code of places you manage could not be loaded.", "Try again"],
  },
  { silent: "any Code read", listed: false, words: ["Your automations could not be loaded.", "Retry"] },
])("a Core that never answers $silent holds the Code list for six seconds at most, then the page says so", async ({ listed, words }) => {
  quietSidebar();
  // The page's own limit runs out as soon as Core stays silent, so the test waits for no clock.
  const limit = new AbortController();
  const limits = spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  spies.push(limits);
  const silence = (signal: AbortSignal | undefined) =>
    new Promise<never>((_, reject) => {
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      queueMicrotask(() => limit.abort(new DOMException("The operation timed out.", "TimeoutError")));
    });
  if (listed) mockCodeQueries([codeItem]);
  else
    codeInvoke.mockImplementation((_invocation, _schema, caller) =>
      silence(caller.signal).catch(() => ({ ok: false, error: { code: "APP_UNAVAILABLE", message: "Core is unavailable", status: 503 } })),
    );
  spies.push(
    spyOn(server.codeOverview, "managed").mockImplementation((_input, caller) => silence(caller.signal)),
    spyOn(server.codeOverview, "days").mockImplementation((_input, caller) => silence(caller.signal)),
    spyOn(server.codeOverview, "failures").mockImplementation((_input, caller) => silence(caller.signal)),
  );
  const response = await request("https://cloud.example.test/app/assistant?code=1");
  expect(response.status).toBe(200);
  const html = await response.text();
  for (const word of words) expect(html).toContain(word);
  expect(html).not.toMatch(appsLoading);
  // Core's reads share one limit, which ends before the server closes the silent connection after ten seconds. The
  // sidebar's questions to Core stand under the same limit.
  expect(limits).toHaveBeenCalledWith(6_000);
  expect(spyOn(sidebar, "loadAssistantSidebarSnapshot").mock.calls[0]?.[1].caller.signal?.aborted).toBe(true);
});

test("Waiting for you renders the row's own list: versions from the shared questions, automations by kind, no Code of places", async () => {
  const version = {
    id: "code:v_info02",
    kind: "code_activate" as const,
    conversationId: "Chat07",
    conversationTitle: "Deliveries",
    anchor: "code-version-v_info02",
    short: "Switch on version 2",
    app: { name: "Code", icon: "ti ti-player-play" },
    createdAt: "2026-10-31T09:41:03.000Z",
  };
  const automation = {
    id: "code-attention:c_brief1",
    kind: "code_attention" as const,
    conversationId: "",
    conversationTitle: null,
    anchor: "",
    short: "Morning briefing needs a secret",
    reason: "secret" as const,
    href: "/app/assistant/code/c_brief1?tab=secrets",
    app: { name: "Code", icon: "ti ti-code" },
    createdAt: "2026-10-31T09:42:03.000Z",
  };
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [version, automation], count: 2 },
      conversations: [chat],
    }),
    spyOn(ai.aiConversations, "getConversationByShortId").mockResolvedValue(null),
  );
  codeInvoke.mockImplementation(async (invocation, schema) => {
    const input = invocation.input as { kind?: string } | undefined;
    const data =
      invocation.capabilityId === "ai.open_questions" && input?.kind === "code_attention"
        ? { count: 1, items: [automation] }
        : { items: [], nextCursor: null };
    return { ok: true, data: { data: schema.parse(data) } };
  });
  const html = await (await request("https://cloud.example.test/app/assistant?approvals=1")).text();
  expect(html).not.toContain('data-k2-part="Done"');
  // The server renders every section the row counts, so nothing appears after the first paint.
  expect(html).toContain("Versions");
  expect(html).toContain("Switch on version 2");
  expect(html).toContain("in Deliveries");
  expect(html).toContain("Automations");
  expect(html).toContain("Morning briefing needs a secret");
  expect(html).not.toContain("Code you administer");
  expect(codeInvoke.mock.calls.some(([invocation]) => invocation.capabilityId === "code.attention.list")).toBe(false);
});

test("live dictation availability reaches the composer only when the platform allows it for this person", async () => {
  spies.push(
    spyOn(sidebar, "loadAssistantSidebarSnapshot").mockResolvedValue({
      counts: { unread: 0, needsAttention: 0, places: { total: 0, unread: 0, needsAttention: 0 }, hasArchived: false },
      projects: [],
      doneCount: 0,
      questions: { items: [], count: 0 },
      conversations: [],
    }),
  );
  const status = spyOn(ai, "getLiveDictationStatus").mockResolvedValue({ available: true });
  spies.push(status);
  const html = await (await request("https://cloud.example.test/app/assistant")).text();
  expect(status).toHaveBeenCalledWith({ type: "user", userId: user.id });
  // The island props carry the flag; the status asks for this person's own access subject.
  expect(html).toContain('"liveDictationAvailable"');
});
