import { AI_RESOURCE_PRESENTATION_TIMEOUT_MS } from "@k2b/cloud/ai/browser";
import type { CloudResourceRef } from "@k2b/cloud/contracts/resource-reference";
import { resolveAssistantCloudResource } from "../frontend/AssistantContextContent";

/** Use the current reader, never a stored tool result's title or route. */
export const readPresentedResource = async (ref: CloudResourceRef, signal?: AbortSignal) => {
  // Match the server presentation reader's shared 15-second request budget.
  const budget = AbortSignal.timeout(AI_RESOURCE_PRESENTATION_TIMEOUT_MS);
  const resolved = await resolveAssistantCloudResource(ref, undefined, signal ? AbortSignal.any([signal, budget]) : budget);
  if (!resolved.presentation) throw new Error("Resource unavailable");
  return resolved.presentation;
};
