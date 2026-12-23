import type { CapabilityActionPolicy, CapabilityAskReason } from "../contracts/capability-calls";

type DeclaredAction = { destructive: boolean; openWorld: boolean };

/** A person chose an action. Unless its policy names a reason, its declared effects decide; no policy can silence them. */
export const actionAsk = (policy: CapabilityActionPolicy | undefined, action: DeclaredAction): CapabilityAskReason | undefined =>
  policy && "ask" in policy ? policy.ask : action.destructive ? "cannot_undo" : action.openWorld ? "sends" : undefined;

/**
 * Why Cloud still asks after a person submitted a form, in chat, search and on the dashboard alike. The submission
 * decides only for an Action that asks for nothing. Deleting, sending, and any Action whose policy, live review or
 * missing approval declaration asks keeps its own approval: the form showed its fields, not the Action's proposal.
 */
export const formAsk = (
  policy: CapabilityActionPolicy | undefined,
  action: DeclaredAction & { approval?: "rememberable" | "none" },
  reviewed?: CapabilityAskReason,
): CapabilityAskReason | undefined => reviewed ?? actionAsk(policy, action) ?? (action.approval ? undefined : "app_asks");
