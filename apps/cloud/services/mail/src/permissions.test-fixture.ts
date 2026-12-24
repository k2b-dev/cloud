import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
export const withAuthority = <T extends CapabilityExecutionContext>(entry: T) => ({
  ...entry,
  authority: {
    actor: entry.actor,
    accessSubject: entry.accessSubject,
    credentialKind: "invocation" as const,
    scopes: entry.actor.kind === "service_account" ? entry.actor.scopes : [],
  },
});
