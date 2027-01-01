import { describe, expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

describe("Assistant frontend contracts", () => {
  test("uses the typed JSON client and user-backed route guards", async () => {
    const [client, apiRoutes, pageRoutes] = await Promise.all([read("../api/client.ts"), read("../api/index.ts"), read("./index.ts")]);

    expect(client).toContain("api.create<ApiType>");
    expect(client).not.toMatch(/fetch\(/);
    expect(client).not.toContain("/api/ai/tasks");
    expect(apiRoutes).toContain("auth.requireUser()");
    expect(pageRoutes).toContain("auth.requireUser(ssr.access)");
  });

  test("keeps one hydration boundary and viewport-safe dialogs", async () => {
    const [chatSettings, rareDialogs] = await Promise.all([read("./v2/AssistantChatSettingsV2.tsx"), read("./rare-dialogs.ts")]);

    // The chat's settings are a v2 dialog that loads with its first press.
    expect(chatSettings).not.toContain(".island");
    expect(chatSettings).toContain('title={text("Chat Settings")}');
    expect(rareDialogs).toContain('import("./v2/AssistantChatSettingsV2")');
  });

  test("keeps Projects and chat context inside the Assistant workspace", async () => {
    const [workspace, sidebar, projectsDialog, project, context, projectSettings] = await Promise.all([
      read("./assistant-workspace.tsx"),
      read("./v2/assistant-nav.ts"),
      read("./AssistantProjectsDialog.tsx"),
      read("./AssistantProjectView.tsx"),
      read("./AssistantChatContext.tsx"),
      read("./AssistantProjectSettingsDialog.tsx"),
    ]);

    // The v2 sidebar lists Projects as a group with their deeds, and offers a new one while there is none.
    expect(sidebar).toContain("label: t().projects");
    expect(sidebar).toContain("label: t().newProject");
    expect(sidebar).not.toContain("onOpenProjects");
    expect(projectsDialog).toContain("prompts.form");
    expect(projectsDialog).not.toContain("divide-y");
    expect(projectsDialog).not.toContain("rounded-lg border");
    expect(projectsDialog).not.toContain("listProjects");
    expect(project).toContain('import { openGlobalSearch } from "@k2b/cloud/browser/search"');
    expect(project).toContain("openGlobalSearch(assistantProjectSearchOptions(props.project))");
    expect(project).toContain("copy().searchChatsIn({ project: props.project.name })");
    expect(project).not.toContain("TextInput");
    expect(project).toContain("IntersectionObserver");
    expect(project).toContain("<AssistantContextSection");
    expect(project).not.toContain("<Paper");
    expect(project).not.toContain("StatusBadge");
    expect(project).not.toContain("admin access");
    expect(project).toContain('props.project.permission !== "read"');
    expect(workspace).toContain("sendProjectMessage");
    expect(workspace).toContain("<AssistantComposer projectId=");
    expect(workspace).toContain("swapPage(assistantConversationHref");
    expect(workspace).toContain("<AssistantChatContextPlaces");
    expect(workspace).toContain('class="assistant-chat-layout"');
    expect(workspace).toContain('class="assistant-chat-messages min-h-0 overflow-hidden"');
    expect(workspace).not.toContain("<AppWorkspace.Detail");
    expect(context).toContain("AssistantChatContextContent");
    expect(context).toContain("openAssistantContextFiles");
    expect(context).toContain("assistantFileLightboxItem");
    expect(context).toContain("openAssistantKnowledgeSearch");
    expect(context).not.toContain("AssistantChatDetailPanel");
    expect(context).not.toContain("IconButton");
    expect(projectSettings).toContain("createProjectSettings");
    expect(projectSettings).toContain("<AccessEditor");
  });

  test("keeps contextual composer actions alongside shared slash commands", async () => {
    const [workspace, page, messageSearch] = await Promise.all([
      read("./assistant-workspace.tsx"),
      read("./page.tsx"),
      read("./assistant-search.ts"),
    ]);

    expect(workspace).not.toContain("type ChatCommand");
    expect(workspace).not.toContain("const slashCommands");
    expect(workspace).toMatch(/searchCommands=\{async \(query, signal, search\) => \{[\s\S]*?assistantComposerCommands\(/);
    expect(workspace).toContain("catalog.ready(query, search, locale())");
    // Autosave waits for both attachment pickers and command preparation to settle.
    expect(workspace).toContain("const composerBusy = () => composerPicking() > 0 || pendingCommandSaves() > 0;");
    expect(workspace).toContain("if (activeProject() || composerSubmitting() || composerBusy()) return;");
    expect(workspace).toContain("track: trackComposerPicking");
    expect(workspace).toContain("commandFallback={insert().fallback}");
    expect(workspace).not.toContain("type / ...");
    expect(workspace).toMatch(/<Chat\.Composer\s+addOpensCommands\b/);
    expect(workspace).not.toMatch(/menuActions\s*=/);
    expect(workspace).not.toContain("addComposerResource");
    expect(workspace).toContain("onPaste={(event) => pasteComposerContent");
    expect(workspace).toContain("cloudResourceClipboard.parse(structured, props.cloudUrl)");
    expect(workspace).toContain("createAiPastedTextFile(text)");
    expect(workspace).toContain("onShowText:");
    expect(page).toContain('coreSettings.get<string>("app.url")');
    expect(page).toContain("cloudUrl: publicCloudOrigin(appUrl)");
    // The server counts references in the text with attachments, so every limit check does too.
    expect(workspace).toContain("composerPartCount(sessionKey) >= AI_TURN_ATTACHMENT_MAX_ITEMS");
    expect(workspace).not.toMatch(/composerAttachmentsFor\([^)]*\)\.length >= AI_TURN_ATTACHMENT_MAX_ITEMS/);
    expect(workspace).toContain('id: "compact-context"');
    expect(workspace).toContain("openGlobalSearch(assistantSearchOptions(locale(), conversation))");
    expect(workspace).toContain("loadHistoryThroughSeq");
    expect(messageSearch).toContain("assistant.chat");
    expect(messageSearch).not.toContain("openSpotlightSearch");
    expect(messageSearch).not.toContain("listConversationResources");
    expect(messageSearch).not.toContain("listResources");
  });

  test("queues complete follow-up messages durably and presents one minimal connection notice", async () => {
    const workspace = await read("./assistant-workspace.tsx");

    // Sending while Gustav works queues the message; "Send now" in the queue replaced steering the running turn.
    expect(workspace).toContain('runningSubmitIntent="queue"');
    expect(workspace).toContain('input.intent === "queue"');
    expect(workspace).not.toContain('input.intent === "steer"');
    expect(workspace).not.toContain("chat.steer(");
    expect(workspace).not.toContain("onRetrySteer");
    expect(workspace).toContain('lazy(() => import("./AssistantQueueConnected"))');
    expect(workspace).toContain("chat.queueMessage");
    expect(workspace).not.toContain("queueMicrotask(() => void sendQueuedMessage");
    expect(workspace).toContain("message: t().reconnecting");
    expect(workspace).toContain('"animation-direction": "reverse"');
    expect(workspace).not.toContain("bg-red-50");
    expect(workspace).not.toContain("bg-amber-50");
  });

  test("Attach files reads from Cloud apps only within what the draft can still take", async () => {
    const workspace = await read("./assistant-workspace.tsx");

    expect(workspace).toContain("choose: () => trackComposerFileChoice(chooseComposerFiles(sessionKey()))");
    expect(workspace).toContain("aiComposerChooseMaxBytes(composerPartCount(sessionKey))");
    expect(workspace).toContain("chooseFiles({ multiple: true, accept: aiComposerFileAccept, maxTotalBytes })");
  });

  test("follows AI live updates on Core's shared live socket and streams the visible turn over SSE", async () => {
    const workspace = await read("./assistant-workspace.tsx");

    expect(workspace.match(/followAssistantLive\(liveHub/g)).toHaveLength(1);
    expect(workspace).not.toContain("streamTransport");
    expect(workspace).not.toContain("createLiveWebSocket");
    expect(workspace).not.toContain("subscribeAiStream");
  });

  test("frames structured memories as personalization", async () => {
    const [page, tabs, activity, client] = await Promise.all([
      read("./v2/AssistantPrefsV2.port.tsx"),
      read("./v2/assistant-prefs-tabs.port.tsx"),
      read("./v2/AssistantLearningActivityV2.tsx"),
      read("../api/client.ts"),
    ]);

    expect(page).toContain('label: text("Personalization")');
    expect(page).toContain("createPersonalization()");
    expect(page).toContain("openLearningActivity");
    expect(page).toContain("<SettingsBar settings={settings}");
    expect(page).toContain("settings.confirmDiscard(");
    // Adding, editing and deleting an entry ask in v2 dialogs, never in v1's prompts.
    expect(tabs).toContain('"Add personalization"');
    expect(tabs).toContain('"Edit personalization"');
    expect(tabs).toContain("<Dialog");
    expect(tabs).toContain("danger: true");
    expect(tabs).not.toContain("prompts.");
    expect(tabs).toContain("maxLength={MEMORY_MAX_CHARS}");
    expect(activity).toContain("Personalization learning activity");
    expect(activity).toContain("Repeated workflow");
    expect(activity).toContain("Cloud resource");
    expect(activity).toContain("Learning run details");
    expect(activity).toContain("<Digest");
    expect(activity).not.toContain("<Table");
    expect(client).toContain("listMemoryLearningRuns");
    expect(client).toContain("createMemory");
    expect(client).toContain("updateMemory");
    expect(client).toContain("deleteMemory");
    expect(client).not.toContain("memory?: string");
  });

  test("keeps a Skill's editor as a view of the settings' Skills tab", async () => {
    const [preferences, tabs, editor, files, client] = await Promise.all([
      read("./v2/AssistantPrefsV2.port.tsx"),
      read("./v2/assistant-prefs-tabs.port.tsx"),
      read("./v2/assistant-skill-editor.port.tsx"),
      read("./assistant-skill-files.ts"),
      read("../api/client.ts"),
    ]);

    expect(preferences).toContain('id: "skills"');
    expect(preferences).toContain("<SkillEditorView");
    expect(preferences.match(/<SettingsBar /g)).toHaveLength(1);
    expect(editor).toContain("e.settings.add(");
    expect(editor).toContain("draft.saved(await e.save(sent), sent)");
    // Enabling stays a row action in the list; the editor's own switch is the portable manual-only field.
    expect(tabs).toContain('label: text(skill.enabled ? "Disable" : "Enable")');
    expect(tabs).toContain("setSkillEnabled");
    expect(editor).toContain('text("Start only when selected")');
    expect(editor).toContain("disable-model-invocation");
    // The instructions use @k2b/ui's MarkdownEditor on purpose until v2 has a Markdown field that fits the island.
    expect(editor).toContain("<MarkdownEditor");
    expect(editor).toContain('text("Extra info")');
    expect(editor).toContain('text("Remove reference")');
    expect(editor).toContain("<AccessEditor");
    expect(editor).toContain("settings={e.settings}");
    expect(editor + tabs).not.toContain("openAccessDialog");
    expect(editor).not.toContain("prompts.");
    expect(files).toContain('file.name.toLowerCase() === "skill.md"');
    expect(files).toContain("parseAiSkillArchive");
    expect(client).toContain("listSkillAccess");
    expect(client).toContain("setSkillEnabled");
  });
});
