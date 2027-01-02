import { userFromActor } from "../../_internal/acting-user";
import type { RequestActor } from "../../contracts/shared";
import type { AuditActor } from "./index";

/** Who acts, as an entry of the audit log stores it: the account by its id, and the person whose rights apply. Never a name of an account. */
export const auditActorOf = (actor: RequestActor | null | undefined): AuditActor | null => {
  if (!actor) return null;
  const person = userFromActor(actor);
  const account =
    actor.kind === "user"
      ? { kind: "person" as const, id: actor.user.id }
      : { kind: "service_account" as const, id: actor.serviceAccount.id };
  if (!person) return { uid: account.id, roles: [], account };
  return { userId: person.id, uid: person.uid, provider: person.provider, roles: person.roles, account };
};
