import { type AccessSubject, createPermissionContext, type RequestAuthority } from "@k2b/cloud/server";
import { factsOfSort } from "../../../../../scripts/fixtures/service-account-facts";
import type { SpaceRequest } from "./permissions";

export function withAuthority<T extends Pick<RequestAuthority, "actor" | "accessSubject">>(context: T) {
  const { actor, accessSubject } = context;
  const authority: RequestAuthority = {
    actor,
    accessSubject,
    credentialKind: actor.kind === "user" ? "session" : "api_key",
    scopes: actor.kind === "service_account" ? actor.scopes : [],
  };
  return { ...context, authority };
}

export function testAuthority(subject: AccessSubject, boundSpaceId?: string): RequestAuthority {
  if (subject.type === "user") {
    return withAuthority({
      actor: {
        kind: "user",
        user: {
          id: subject.userId,
          uid: "reader",
          roles: ["user"],
          provider: "local",
          profile: "user",
          givenname: "Space",
          sn: "Reader",
          displayName: "Space Reader",
          mail: "reader@example.test",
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
      accessSubject: subject,
    }).authority;
  }
  return withAuthority({
    actor: {
      kind: "service_account",
      serviceAccount: {
        id: subject.serviceAccountId,
        name: "Space worker",
        ...factsOfSort(boundSpaceId ? "resource_bound" : "agent"),
        status: "active",
        appId: boundSpaceId ? "spaces" : null,
        resourceType: boundSpaceId ? "space" : null,
        resourceId: boundSpaceId ?? null,
        createdBy: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      delegatedUser: null,
      scopes: ["admin"],
    },
    accessSubject: subject,
  }).authority;
}

export function testRequest(userId: string): SpaceRequest {
  const authority = testAuthority({ type: "user", userId });
  return { authority, permissions: createPermissionContext(authority) };
}
