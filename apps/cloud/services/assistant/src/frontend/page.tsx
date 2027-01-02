import {
  aiConversations,
  aiProjects,
  aiUserPrefs,
  assistantAiSettingsState,
  getAiChatQuotas,
  getLiveDictationStatus,
  listPublicAiSkills,
  loadAiStreamState,
  loadPublicAiSkill,
  peopleAiModels,
} from "@k2b/cloud/ai";
import { buildAiMessageTimeline, collectAiWakeupLines } from "@k2b/cloud/ai/browser";
import { aiLive } from "@k2b/cloud/ai/live";
import { loadAiGatewayAccess, loadPlaceAssistant } from "@k2b/cloud/ai/server";
import { invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";
import type { AuthContext } from "@k2b/cloud/server";
import { auth, getLocale, getTimeZone, loadPendingApprovals } from "@k2b/cloud/server";
import { coreSettings } from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { getLocalizedRuntimeContext, Layout, loadCodePage, PanelLayout, readPanelContext } from "@k2b/cloud/ssr";
import { codeProjectPane } from "@k2b/cloud/ssr/code-project";
import { loadAssistantChatContextSnapshot } from "../chat-context";
import { loadAssistantChatWorkspace } from "../chat-workspace-service";
import { CODE_STATS_FIRST, loadCodeStats, loadManagedCodeRows } from "../code-list";
import { catalogPerApp, loadCodePlace } from "../code-place";
import { type CodeQueryInvoke, hasPersonalCode, loadCodeItems, loadCodeSchedule, loadCodeSummaries } from "../code-summary";
import { chatCodeVersionRefs, loadCodeVersionCards } from "../code-version-cards";
import { ssr } from "../config";
import { loadAssistantProjectContextSnapshot } from "../project-context";
import { chatSecretTitleRefs, loadSecretTitles } from "../secret-titles";
import { loadAssistantSidebarSnapshot, openQuestionsCaller, placeAppsFromCatalog } from "../sidebar";
import { loadWaitingAutomations } from "../waiting-automations";
import AssistantPanel from "./AssistantPanel.island";
import AssistantWorkspace from "./AssistantWorkspace.island";
import { assistantPrefsSkillFromHref, assistantPrefsTabFromHref } from "./assistant-navigation";
import { readAssistantPlace } from "./assistant-place";
import { loadCodeCardExtras, localDay } from "./code-overview";
import { assistantMessages } from "./messages";
import { readChatPanelCookie } from "./v2/chat-panel-state";
import { describeWakeupLine } from "./wakeup-line";

export default ssr<AuthContext>(async (c) => {
  const embedded = c.req.path === "/app/assistant/panel";
  const basePath = embedded ? "/app/assistant/panel" : "/app/assistant";
  const locale = getLocale(c);
  const timeZone = getTimeZone(c);
  const { t } = assistantMessages.resolve([locale]);
  const user = auth.getCaller(c).person;
  if (!user) return ssr.error(c, 403);
  const url = new URL(c.req.raw.url);
  // v1's list filter "At places" (`?places=1`) is the sidebar's folder "An Orten" on v2: an old address opens the page.
  if (!embedded && url.searchParams.has("places")) {
    url.searchParams.delete("places");
    return c.redirect(`${url.pathname}${url.search}`, 302);
  }
  const requestedConversationId = url.searchParams.get("conversation") ?? undefined;
  const requestedProjectId = url.searchParams.get("project") ?? undefined;
  const initialArtifactPath = url.searchParams.get("artifact");
  const approvalsOpen = url.searchParams.get("approvals") === "1" && !requestedConversationId && !requestedProjectId;
  // One personal Code at /app/assistant/code/<codeId>, shown with the shared Code page in the Code view.
  const detailCodeId = c.req.param("codeId");
  if (detailCodeId !== undefined && !/^c_[a-z0-9]{4,16}$/.test(detailCodeId)) return ssr.error(c, 404);
  const codeOpen =
    detailCodeId !== undefined ||
    (!approvalsOpen && url.searchParams.get("code") === "1" && !requestedConversationId && !requestedProjectId);
  // Gustav's settings, a view of the page only (the panel keeps its dialog).
  const prefsTab = embedded || detailCodeId !== undefined ? null : assistantPrefsTabFromHref(url.href);
  const prefsSkill = prefsTab ? assistantPrefsSkillFromHref(url.href) : null;
  const panelContext = embedded ? readPanelContext(c) : null;
  // Gustav reads Code through Core's public queries with the person's own credentials, like any application.
  const codeCaller = {
    cookie: c.req.header("cookie"),
    authorization: c.req.header("authorization"),
    locale,
    signal: c.req.raw.signal,
    requestId: c.req.header("x-request-id"),
  };
  const invokeCode: CodeQueryInvoke = (invocation, schema) => invokeCapabilityWithDataSchema(invocation, schema, codeCaller);
  const owner = { kind: "person" as const, userId: user.id };
  const panelScope = panelContext?.scope;
  const subject = { type: "user" as const, userId: user.id };
  const catalog = catalogPerApp(locale, auth.getAuthority(c));
  const identity = { actor: c.get("actor"), accessSubject: c.get("accessSubject") };
  // Gustav › Code: the person's own Code and the Code of places they manage side by side, then the runs and failures of
  // every listed Code in one read each (Core's overview: managed, days, failures once per picture). Null: unreadable.
  const loadCodeList = async () => {
    const day = { day: localDay(timeZone, new Date()), timeZone };
    const managedRead = loadManagedCodeRows(codeCaller, catalog, getLocalizedRuntimeContext(c).apps).catch(() => null);
    const listed = await loadCodeItems(invokeCode, owner).catch(() => null);
    // One history supplies both the last run and the card. Start the rows as soon as their IDs are authorized.
    const rows = Promise.all(
      (listed?.items ?? []).map(async (code) => {
        const [schedule, extras] = await Promise.all([loadCodeSchedule(invokeCode, code), loadCodeCardExtras(invokeCode, code.id, day)]);
        return { ...code, ...schedule, extras, lastRun: extras.runs ? (extras.runs[0] ?? null) : undefined };
      }),
    );
    const managed = await managedRead;
    const ownIds = (listed?.items ?? []).map((item) => item.id);
    const managedIds = (managed?.items ?? []).map((item) => item.id);
    // One batch only, so a picture costs Core's overview three reads (managed, days, failures), the budget its limiter
    // gives one render; own Code first. The browser reads the rest of a long first page after it shows.
    const first = [...ownIds, ...managedIds].slice(0, CODE_STATS_FIRST);
    const [items, stats] = await Promise.all([rows, loadCodeStats(codeCaller, first, timeZone)]);
    const own = listed ? { ...listed, items } : null;
    const only = (ids: string[]) => Object.fromEntries(ids.flatMap((id) => (stats[id] ? [[id, stats[id]] as const] : [])));
    return { own, managed: managed ? { ...managed, stats: only(managedIds) } : null, stats: only(ownIds) };
  };
  // A Project the address names, with what its view shows: its chats, its context and, for its administrators'
  // settings page, its models and access. It depends only on the address, so it loads beside everything else.
  const projectSettingsRequested = !embedded && url.searchParams.get("settings") === "1";
  const loadProject = async () => {
    if (!requestedProjectId) return null;
    const authority = auth.getAuthority(c);
    const entry = aiProjects.context(authority, c.req.raw.signal);
    const record = await aiProjects.getByShortId(requestedProjectId, entry);
    if (!record) return null;
    const view = { ...record, id: record.shortId };
    const settingsOpen = projectSettingsRequested && view.permission === "admin";
    const [chats, context, settingsSeed] = await Promise.all([
      aiConversations.listConversationsPage({ ownerUserId: user.id, projectId: record.id, page: 1, perPage: 20 }),
      loadAssistantProjectContextSnapshot(authority, { entry, record }),
      settingsOpen
        ? Promise.all([peopleAiModels(c.get("accessSubject")), aiProjects.listAccess(record.id, entry, locale)])
            .then(([models, access]) => (access ? { models, access } : null))
            .catch(() => null)
        : null,
    ]);
    return { record, view, chats, context, settingsSeed, settingsOpen };
  };
  // The live cursor comes before every read of the first view (`aiLive`): an event between the snapshot and a later
  // cursor would be lost, and the sidebar and chat would stay stale until the next one.
  const initialLiveCursor = await aiLive.cursor();
  // A chat the address names is read with everything else; without one, the page picks it from the sidebar below.
  const namedConversation =
    requestedConversationId && !requestedProjectId && !approvalsOpen && !codeOpen && !prefsTab
      ? aiConversations.getConversationByShortId({ shortId: requestedConversationId, ownerUserId: user.id })
      : null;
  // One stage for everything the first view needs that does not depend on another read (page audit 27.11.: six
  // stages one after another before).
  const [
    codePlace,
    project,
    namedChat,
    [
      settings,
      liveDictation,
      sidebar,
      appUrl,
      initialQuotas,
      approvals,
      codeListRead,
      codeExists,
      codeBlockPage,
      codeDetail,
      automations,
      placeState,
      prefsRead,
      gatewayAccounts,
      prefsSkills,
      prefsSkillRead,
    ],
  ] = await Promise.all([
    // The panel names its place from the first paint, and knows whether that place could have Code at all.
    panelScope ? loadCodePlace(panelScope, invokeCode, catalog) : undefined,
    loadProject(),
    namedConversation,
    Promise.all([
      assistantAiSettingsState(subject),
      getLiveDictationStatus(c.get("accessSubject")),
      loadAssistantSidebarSnapshot(
        { actor: c.get("actor"), accessSubject: c.get("accessSubject") },
        { locale, timeZone, caller: openQuestionsCaller(c) },
        placeAppsFromCatalog(catalog),
      ),
      coreSettings.get<string>("app.url"),
      getAiChatQuotas(subject).catch(() => null),
      // Only for the view; the sidebar counts what waits from the open questions, like the row above the field.
      approvalsOpen ? loadPendingApprovals(c, { app: "assistant" }) : undefined,
      // The list's first page when the page opens on it; otherwise only whether the person has any Code. Null: unknown.
      codeOpen && !detailCodeId ? loadCodeList() : undefined,
      codeOpen && !detailCodeId ? undefined : hasPersonalCode(invokeCode, owner.userId).catch(() => null),
      panelScope ? loadCodeSummaries(invokeCode, { kind: "resource", ref: panelScope }).catch(() => null) : undefined,
      // The shared Code page reads its Code, versions, runs and switch-on state itself and shows each failure in place.
      detailCodeId
        ? loadCodePage(c, { owner: { codeId: detailCodeId }, href: `/app/assistant/code/${detailCodeId}`, canManageOwner: false, ui: "v2" })
        : undefined,
      // The person's own Code that waits for them, read apart so older questions never push it out of its section.
      approvalsOpen ? loadWaitingAutomations(invokeCode, timeZone).catch(() => null) : undefined,
      // Gustav at a place: the same loader as navigation, so the first paint and a later switch show the same thing.
      panelScope ? loadPlaceAssistant(c, panelScope).catch(() => null) : null,
      // Gustav's settings page draws its first picture from these, as its browser reads would: the person's settings,
      // and whether the OpenAI-compatible API is on; its models are the page's own read above (`settings`). Null:
      // unreadable now, so the page reads them itself and says so.
      prefsTab ? Promise.all([aiUserPrefs.get(user.id), coreSettings.get<boolean>("ai.openai_api_enabled")]).catch(() => null) : null,
      // The service accounts of the AI gateway, for its tab. Null: unreadable now, the tab reads them and says so.
      prefsTab === "api-access" ? loadAiGatewayAccess(c).catch(() => null) : null,
      // Every settings tab shows the Skills count. The list and the head share this first read.
      prefsTab ? listPublicAiSkills(c).catch(() => null) : null,
      // A Skill's editor: the Skill, its grants and Projects. Null: unreadable now, the editor reads it and says so.
      prefsSkill && prefsSkill !== "new" ? loadPublicAiSkill(c, prefsSkill).catch(() => null) : null,
    ]),
  ]);
  const initialPrefs = prefsRead
    ? {
        prefs: prefsRead[0],
        access: prefsRead[1]
          ? { baseUrl: `${publicCloudOrigin(appUrl)}/api/ai/openai/v1`, classes: settings.classes, options: settings.options }
          : null,
        ...(gatewayAccounts ? { gatewayAccounts } : {}),
        ...(prefsSkills ? { skills: prefsSkills } : {}),
        ...(prefsSkillRead ? { skillEditor: prefsSkillRead } : {}),
      }
    : null;
  // An app that does not answer right now leaves the place to the panel, which shows "Try again" in the bar.
  const initialPlace = (() => {
    try {
      return panelScope && placeState ? readAssistantPlace(panelScope, placeState) : null;
    } catch {
      return null;
    }
  })();
  // The panel at a place opens on the person's chat there, unless the address names another one.
  const placeConversationId =
    initialPlace && (initialPlace.state === "available" || initialPlace.state === "unavailable") && !approvalsOpen && !codeOpen
      ? initialPlace.conversationId
      : null;
  const codeList = codeListRead === undefined ? undefined : codeListRead.own;
  // An unknown answer keeps "My apps & automations" in the sidebar, so a failure never hides the person's Code.
  const hasCode = codeList !== undefined ? codeList === null || codeList.items.length > 0 : codeExists !== false;
  const status = { ...settings, liveDictationAvailable: liveDictation.available };
  const { conversations } = sidebar;
  if (requestedProjectId && !project) return ssr.error(c, 404);
  const activeProject = project?.view ?? null;
  const projects = activeProject
    ? sidebar.projects.some((entry) => entry.id === activeProject.id)
      ? sidebar.projects.map((entry) => (entry.id === activeProject.id ? activeProject : entry))
      : [...sidebar.projects, activeProject]
    : sidebar.projects;
  const projectChats = project?.chats ?? null;
  const projectContext = project?.context ?? null;
  const projectSettingsOpen = project?.settingsOpen ?? false;
  const initialProjectSettingsSeed = project?.settingsSeed ?? null;

  const selectedConversationId =
    activeProject || approvalsOpen || codeOpen || prefsTab
      ? null
      : (requestedConversationId ??
        (embedded ? placeConversationId : conversations.find((conversation) => !conversation.isDone)?.shortId) ??
        null);
  // Only a chat the page picks itself waits for the sidebar; a named one came with the first stage.
  const resolvedActiveConversation = selectedConversationId
    ? selectedConversationId === requestedConversationId && namedConversation
      ? namedChat
      : await aiConversations.getConversationByShortId({ shortId: selectedConversationId, ownerUserId: user.id })
    : null;
  if (!activeProject && requestedConversationId && !resolvedActiveConversation) return ssr.error(c, 404);
  if (requestedConversationId && resolvedActiveConversation?.shortId !== requestedConversationId) {
    return c.redirect(
      resolvedActiveConversation ? `${basePath}?conversation=${encodeURIComponent(resolvedActiveConversation.shortId)}` : basePath,
      302,
    );
  }
  const activeConversation = resolvedActiveConversation ? { ...resolvedActiveConversation, unreadCompletion: false } : null;
  const initialConversations = conversations.map((conversation) =>
    conversation.id === activeConversation?.shortId ? { ...conversation, unreadCompletion: false } : conversation,
  );
  // The open chat's views and the mark that the person saw it, in one stage.
  const [initialDetail, initialTimeline, initialContext, initialTabs] = activeConversation
    ? await Promise.all([
        loadAiStreamState(activeConversation, user.id, { locale, userId: user.id }),
        aiConversations.listConversationTimeline({ conversationId: activeConversation.id }),
        // The chat was read above with this person as its owner; the views take it instead of reading it again.
        loadAssistantChatContextSnapshot(identity, activeConversation.shortId, {
          timeZone,
          locale,
          conversation: resolvedActiveConversation ?? undefined,
        }),
        loadAssistantChatWorkspace(identity, activeConversation.shortId, activeConversation),
        aiConversations.markConversationViewed({ conversationId: activeConversation.id, ownerUserId: user.id }),
      ])
    : [null, [], null, null];

  const [initialCodeVersionCards, initialSecretTitles] = initialDetail
    ? await Promise.all([
        loadCodeVersionCards(invokeCode, chatCodeVersionRefs(initialDetail.messages, initialDetail.activeTurn)),
        loadSecretTitles(invokeCode, chatSecretTitleRefs(initialDetail.messages, initialDetail.activeTurn)),
      ])
    : [[], {}];
  // The chat's alarm lines in words for the first frame; the chat writes them itself once its words loaded.
  const wakeupLines = initialDetail ? collectAiWakeupLines(buildAiMessageTimeline(initialDetail.messages)) : new Map();
  const initialWakeupLines = wakeupLines.size
    ? Object.fromEntries(
        [...wakeupLines].map(([key, line]) => [
          key,
          describeWakeupLine(line, {
            locale,
            timeZone,
            current: initialContext?.wakeups?.items,
            canConfigureAi: user.roles.includes("admin"),
          }),
        ]),
      )
    : undefined;

  const islandProps = {
    initialCodeVersionCards: initialCodeVersionCards,
    initialSecretTitles: initialSecretTitles,
    embedded: embedded,
    initialPanelContext: panelContext,
    initialPlace: initialPlace,
    initialPlaceChats: sidebar.placeChats ?? null,
    // A chat at a place opens with the list that holds it, so a reload keeps the person where they were.
    initialPlacesFilter: url.searchParams.get("places") === "1" || (!embedded && Boolean(activeConversation?.place)),
    initialQuotas: initialQuotas,
    userId: user.id,
    canConfigureAi: user.roles.includes("admin"),
    cloudUrl: publicCloudOrigin(appUrl),
    status: status,
    models: status.options,
    timeZone: timeZone,
    renderedAt: new Date().toISOString(),
    initialLiveCursor: initialLiveCursor,
    initialCounts: sidebar.counts,
    initialConversations: initialConversations,
    initialDoneCount: sidebar.doneCount,
    initialMoreConversations: sidebar.moreConversations ?? false,
    initialQuestions: sidebar.questions,
    initialConversationId: activeConversation?.shortId ?? null,
    initialArtifactPath: initialArtifactPath,
    initialWorkspaceHref: `${url.pathname}${url.search}`,
    initialDetail: initialDetail
      ? {
          conversation: initialDetail.conversation,
          messages: initialDetail.messages,
          hasMoreMessages: initialDetail.hasMoreMessages ?? false,
          activeTurn: initialDetail.activeTurn,
          timeline: initialTimeline,
        }
      : null,
    initialContext: initialContext,
    initialWakeupLines: initialWakeupLines,
    initialTabs: activeConversation && initialTabs ? { chatId: activeConversation.shortId, snapshot: initialTabs } : null,
    initialChatPanel: readChatPanelCookie(c.req.header("cookie")),
    projects: projects,
    initialProject: activeProject,
    initialProjectChats: projectChats
      ? {
          ...projectChats,
          items: projectChats.items.map((chat) => ({ ...chat, id: chat.shortId, projectId: activeProject!.id })),
        }
      : null,
    initialProjectContext: projectContext,
    approvals: { ...(approvals !== undefined ? { page: approvals } : {}), open: approvalsOpen },
    initialPrefsTab: prefsTab,
    initialPrefsSkill: prefsSkill,
    initialPrefs,
    // A Project's settings are its administrators' page on v2; the panel and everyone else get the Project.
    initialProjectSettings: projectSettingsOpen,
    initialProjectSettingsSeed,
    code: {
      has: hasCode,
      open: codeOpen,
      ...(codeListRead !== undefined ? { page: codeListRead.own, managed: codeListRead.managed, stats: codeListRead.stats } : {}),
      ...(codeDetail
        ? { detail: codeDetail, detailPane: codeProjectPane(codeDetail, { label: t.myCode, href: "/app/assistant?code=1" }, locale) }
        : {}),
    },
    ...(automations !== undefined ? { initialAutomations: automations } : {}),
    initialCodeBlock: panelScope && codeBlockPage !== undefined ? { ref: panelScope, page: codeBlockPage, place: codePlace } : null,
  };
  // The panel and the page are two islands, each with only its own frame; each is written out, so SSR marks it.
  const workspace = () => (embedded ? <AssistantPanel {...islandProps} /> : <AssistantWorkspace {...islandProps} />);
  if (embedded)
    return () => (
      <PanelLayout c={c} ui="v2" title={t.assistant}>
        {workspace()}
      </PanelLayout>
    );
  return () => (
    <Layout c={c} fullPage ui="v2" title={[{ title: t.start, href: "/" }, { title: t.assistant }]}>
      {workspace()}
    </Layout>
  );
});
