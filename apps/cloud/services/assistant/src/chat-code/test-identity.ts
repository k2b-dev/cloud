import type { User } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import type { ArtifactIdentity } from "./identity";

/** A person in their browser. */
export function testIdentity(id: string): ArtifactIdentity & { user: User; authority: RequestAuthority } {
  const user: User = {
    id,
    uid: "test",
    roles: [],
    provider: "local",
    profile: "user",
    givenname: "Test",
    sn: "User",
    displayName: "Test User",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
  const request = {
    credentialKind: "session",
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: id },
  } as const;
  const credentialProof = { kind: "session", userId: id, sid: "test", authEpoch: 0, expiresAt: "9999-12-31T00:00:00.000Z" } as const;
  return { ...request, authority: { ...request, credentialProof, scopes: [] }, user };
}
