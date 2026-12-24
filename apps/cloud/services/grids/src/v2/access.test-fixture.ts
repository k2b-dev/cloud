import type { RequestAuthority } from "@k2b/cloud/server";
import { baseCaller } from "./access";

export function testCaller({ actor, accessSubject }: Pick<RequestAuthority, "actor" | "accessSubject">) {
  return baseCaller({
    actor,
    accessSubject,
    credentialKind: actor.kind === "user" ? "session" : "api_key",
    scopes: actor.kind === "service_account" ? actor.scopes : [],
  });
}

// Long-lived fixture identities issue separate requests, including across meterSql pool changes.
export function testIdentity(identity: Pick<RequestAuthority, "actor" | "accessSubject">) {
  const { actor, accessSubject, authority } = testCaller(identity);
  return {
    actor,
    accessSubject,
    authority,
    get permissions() {
      return baseCaller(authority).permissions;
    },
  };
}
