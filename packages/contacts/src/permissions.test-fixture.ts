import { createContactPermissions } from "./permissions";
import type { BookCaller } from "./service";

/** Each fixture entry supplies its current authority, without resolving resource keys. */
export const createBookContext = <T extends BookCaller>(caller: T) =>
  createContactPermissions({
    actor: caller.actor,
    accessSubject: caller.accessSubject,
    credentialKind: caller.actor.kind === "user" ? "session" : "api_key",
    scopes: caller.actor.kind === "service_account" ? caller.actor.scopes : [],
  });
