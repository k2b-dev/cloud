import { type RequestCaller, requestCaller } from "@k2b/cloud/server";
import type { ChatContext } from "./access";

/**
 * Which account acts, and the person whose rights apply. Without the sign-in, because not every context of Chat keeps it:
 * a notification, for example, is made for a person who did not ask for it.
 */
export const callerOf = ({
  actor,
  accessSubject,
}: Pick<ChatContext, "actor" | "accessSubject">): Pick<RequestCaller, "account" | "person"> =>
  requestCaller({ actor, accessSubject, credentialKind: "invocation", scopes: [] });
