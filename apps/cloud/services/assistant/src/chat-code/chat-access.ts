import type { AiConversation } from "@k2b/cloud/ai";
import { CodeResourceId } from "@k2b/cloud/ai/browser";
import { z } from "zod";
import { chatToRead, chatToUse } from "../asked-chat";
import { ArtifactError, type ArtifactIdentity, asker, callerOf } from "./identity";

// Public chat id or internal UUID.
export const ChatReference = z.union([z.uuid(), CodeResourceId]);

/**
 * The chat of a call that belongs to Code, or null. `read` looks into the chat. `use` runs, writes or answers something
 * there: secrets, requests, calls of apps and results.
 */
export async function chatOfCall(reference: string, identity: ArtifactIdentity, needs: "read" | "use"): Promise<AiConversation | null> {
  if (needs === "read") return chatToRead(reference, asker(identity));
  const found = await chatToUse(reference, asker(identity), identity.locale ?? "en");
  if (found.ok) return found.data;
  if (found.error.code === "FORBIDDEN") throw new ArtifactError("ONLY_IN_PERSON", found.error.message);
  return null;
}

export async function requireToolChat(
  reference: string,
  identity: ArtifactIdentity,
  tool: string,
  needs: "read" | "use",
): Promise<AiConversation> {
  // Only a person: in the browser, in the Cloud app, or through a program they connected. No service account, also not one
  // with all rights of that person.
  if (callerOf(identity).account.kind !== "person") throw new ArtifactError("ACCESS_DENIED");
  const chat = await chatOfCall(reference, identity, needs);
  if (!chat || chat.archivedAt || (chat.allowedTools && !chat.allowedTools.includes(tool))) throw new ArtifactError("ACCESS_DENIED");
  return chat;
}
