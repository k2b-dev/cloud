import { ok, type Result } from "@k2b/cloud/server";
import { type ChatContext, type ConversationContext, conversationAccess, conversationPermissions } from "./service/access";

/** Admit the conversation before cursor reads, auditing and other entry effects. */
export const resolveConversation = async (input: ChatContext & { conversationId: string }): Promise<Result<ConversationContext>> => {
  const context = { ...input, permissions: conversationPermissions(input) };
  const access = await conversationAccess(context, "read");
  return access.ok ? ok(context) : access;
};
