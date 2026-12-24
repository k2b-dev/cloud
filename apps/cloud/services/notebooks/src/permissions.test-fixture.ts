import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { RequestAuthority } from "@k2b/cloud/server";
import { workspaceAuthority } from "./permissions";
export const withAuthority = <T extends CapabilityExecutionContext>(entry: T) => {
  const authority: RequestAuthority = {
    actor: entry.actor,
    accessSubject: entry.accessSubject,
    credentialKind: "invocation",
    scopes: entry.actor.kind === "service_account" ? entry.actor.scopes : [],
  };
  return { ...entry, authority };
};
export const testPermissions = (id: string, admin = false) =>
  workspaceAuthority({
    actor: {
      kind: "user",
      user: {
        id,
        uid: id,
        roles: admin ? ["user", "admin"] : ["user"],
        provider: "local",
        profile: "user",
        givenname: "Test",
        sn: "Reader",
        displayName: "Test Reader",
        mail: "test@example.test",
        avatarHash: null,
        ipa: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
      },
    },
    accessSubject: { type: "user", userId: id },
    credentialKind: "session",
    scopes: [],
  });
