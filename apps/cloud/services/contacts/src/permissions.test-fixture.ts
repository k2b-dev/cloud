import { type RequestAuthority, type RequestCaller, requestCaller } from "@k2b/cloud/server";
import { createContactPermissions } from "./permissions";
import type { BookCaller } from "./service";

const authorityOf = ({ actor, accessSubject }: BookCaller): RequestAuthority => ({
  actor,
  accessSubject,
  credentialKind: actor.kind === "user" ? "session" : "api_key",
  scopes: actor.kind === "service_account" ? actor.scopes : [],
});

/** Each fixture entry supplies its current authority, without resolving resource keys. */
export const createBookContext = <T extends BookCaller>(caller: T) => createContactPermissions(authorityOf(caller));

/** The account and the person behind a fixture caller, as a route or a capability reads them. */
export const callerOf = (caller: BookCaller): RequestCaller => requestCaller(authorityOf(caller));
