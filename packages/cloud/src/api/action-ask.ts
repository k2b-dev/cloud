import type { CapabilityActionPolicy, CapabilityAskReason } from "../contracts/capability-calls";

/** A person chose an action. Without an explicit policy, fall back to its declared effects. */
export const actionAsk = (
  policy: CapabilityActionPolicy | undefined,
  action: { destructive: boolean; openWorld: boolean },
): CapabilityAskReason | undefined =>
  policy ? ("ask" in policy ? policy.ask : undefined) : action.destructive ? "cannot_undo" : action.openWorld ? "sends" : undefined;
