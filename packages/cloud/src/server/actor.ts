import type { AuthContext } from "./middleware/auth";

type RequestActor = AuthContext["Variables"]["actor"];

/**
 * True when the actor works through the mobile app's session (directly, through an invocation or
 * in an Assistant turn started there). Such an actor must not create authority that outlives the
 * phone: sign-in methods, API keys or background mandates.
 */
export const isAppSessionActor = (actor: RequestActor | undefined): boolean => actor?.kind === "user" && actor.sessionKind === "app";

/**
 * The durable work behind an actor, for a domain's own history: the resource `<owning app>.<workload type>` that the
 * owning app's reader can present. Null for a person or credential acting directly, and for a call another app continued,
 * whose immediate caller no longer owns the work. It grants nothing; the reader decides per viewer what it shows. Any app
 * with a mandate workload and a Type of that name gets this, without the consuming app knowing it.
 */
export const actorWorkload = (actor: RequestActor | undefined): { type: string; id: string } | null => {
  const delegation = actor?.delegation;
  if (!delegation?.workloadType || !delegation.workloadId || delegation.parentInvocationId) return null;
  return {
    type: `${delegation.callingAppId}.${delegation.workloadType}`,
    id: delegation.workloadRun ? `${delegation.workloadId}~${delegation.workloadRun}` : delegation.workloadId,
  };
};
