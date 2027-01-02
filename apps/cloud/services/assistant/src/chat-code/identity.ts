import { type AccessSubject, type AuthContext, type RequestCaller, type RequestCredentialKind, requestCaller } from "@k2b/cloud/server";

export type ArtifactIdentity = {
  credentialKind?: RequestCredentialKind;
  client?: string | null;
  actor: AuthContext["Variables"]["actor"];
  accessSubject: AccessSubject;
  machineExecution?: { version: number };
  machineCredential?: { reference: string; isCurrent: () => Promise<boolean> };
  conversationId?: string;
  administrative?: boolean;
  /** The request locale; access lists present Code accounts in it. */
  locale?: string;
};
export class ArtifactError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "ACCESS_DENIED"
      | "CONFLICT"
      | "STORAGE_FULL"
      | "INVALID_INPUT"
      | "LAST_MANAGER"
      | "TOO_MANY_REQUESTS"
      | "PUBLIC_READ_ONLY"
      | "PUBLIC_SHARING_OFF",
  ) {
    super(code);
  }
}

/** Which account acts, and the person whose rights apply. Without the sign-in, which not every identity keeps. */
export const callerOf = ({
  actor,
  accessSubject,
}: Pick<ArtifactIdentity, "actor" | "accessSubject">): Pick<RequestCaller, "account" | "person"> =>
  requestCaller({ actor, accessSubject, credentialKind: "invocation", scopes: [] });

/** The person whose rights apply, in the browser and in a program with all their rights. An account with own rights has none. */
export function user(identity: Pick<ArtifactIdentity, "accessSubject">): { id: string } {
  if (identity.accessSubject.type !== "user") throw new ArtifactError("ACCESS_DENIED");
  return { id: identity.accessSubject.userId };
}
