export type { ChatContextPanelProps, ChatContextPopupProps } from "./ChatContextPopup";

import { ChatContextPanel, ChatContextPopup } from "./ChatContextPopup";
import { ChatTaskList, ChatTasks } from "./ChatTasks";

export type { ChatTask, ChatTaskListProps, ChatTasksProps } from "./ChatTasks";

import { ChatActivityWords } from "./ChatActivityWords";
import { ChatChapters } from "./ChatChapters";
import { ChatComposer } from "./ChatComposer";
import { ChatDecision, ChatOutcome } from "./ChatDecision";
import { ChatActivity, ChatActivityToggle, ChatContextUsage, ChatMessage } from "./ChatPrimitives";
import { ChatRoot } from "./ChatRoot";
import { ChatTimeline } from "./ChatTimeline";

export type { ChatActivityWordsProps } from "./ChatActivityWords";
export type { ChatChapter, ChatChaptersProps } from "./ChatChapters";
export type {
  ChatCommand,
  ChatCommandContext,
  ChatCommandDraft,
  ChatCommandOpenResult,
  ChatCommandResult,
  ChatCommandScope,
  ChatCommandSearch,
  ChatCommandSection,
  ChatComposerPeople,
  ChatComposerProps,
  ChatComposerQuote,
  ChatComposerReply,
  ChatComposerSuggestion,
  ChatFileSelection,
  ChatPasteHandler,
  ChatPersonSuggestion,
} from "./ChatComposer";
export { ChatComposerQuotes } from "./ChatComposerQuotes";
export type { ChatDecisionProps, ChatOutcomeProps } from "./ChatDecision";
// Not a member of `Chat`: a page loads it only where a question asks for a value.
export { ChatDecisionField, type ChatDecisionFieldProps } from "./ChatDecisionField";
export type {
  ChatActivityMetaTone,
  ChatActivityProps,
  ChatActivityToggleProps,
  ChatContextUsageProps,
  ChatMessageProps,
} from "./ChatPrimitives";
export { formatChatTokens } from "./ChatPrimitives";
export type { ChatRootProps } from "./ChatRoot";
export type { ChatActivityItem, ChatMessageItem, ChatTimelineItem, ChatTimelineProps } from "./ChatTimeline";
export type {
  ChatAction,
  ChatActivityTone,
  ChatAttachment,
  ChatComposerEmoji,
  ChatComposerMicrophone,
  ChatComposerState,
  ChatContextUsageData,
  ChatDecisionAnswer,
  ChatDecisionFact,
  ChatDecisionReason,
  ChatDecisionState,
  ChatDictationState,
  ChatMention,
  ChatMessageStatus,
  ChatModelOption,
  ChatOutcomeLine,
  ChatOutcomeTone,
  ChatRole,
  ChatSubmitInput,
  ChatSubmitIntent,
  ChatUsage,
  ChatUsageSection,
} from "./types";

/**
 * Portable, controlled chat surface. Applications own storage, streaming,
 * authorization, rich message rendering, and domain actions.
 */
export const Chat = Object.assign(ChatRoot, {
  Tasks: ChatTasks,
  TaskList: ChatTaskList,
  Timeline: ChatTimeline,
  Chapters: ChatChapters,
  Message: ChatMessage,
  Activity: Object.assign(ChatActivity, { Toggle: ChatActivityToggle, Words: ChatActivityWords }),
  Composer: ChatComposer,
  ContextUsage: ChatContextUsage,
  ContextPopup: ChatContextPopup,
  ContextPanel: ChatContextPanel,
  Decision: ChatDecision,
  Outcome: ChatOutcome,
});

export { matchesChatCommand } from "./command-search";
export { reconcileChatMentions } from "./composer-document";

export { type ReactionPeopleInput, reactionPeople } from "./reaction-people";
