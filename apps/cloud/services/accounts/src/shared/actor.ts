import type { User } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import type { Context } from "hono";

/**
 * The person whose rights apply, for a route or page that already asked for a role or a person: only a person has a
 * role, so anything else is a route without that check.
 */
export const expectPerson = <T extends AuthContext>(c: Context<T>): User => {
  const { person } = auth.getCaller(c);
  if (!person) throw new Error("Only a person has the role that opens this route");
  return person;
};

/** Accounts' audit/service layer takes a flattened actor descriptor. */
export const toAccountsActor = (actor: User) => ({
  userId: actor.id,
  uid: actor.uid,
  roles: actor.roles,
  provider: actor.provider,
});
