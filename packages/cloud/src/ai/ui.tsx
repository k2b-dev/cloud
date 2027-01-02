export { AiTurnBlockView } from "./chat/blocks";
export { AiModelCard, type AiModelCardStop, aiModelClassLabel, aiModelClassSubtitle } from "./model-card";
export { type AiModelChooserState, aiModelBlocksSending, resolveAiModelChoice } from "./model-choice";
export { AiModelChooser, AiModelField, AiModelNote, aiModelRequestFor, aiModelUnavailableText } from "./model-chooser";
export { aiModelChooserMessages } from "./model-chooser-messages";
export { AiModelIcon, aiModelDisplayIcon } from "./model-icon";

import { latestLoopUsage, latestUsage, latestUsageSnapshot, textFromMessage } from "./chat/message-utils";

export {
  AI_COMPOSER_TEXT_MAX_CHARS,
  AI_PASTED_TEXT_ATTACHMENT_THRESHOLD,
  type AiComposerAttachment,
  type AiComposerFileResult,
  type AiComposerSendInput,
  aiChatAttachments,
  aiChatModelOptions,
  aiComposerAttachmentRecords,
  aiComposerChooseMaxBytes,
  aiComposerFileAccept,
  aiComposerImageBytes,
  aiComposerSendInput,
  aiComposerUploads,
  aiUploadAttachment,
  createAiPastedTextFile,
  readAiComposerFiles,
  shouldAttachAiPastedText,
} from "./chat/composer-adapter";
export { aiComposerDraft } from "./chat/composer-draft";
export type {
  AiChatActions,
  AiChatMessageDialogs,
  AiNegativeFeedback,
  AiTurnActionRequest,
} from "./chat/message-actions";
export { useAiChatActions } from "./chat/message-actions";
export type {
  AiForkMessageInput,
  AiRetryMessageInput,
} from "./chat/message-utils";
export { MAX_ATTACHMENTS as AI_TURN_ATTACHMENT_MAX_ITEMS } from "./chat/message-utils";
export {
  AiChatActionsProvider,
  type AiChatTimelineSession,
  type AiChatTimelineSource,
  AiChatTurnNavigator,
  type AiChatTurnNavigatorProps,
  type AiSecretRequestView,
  createAiChatTimeline,
} from "./chat/presentation";
export { CloudViewFile } from "./chat/view-block";
export type { AiWakeupLineInput, AiWakeupLinePlan } from "./chat/wakeup-plan";
// The timeline keeps a failed `code_secret` result only as one of these sentences; hosts name its outcome from them.
export { CODE_SECRET_ERRORS, CODE_SECRET_GUIDANCE } from "./code-secret-errors";

export const aiLatestUsage = latestUsage;
export const aiLatestLoopUsage = latestLoopUsage;
export const aiLatestUsageSnapshot = latestUsageSnapshot;
export const aiMessageText = textFromMessage;
