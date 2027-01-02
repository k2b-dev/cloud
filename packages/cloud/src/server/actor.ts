/**
 * Deriving the acting user from a request actor.
 *
 * Roles, display name and avatar are user properties, so features that need
 * them still need a user — but it must come **from the actor**, never from a
 * separate context variable. `c.get("user")` drops the credential context on
 * the way, which is how a scope cap silently stops applying and how a route
 * ends up unable to tell a session from an API key.
 *
 * For authorization, do not use these helpers at all: pass
 * `c.get("accessSubject")` into the shared access helpers, which already
 * normalises a user-delegated credential to its user.
 */

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AuthContext } from "./middleware/auth";

type RequestActor = AuthContext["Variables"]["actor"];
type ActingUser = AuthContext["Variables"]["user"];

/** The user behind an actor: itself for a session, the delegate for a user-bound credential, null for a resource-bound one. */
export const userFromActor = (actor: RequestActor | undefined): ActingUser | null => {
  if (!actor) return null;
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};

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

/** Same, read off the request context. */
export const getUserBackedActor = <T extends AuthContext>(c: Context<T>): ActingUser | null =>
  userFromActor(c.get("actor") as RequestActor | undefined);

/** What `auth.requireUser()` and {@link expectUserBackedActor} answer an account without a person, with status `403`. */
export const PERSON_REQUIRED = { message: "Self-service endpoints require a user-backed actor", code: "FORBIDDEN" } as const;

/** The acting user. An account without one gets {@link PERSON_REQUIRED}, as from `auth.requireUser()`. */
export const expectUserBackedActor = <T extends AuthContext>(c: Context<T>): ActingUser => {
  const user = getUserBackedActor(c);
  if (!user) throw new HTTPException(403, { res: Response.json(PERSON_REQUIRED, { status: 403 }) });
  return user;
};
