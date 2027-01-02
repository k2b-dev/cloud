import type { CapabilityExecutionContext, RequestActor, ServiceAccount } from "@k2b/cloud/contracts";
import type { AccessSubject } from "@k2b/cloud/server";
import { factsOfSort, type StoredSort } from "../../../../../../scripts/fixtures/service-account-facts";
import { adminFixtureIdentity } from "../store/admin-identity.test-fixture";
import { scopeFromAuthority } from "./access-control";

/** The scope of a request that arrived with this actor, for tests that call the service. */
export const accessScopeFor = (actor: RequestActor, accessSubject: AccessSubject) =>
  scopeFromAuthority({
    actor,
    accessSubject,
    credentialKind: actor.delegation
      ? "invocation"
      : actor.kind === "user"
        ? actor.oauthScopes
          ? "oauth"
          : "session"
        : actor.credentialId
          ? "api_key"
          : "oauth",
    scopes: actor.kind === "user" ? [...(actor.oauthScopes ?? [])] : actor.scopes,
  });

/** Who asks, as the services that check the base themselves take it. */
export const identityOf = (actor: RequestActor, accessSubject: AccessSubject) => ({
  actor,
  accessSubject,
  scope: accessScopeFor(actor, accessSubject),
});
export const personIdentity = (id: string) => {
  const { actor, accessSubject } = adminFixtureIdentity(id, false);
  return identityOf(actor, accessSubject);
};

export const userScope = (id: string) => {
  const identity = adminFixtureIdentity(id, false);
  const scope = accessScopeFor(identity.actor, identity.accessSubject);
  if (!scope.ok || !("user" in scope.data)) throw new Error("Missing user scope");
  return scope.data;
};
/** What Cloud knows about the account of an object, such as `pulse.source` with the short ID of the source. */
export const accountOf = (type: string, id: string) => ({
  owner: { kind: "resource" as const, ref: { type, id } },
  access: "own" as const,
  managedBy: { appId: "pulse", for: null },
});
export const machineScope = (
  id: string,
  sort: StoredSort | Pick<ServiceAccount, "owner" | "access" | "managedBy">,
  scopes: string[],
  binding?: { resourceType: string; resourceId: string },
) => {
  const serviceAccount: ServiceAccount = {
    id,
    name: "Pulse fixture",
    ...(typeof sort === "string" ? factsOfSort(sort) : sort),
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: null,
    appId: binding ? "pulse" : null,
    resourceType: binding?.resourceType ?? null,
    resourceId: binding?.resourceId ?? null,
    ...(binding ? accountOf(`pulse.${binding.resourceType}`, binding.resourceId) : {}),
  };
  const scope = accessScopeFor(
    { kind: "service_account", serviceAccount, delegatedUser: null, scopes },
    { type: "service_account", serviceAccountId: id },
  );
  if (!scope.ok || !("subject" in scope.data)) throw new Error("Missing machine scope");
  return scope.data;
};
export const withAuthority = (context: CapabilityExecutionContext): CapabilityExecutionContext => {
  const { actor, accessSubject } = context;
  return {
    ...context,
    authority: { actor, accessSubject, credentialKind: "invocation", scopes: actor.kind === "user" ? [] : actor.scopes },
  };
};
