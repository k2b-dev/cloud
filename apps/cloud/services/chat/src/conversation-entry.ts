import { err, fail, ok, type Result } from "@k2b/cloud/server";
import {
  boundConversation,
  type ChatContext,
  type ConversationContext,
  conversationAccess,
  conversationPermissions,
  messages,
} from "./service/access";

/** Admit the conversation before cursor reads, auditing and other entry effects. */
export const resolveConversation = async (input: ChatContext & { conversationId: string }): Promise<Result<ConversationContext>> => {
  const bound = boundConversation(input.actor, input.locale);
  if (!bound.ok || (bound.data !== null && bound.data !== input.conversationId)) return fail(err.forbidden(messages(input).forbidden));
  const context = { ...input, permissions: conversationPermissions(input) };
  const access = await conversationAccess(context, "read");
  return access.ok ? ok(context) : access;
};
