import type { RequestActor, RequestAuthority } from "@k2b/cloud/server";
import type { UserFilesCall } from "../src/service/activity";
import type { FilesActor } from "../src/service/machine-access";

/** The authority with which Cloud admits such a caller. */
export const testAuthority = (actor: RequestActor): RequestAuthority => ({
  actor,
  accessSubject:
    actor.kind === "user"
      ? { type: "user", userId: actor.user.id }
      : actor.delegatedUser
        ? { type: "user", userId: actor.delegatedUser.id }
        : { type: "service_account", serviceAccountId: actor.serviceAccount.id },
  credentialKind: actor.delegation
    ? "invocation"
    : actor.kind === "user"
      ? actor.oauthScopes
        ? "oauth"
        : "session"
      : actor.credentialId
        ? "api_key"
        : "oauth",
  // Nobody signed in under a mandate, so only the actor carries the limit of its account.
  scopes: actor.kind === "user" ? [...(actor.oauthScopes ?? [])] : actor.delegation?.credentialKind === "mandate" ? [] : actor.scopes,
});
/** A caller as the services of Files get one. */
export const filesActor = (actor: RequestActor): FilesActor => ({ ...actor, authority: testAuthority(actor) });

/** Explicit transport context for service fixtures that do not enter through Hono. */
export function testCall(actor: RequestActor): UserFilesCall {
  return {
    kind: "user",
    actor: filesActor(actor),
    accessSubject: testAuthority(actor).accessSubject,
    via: "web",
    requestId: null,
    origin: null,
    invocationId: null,
    callingApp: null,
  };
}

export const testActor: RequestActor = {
  kind: "user",
  user: {
    id: "10000000-0000-4000-8000-000000000001",
    uid: "alice",
    provider: "local",
    profile: "user",
    roles: ["user"],
    givenname: "Alice",
    sn: "Example",
    displayName: "Alice",
    mail: null,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  },
};
