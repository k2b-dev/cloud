import { sql } from "../runtime/clients";
import type { AiConversationOwnerInput } from "./types";

export const conversationOwner = (input: Partial<AiConversationOwnerInput>) => {
  if (input.owner !== undefined) {
    if (input.ownerUserId !== undefined) throw new Error("Supply one conversation owner, not both owner and ownerUserId.");
    if (input.owner.type === "user" && input.owner.userId) return input.owner;
    if (input.owner.type === "service_account" && input.owner.serviceAccountId) return input.owner;
    throw new Error("Conversation owner is required.");
  }
  if (!input.ownerUserId) throw new Error("Conversation owner is required.");
  return { type: "user" as const, userId: input.ownerUserId };
};

export const conversationOwnerIds = (input: Partial<AiConversationOwnerInput>) => {
  const owner = conversationOwner(input);
  return owner.type === "user" ? { userId: owner.userId, accountId: null } : { userId: null, accountId: owner.serviceAccountId };
};

export const conversationCreationOwnerFilter = (input: AiConversationOwnerInput) => {
  const owner = conversationOwner(input);
  return owner.type === "user"
    ? sql`owner_user_id = ${owner.userId}::uuid`
    : sql`owner_service_account_id = ${owner.serviceAccountId}::uuid`;
};

/** Fixed SQL identifiers only; keeping one equality lets each typed owner use its index. */
export const conversationOwnerFilter = (
  input: Partial<AiConversationOwnerInput>,
  alias: "" | "conversation" | "archived" = "",
  optional = false,
) => {
  if (optional && input.owner === undefined && input.ownerUserId === undefined) return sql`TRUE`;
  const owner = conversationOwner(input);
  const prefix = alias ? `${alias}.` : "";
  return owner.type === "user"
    ? sql`${sql.unsafe(`${prefix}created_by_user_id`)} = ${owner.userId}::uuid`
    : sql`${sql.unsafe(`${prefix}created_by_service_account_id`)} = ${owner.serviceAccountId}::uuid`;
};
