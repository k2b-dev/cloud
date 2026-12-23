const URL_BASE = "http://assistant.local";

const relativeHref = (url: URL): string => `${url.pathname}${url.search}${url.hash}`;
/** A personal Code page lives at /app/assistant/code/<codeId>; a chat or Project opened from it lives at the app root. */
const leaveCodePage = (url: URL) => {
  if (!url.pathname.startsWith("/app/assistant/code/")) return;
  url.pathname = "/app/assistant";
  for (const key of ["tab", "run", "version", "activated"]) url.searchParams.delete(key);
};
export type ConversationOpenResult = "opened" | "unchanged" | "stale";

export const shouldCommitConversationNavigation = (result: ConversationOpenResult, currentHref: string, targetHref: string): boolean =>
  result === "opened" ||
  (result === "unchanged" && relativeHref(new URL(currentHref, URL_BASE)) !== relativeHref(new URL(targetHref, URL_BASE)));

/** A Project page must reopen its underlying active chat so the visible view can change back to that chat. */
export const shouldOpenProjectConversation = (
  activeProjectId: string | null | undefined,
  activeConversationId: string | null,
  targetConversationId: string,
): boolean => Boolean(activeProjectId) || activeConversationId !== targetConversationId;

export const assistantConversationHref = (currentHref: string, conversationId: string | null): string => {
  const url = new URL(currentHref, URL_BASE);
  leaveCodePage(url);
  const previousConversationId = url.searchParams.get("conversation");
  if (conversationId) url.searchParams.set("conversation", conversationId);
  else url.searchParams.delete("conversation");
  url.searchParams.delete("project");
  url.searchParams.delete("approvals");
  url.searchParams.delete("code");
  url.searchParams.delete("q");
  if (previousConversationId !== conversationId) {
    url.searchParams.delete("artifact");
    url.searchParams.delete("workspace");
    url.searchParams.delete("message");
    url.searchParams.delete("question");
  }
  return relativeHref(url);
};

export const assistantProjectHref = (currentHref: string, projectId: string): string => {
  const url = new URL(currentHref, URL_BASE);
  leaveCodePage(url);
  url.searchParams.delete("conversation");
  url.searchParams.delete("message");
  url.searchParams.delete("question");
  url.searchParams.delete("artifact");
  url.searchParams.set("project", projectId);
  url.searchParams.delete("settings");
  url.searchParams.delete("approvals");
  url.searchParams.delete("code");
  url.searchParams.delete("q");
  return relativeHref(url);
};

export const assistantConversationIdFromHref = (href: string): string | null => new URL(href, URL_BASE).searchParams.get("conversation");

export const assistantProjectIdFromHref = (href: string): string | null => new URL(href, URL_BASE).searchParams.get("project");

/** A Project's settings on v2's page: `?project=<id>&settings=1`, so reload and Back keep them. */
export const assistantProjectSettingsHref = (currentHref: string, projectId: string): string => {
  const url = new URL(assistantProjectHref(currentHref, projectId), URL_BASE);
  url.searchParams.set("settings", "1");
  return relativeHref(url);
};
export const assistantProjectSettingsFromHref = (href: string): boolean => {
  const params = new URL(href, URL_BASE).searchParams;
  return params.has("project") && params.get("settings") === "1";
};

export const assistantArtifactHref = (currentHref: string, path: string | null): string => {
  const url = new URL(currentHref, URL_BASE);
  if (path) url.searchParams.set("artifact", path);
  else url.searchParams.delete("artifact");
  return relativeHref(url);
};

export const assistantArtifactPathFromHref = (href: string): string | null => new URL(href, URL_BASE).searchParams.get("artifact");

/** The current chat at one message, for a jump that should survive reload and Back. */
export const assistantMessageHref = (currentHref: string, messageSeq: number): string => {
  const url = new URL(currentHref, URL_BASE);
  url.searchParams.delete("question");
  url.searchParams.set("message", String(messageSeq));
  return relativeHref(url);
};

/** A chat at one of its questions, by the card's anchor: a jump from "Waiting for you" that survives reload and Back. */
export const assistantQuestionHref = (currentHref: string, conversationId: string, anchor: string): string => {
  const url = new URL(assistantConversationHref(currentHref, conversationId), URL_BASE);
  url.searchParams.delete("message");
  url.searchParams.set("question", anchor);
  return relativeHref(url);
};

/** The question a chat was opened at; anchors are tool block ids. */
export const assistantQuestionAnchorFromHref = (href: string): string | null => {
  const value = new URL(href, URL_BASE).searchParams.get("question");
  return value && value.startsWith("tool-") && value.length <= 256 ? value : null;
};

/** Message sequence links remain valid across reloads and history navigation. */
export const assistantMessageSeqFromHref = (href: string): number | null => {
  const value = new URL(href, URL_BASE).searchParams.get("message");
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const seq = Number(value);
  return Number.isSafeInteger(seq) ? seq : null;
};

/** The Assistant's approvals view: `?approvals=1`, without a chat or project, so reload and Back keep it. */
export const ASSISTANT_APPROVALS_HREF = "/app/assistant?approvals=1";

export const assistantApprovalsOpenFromHref = (href: string): boolean => new URL(href, URL_BASE).searchParams.get("approvals") === "1";

/** The tabs of Gustav's settings, in their order. */
export const ASSISTANT_PREFS_TABS = ["personalization", "chat", "skills", "system-prompt", "approvals", "api-access"] as const;
export type AssistantPrefsTab = (typeof ASSISTANT_PREFS_TABS)[number];
export const assistantPrefsHref = (basePath: string, tab: AssistantPrefsTab) => `${basePath}?prefs=${tab}`;
/** One Skill's editor in the settings' Skills tab; `new` for a Skill that is not stored yet. */
export const assistantSkillHref = (basePath: string, skillId: string) => `${basePath}?prefs=skills&skill=${encodeURIComponent(skillId)}`;
/** The Skill whose editor the address opens: `?prefs=skills&skill=<id>`, or a Skill's Cloud link `?skill=<id>`. */
export const assistantPrefsSkillFromHref = (href: string): string | null =>
  assistantPrefsTabFromHref(href) === "skills" ? new URL(href, URL_BASE).searchParams.get("skill") || null : null;

/**
 * Gustav's settings on v2's page: `?prefs=<tab>`, so reload and Back keep the tab. Same precedence as the server: a
 * chat, a Project, the approvals or the Code view wins; an unknown tab is no settings view.
 */
export const assistantPrefsTabFromHref = (href: string): AssistantPrefsTab | null => {
  const params = new URL(href, URL_BASE).searchParams;
  if (params.has("conversation") || params.has("project") || params.get("approvals") === "1" || params.get("code") === "1") return null;
  // A Skill's Cloud link (`?skill=<id>`) is that Skill's editor in the Skills tab.
  const tab = params.get("prefs") ?? (params.get("skill") ? "skills" : null);
  return ASSISTANT_PREFS_TABS.find((entry) => entry === tab) ?? null;
};

/** The person's own Code: `?code=1`, without a chat or project, so reload and Back keep it. */
export const ASSISTANT_CODE_HREF = "/app/assistant?code=1";

/** Same precedence as the server: a chat, a Project or the approvals view wins over the Code list. */
export const assistantCodeOpenFromHref = (href: string): boolean => {
  const params = new URL(href, URL_BASE).searchParams;
  return params.get("code") === "1" && !params.has("conversation") && !params.has("project") && params.get("approvals") !== "1";
};
