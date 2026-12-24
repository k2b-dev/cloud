import type { CapabilityExecutionContext, ServiceAccount } from "@k2b/cloud/contracts";
import { adminFixtureIdentity } from "../store/admin-identity.test-fixture";
import { accessScopeFor } from "./access-control";

export const userScope = (id: string) => {
  const identity = adminFixtureIdentity(id, false);
  const scope = accessScopeFor(identity.actor, identity.accessSubject);
  if (!scope.ok || !("user" in scope.data)) throw new Error("Missing user scope");
  return scope.data;
};
export const machineScope = (
  id: string,
  kind: ServiceAccount["kind"],
  scopes: string[],
  binding?: { resourceType: string; resourceId: string },
) => {
  const serviceAccount: ServiceAccount = {
    id,
    name: "Pulse fixture",
    kind,
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
    createdBy: null,
    delegatedUserId: null,
    appId: binding ? "pulse" : null,
    resourceType: binding?.resourceType ?? null,
    resourceId: binding?.resourceId ?? null,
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
