import type { AccessSubject, AuthContext, RequestAuthority, RequestCredentialKind } from "@k2b/cloud/server";
import { userFromActor } from "@k2b/cloud/server";

export type ArtifactIdentity = {
  /** The request itself, resolved by the middleware. It keeps the limits of the sign-in and how the person acts. */
  authority: RequestAuthority | null;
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
      | "ONLY_IN_PERSON"
      | "CONFLICT"
      | "STORAGE_FULL"
      | "INVALID_INPUT"
      | "LAST_MANAGER"
      | "TOO_MANY_REQUESTS"
      | "PUBLIC_READ_ONLY"
      | "PUBLIC_SHARING_OFF",
    /** A sentence for the person, in their language, where the code alone does not say what to do. */
    message: string = code,
  ) {
    super(message);
  }
}

export function user(identity: ArtifactIdentity) {
  const actor = userFromActor(identity.actor);
  if (!actor || identity.accessSubject.type !== "user" || identity.accessSubject.userId !== actor.id)
    throw new ArtifactError("ACCESS_DENIED");
  return actor;
}

/** Who asks for a chat: this request of the person. Without the request nobody asks, also when the person is known. */
export function asker(identity: ArtifactIdentity): RequestAuthority {
  const { id } = user(identity);
  const { authority } = identity;
  if (authority?.accessSubject.type !== "user" || authority.accessSubject.userId !== id) throw new ArtifactError("ACCESS_DENIED");
  return authority;
}
