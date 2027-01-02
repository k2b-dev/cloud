import {
  type AccessSubject,
  type AuthContext,
  type RequestAuthority,
  type RequestCaller,
  type RequestCredentialKind,
  requestCaller,
} from "@k2b/cloud/server";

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

/** Who asks for a chat: this request of the person. Without the request nobody asks, also when the person is known. */
export function asker(identity: ArtifactIdentity): RequestAuthority {
  const { id } = user(identity);
  const { authority } = identity;
  if (authority?.accessSubject.type !== "user" || authority.accessSubject.userId !== id) throw new ArtifactError("ACCESS_DENIED");
  return authority;
}
