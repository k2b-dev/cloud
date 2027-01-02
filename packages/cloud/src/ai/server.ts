export { giveAgentOnOpen } from "./agents/agent-on-open";
export type { AiGatewayEntry } from "./gateway";
export { loadAiGatewayAccess } from "./gateway-routes";
export { readDraftOnOpen, readRecordings } from "./message-draft-on-open";
/** Server-only place loading shared by the Assistant panel and its navigation route. */
export { loadPlaceAssistant, type PlaceAssistantState } from "./place-assistant";
export { readPrefsOnOpen } from "./prefs-on-open";
export {
  AI_RESOURCE_PRESENTATION_LIMIT,
  AI_RESOURCE_PRESENTATION_TIMEOUT_MS,
  type CloudAiPresentedResource,
  readAiResourcePresentations,
} from "./present-resources";
