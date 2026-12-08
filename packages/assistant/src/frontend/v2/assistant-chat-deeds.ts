import type { AiConversation, AiProject } from "@k2b/cloud/ai";
import { confirm, useToast } from "@k2b/ui/v2";
import { assistantApi } from "../../api/client";
import type { AssistantSidebarChat } from "../../sidebar";
import type { AssistantArchiveBlocker } from "../archive-blocker";
import type { AssistantLiveHub } from "../assistant-live";
import { assistantMessages } from "../messages";
import { openAssistantChatSettingsV2 } from "../rare-dialogs";
import { assistantCopyFor } from "../ui-copy";
import { assistantV2Messages } from "./assistant-v2-messages";

/**
 * How many entries a read holds, only once the server confirmed it: while the read loads, is stale, refreshes or
 * failed, an old snapshot could say 0 while messages wait, so the count is unknown and the archive question warns.
 */
export const confirmedCount = (read: {
  loading: () => boolean;
  stale: () => boolean;
  refreshing: () => boolean;
  error: () => unknown;
  data: () => readonly unknown[] | undefined;
}) => (read.loading() || read.stale() || read.refreshing() || read.error() ? undefined : read.data()?.length);

export type AssistantChatDeedsOptions = {
  basePath: string;
  locale: () => string;
  live: AssistantLiveHub;
  projects: () => readonly AiProject[];
  conversations: () => readonly AssistantSidebarChat[];
  activeConversationId: () => string | null;
  archiveBlocker: (conversation: AssistantSidebarChat) => AssistantArchiveBlocker;
  queuedMessageCount: (conversation: AssistantSidebarChat) => number | undefined;
  openConversation: (conversationId: string) => Promise<boolean>;
  /** The chat as the server saved it. */
  onUpdated: (conversation: AiConversation) => void;
  onArchived: (conversation: Pick<AssistantSidebarChat, "id">) => void;
};

/**
 * What the person does to one chat from its "…", in the sidebar, the head and a Project's chat rows: edit its name,
 * description and pin in its settings, and archive it after asking, from its menu and from its settings alike.
 */
export const createAssistantChatDeeds = (options: AssistantChatDeedsOptions) => {
  const toast = useToast();
  const t = () => assistantMessages.resolve([options.locale()]).t;
  const text = (value: string) => assistantCopyFor(options.locale()).text({ value });
  const v2 = () => assistantV2Messages.resolve([options.locale()]).t;
  const latest = (conversation: AssistantSidebarChat) =>
    options.conversations().find((item) => item.id === conversation.id) ?? conversation;

  const edit = async (conversation: AssistantSidebarChat) => {
    const blocker = options.archiveBlocker(conversation);
    const result = await openAssistantChatSettingsV2(latest(conversation), options.locale(), {
      archiveDisabled: blocker !== null,
      archiveDisabledReason: blocker === "waiting" ? t().decideBeforeArchive : blocker === "running" ? t().stopBeforeArchive : undefined,
    });
    if (!result) return;
    if (result.action === "save") {
      options.onUpdated(result.conversation);
      toast(text("Chat saved"), { status: "ok" });
    } else await archive(latest(conversation));
  };

  const archive = async (conversation: AssistantSidebarChat) => {
    // The chat comes back, its queue does not: waiting messages, also failed ones, go for good, so the question says how
    // many and its button is red. Its alarms rest meanwhile; the question names them (Gustav alarms v1, 12).
    const queued = assistantCopyFor(options.locale()).archiveQueuedMessages({ count: options.queuedMessageCount(conversation) });
    const alarms = await import("../wakeups").then((module) => module.restingWakeups(conversation.id, options.locale())).catch(() => "");
    const agreed = await confirm({
      title: v2().archiveTitle({ title: conversation.title }),
      description: [text("Remove this chat from active lists. You can restore it later from All Chats."), queued, alarms]
        .filter(Boolean)
        .join(" "),
      confirm: text("Archive chat"),
      danger: queued !== "",
    });
    if (!agreed) return;
    try {
      await assistantApi.archiveConversation(conversation.id);
      options.onArchived(conversation);
      toast(text("Chat archived"), { status: "ok" });
    } catch {
      toast(v2().archiveFailed, { status: "bad", retry: () => archive(conversation) });
    }
  };

  return { edit, archive };
};
