import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { venuePermissions } from "./access-control";
export const testUser = (id: string, suffix: string): User => ({
  id,
  uid: `venue-capability-${suffix}`,
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Venue",
  sn: "Capability",
  displayName: "Venue Capability",
  mail: `venue-capability-${suffix}@example.test`,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});

export const venueTestPermissions = (id: string) =>
  venuePermissions({
    actor: { kind: "user", user: testUser(id, id) },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  });
export const withAuthority = (context: CapabilityExecutionContext): CapabilityExecutionContext => ({
  ...context,
  authority: {
    actor: context.actor,
    accessSubject: context.accessSubject,
    credentialKind: "invocation",
    scopes: context.actor.kind === "service_account" ? context.actor.scopes : [],
  },
});
