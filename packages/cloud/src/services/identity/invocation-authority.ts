import { signedInScopes } from "../../server/credential-scope";
import type { RequestAuthority } from "../../server/middleware/auth";
import type { CloudInvocationClaims, InvocationAuthority } from "./invocation-token";

/**
 * The OAuth client and the end of the original sign-in, the same at every hop. After an invocation only its provenance
 * knows them: the actor's own `credentialExpiresAt` is then also cut to the short life of the invocation.
 */
export const originalSignIn = (authority: RequestAuthority): { oauthClientId?: string | null; expiresAt?: string | null } => {
  const { actor, credentialProof: proof } = authority;
  if (authority.credentialKind === "invocation")
    return { oauthClientId: actor.delegation?.oauthClientId, expiresAt: actor.delegation?.credentialExpiresAt };
  if (actor.kind === "service_account") return { oauthClientId: actor.oauthClientId, expiresAt: actor.credentialExpiresAt };
  if (proof?.kind === "session") return { expiresAt: proof.expiresAt };
  if (proof?.kind !== "oauth") return {};
  const { client_id: clientId, exp } = proof.payload;
  return {
    oauthClientId: typeof clientId === "string" ? clientId : null,
    expiresAt: typeof exp === "number" ? new Date(exp * 1_000).toISOString() : null,
  };
};

/** `null` stays `null` on the way: an application that does not know it refuses the whole call. */
const claimedScopes = (authority: RequestAuthority): string[] | null => {
  const scopes = signedInScopes(authority);
  return scopes && [...new Set(scopes)].sort();
};

export const invocationAuthorityFromRequest = (authority: RequestAuthority): InvocationAuthority => {
  if (authority.credentialKind === "invocation") {
    throw new Error("A Cloud invocation cannot be exchanged for another invocation");
  }

  if (authority.actor.kind === "user") {
    if (authority.accessSubject.type !== "user" || authority.accessSubject.userId !== authority.actor.user.id) {
      throw new Error("User request authority is inconsistent");
    }
    if (authority.credentialKind === "api_key") throw new Error("An API key must act through a service account");
    const signIn = originalSignIn(authority);
    return {
      sub: authority.actor.user.id,
      principal_type: "user",
      access_subject_type: "user",
      access_subject_id: authority.actor.user.id,
      credential_kind: authority.credentialKind,
      ...(authority.credentialKind === "session" && authority.actor.sessionKind === "app" ? { session_kind: "app" as const } : {}),
      ...(signIn.oauthClientId ? { oauth_client_id: signIn.oauthClientId } : {}),
      ...(signIn.expiresAt ? { credential_expires_at: signIn.expiresAt } : {}),
      scopes: claimedScopes(authority),
    };
  }

  const actor = authority.actor;
  if (actor.delegatedUser) {
    if (authority.accessSubject.type !== "user" || authority.accessSubject.userId !== actor.delegatedUser.id) {
      throw new Error("Delegated request authority is inconsistent");
    }
    return {
      sub: actor.serviceAccount.id,
      principal_type: "service_account",
      access_subject_type: "user",
      access_subject_id: actor.delegatedUser.id,
      delegated_user_id: actor.delegatedUser.id,
      credential_kind: authority.credentialKind,
      ...(actor.credentialId ? { credential_id: actor.credentialId } : {}),
      ...(actor.oauthClientId ? { oauth_client_id: actor.oauthClientId } : {}),
      ...(actor.credentialExpiresAt ? { credential_expires_at: actor.credentialExpiresAt } : {}),
      scopes: claimedScopes(authority),
    };
  }

  if (authority.accessSubject.type !== "service_account" || authority.accessSubject.serviceAccountId !== actor.serviceAccount.id) {
    throw new Error("Service-account request authority is inconsistent");
  }
  return {
    sub: actor.serviceAccount.id,
    principal_type: "service_account",
    access_subject_type: "service_account",
    access_subject_id: actor.serviceAccount.id,
    credential_kind: authority.credentialKind,
    ...(actor.credentialId ? { credential_id: actor.credentialId } : {}),
    ...(actor.oauthClientId ? { oauth_client_id: actor.oauthClientId } : {}),
    ...(actor.credentialExpiresAt ? { credential_expires_at: actor.credentialExpiresAt } : {}),
    scopes: claimedScopes(authority),
  };
};

/** A principal or delegation change cannot turn an existing invocation into new authority. */
export const matchesInvocationSubject = (parent: CloudInvocationClaims, current: RequestAuthority): boolean => {
  const actor = current.actor;
  const subject = current.accessSubject;
  return (
    (actor.kind === "user" ? actor.user.id : actor.serviceAccount.id) === parent.sub &&
    actor.kind === parent.principal_type &&
    subject.type === parent.access_subject_type &&
    (subject.type === "user" ? subject.userId : subject.serviceAccountId) === parent.access_subject_id
  );
};

/** Copy only authority fields, preserving every ceiling. Never relabel an invocation as a session. */
export const authorityFromParentInvocation = (parent: CloudInvocationClaims): InvocationAuthority => ({
  sub: parent.sub,
  principal_type: parent.principal_type,
  access_subject_type: parent.access_subject_type,
  access_subject_id: parent.access_subject_id,
  ...(parent.delegated_user_id ? { delegated_user_id: parent.delegated_user_id } : {}),
  credential_kind: parent.credential_kind,
  ...(parent.session_kind ? { session_kind: parent.session_kind } : {}),
  ...(parent.credential_id ? { credential_id: parent.credential_id } : {}),
  ...(parent.oauth_client_id ? { oauth_client_id: parent.oauth_client_id } : {}),
  ...(parent.credential_expires_at ? { credential_expires_at: parent.credential_expires_at } : {}),
  scopes: parent.scopes && [...parent.scopes],
  ...(parent.mandate_id
    ? {
        mandate_id: parent.mandate_id,
        mandate_revision: parent.mandate_revision,
        workload_type: parent.workload_type,
        workload_id: parent.workload_id,
        ...(parent.workload_run ? { workload_run: parent.workload_run } : {}),
        ...(parent.workload_trigger !== undefined ? { workload_trigger: parent.workload_trigger } : {}),
        ...(parent.workload_event ? { workload_event: parent.workload_event } : {}),
      }
    : {}),
});
