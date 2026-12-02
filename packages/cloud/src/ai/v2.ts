/** AI parts for pages built with `@k2b/ui/v2`, under the names of `@k2b/cloud/ai/ui`. A separate entry, so v1 pages load no v2. */

// The dialogs of a message's actions on v2, for `AiChatActions.messageDialogs`: each loads with its first press.
export { messageDialogsV2 as aiMessageDialogs } from "./chat/message-dialogs-v2-loader";
export { AiModelFieldV2 as AiModelField } from "./model-field-v2";
