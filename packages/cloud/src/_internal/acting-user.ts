/**
 * The person behind a request actor, for the routes of the platform itself. An application asks `auth.getCaller(c)` or
 * `requestCaller(authority)` instead.
 *
 * Roles, display name and avatar are user properties, so features that need them still need a user, but it must come
 * **from the actor**, never from a separate context variable. `c.get("user")` drops the credential context on the way,
 * which is how a scope cap silently stops applying and how a route ends up unable to tell a session from an API key.
 *
 * For authorization, do not use these helpers at all: pass `c.get("accessSubject")` into the shared access helpers, which
 * already normalise the credential of a person to this person.
 */

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AuthContext } from "../server/middleware/auth";

type RequestActor = AuthContext["Variables"]["actor"];
type ActingUser = AuthContext["Variables"]["user"];

/** The user behind an actor: itself for a session, the person whose rights a program uses, null for an account with rights of its own. */
export const userFromActor = (actor: RequestActor | undefined): ActingUser | null => {
  if (!actor) return null;
  return actor.kind === "user" ? actor.user : actor.delegatedUser;
};

/** What `auth.requireUser()` and {@link expectUserBackedActor} answer an account without a person, with status `403`. */
export const PERSON_REQUIRED = { message: "Self-service endpoints require a user-backed actor", code: "FORBIDDEN" } as const;

/** The acting user. An account without one gets {@link PERSON_REQUIRED}, as from `auth.requireUser()`. */
export const expectUserBackedActor = <T extends AuthContext>(c: Context<T>): ActingUser => {
  const user = userFromActor(c.get("actor") as RequestActor | undefined);
  if (!user) throw new HTTPException(403, { res: Response.json(PERSON_REQUIRED, { status: 403 }) });
  return user;
};
