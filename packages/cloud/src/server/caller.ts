import { isAccountOfObject } from "../access/service-account-facts";
import type { CloudResourceRef } from "../contracts/capabilities";
import type { User } from "../contracts/shared";
import { originalSignIn } from "../services/identity/invocation-authority";
import { serviceAccountAccess } from "../services/service-accounts";
import { signedInScopes } from "./credential-scope";
import type { RequestAuthority, SignInLimit } from "./middleware/auth";

/**
 * Who calls, in separate facts: which account acts, whose rights apply, and how the request signed in.
 *
 * It describes the request and grants nothing. Rights are decided only by `accessSubject`.
 */
export type RequestCaller = {
  /** The account that acts. A history saves its kind and id, and `resolveDisplayNames` names it for each viewer. */
  account:
    | { kind: "person"; id: string; name: string; avatarHash: string | null }
    | {
        kind: "service_account";
        id: string;
        /**
         * What people call the account. For Code of a resource this is the title of that resource, which only people who
         * manage it may see: never save it, and show others the name from `resolveDisplayNames`. When Cloud itself checks
         * an account, nobody sees the answer, and this is the technical key of Code.
         */
        name: string;
        /** Null while nobody changed the robot that Cloud draws from the account's id. */
        avatarHash: string | null;
        /** The person the account belongs to, only for display. It never says whose rights apply. */
        ownerName: string | null;
      };
  /**
   * The person whose rights apply. Null for every service account with rights of its own, also when it belongs to a
   * person: their private things are then out of reach.
   */
  person: User | null;
  /**
   * The original sign-in. It stays the same when Cloud or an application passes the request on. Null when nobody signed
   * in: the call runs under a `mandate`, or Cloud itself checks whether this account may read the place of an event.
   */
  credential: {
    /** `session` is a browser, `mobile` the Cloud app on a paired phone. */
    kind: "session" | "mobile" | "oauth" | "api_key";
    /** The API key or the OAuth client. Null for `session` and `mobile`. */
    id: string | null;
    /** Upper limit of this sign-in. Null means no limit; an empty list allows nothing. */
    scopes: string[] | null;
    /**
     * When the sign-in ends, not when a passed-on call does. Null for an API key without an end. The other kinds always
     * end; for them null means that the end was not passed on, for example by an older Core.
     */
    expiresAt: string | null;
  } | null;
  /**
   * The application that passed the request on, such as `core`. Set exactly when a request arrived as a Cloud
   * invocation: Core forwards a capability call, a search, a widget or an administration call to this application, or
   * another application asks this one. Null when the browser, phone or program sent the request here itself, and when
   * Cloud itself checks an account.
   */
  relayedBy: string | null;
  /** The lasting order behind the call, such as an approved version of Code. */
  mandate: { id: string; revision: number } | null;
  /**
   * How much the sign-in allowed that gave this order, a program (`oauth`) or a key (`api_key`). Only beside a `mandate`,
   * and null when there is no limit. Cloud applies it wherever it asks about scopes, so an application only shows it.
   */
  signInLimit: SignInLimit | null;
};

/** The only place that derives these facts, so they cannot contradict the authority that the request was admitted with. */
export const requestCaller = (authority: RequestAuthority): RequestCaller => {
  const { actor } = authority;
  // Without provenance Cloud asks itself, such as whether an account may read the place of an event.
  const relay = authority.credentialKind === "invocation" ? actor.delegation : undefined;
  const signedInWith = relay ? relay.credentialKind : authority.credentialKind;
  const access = actor.kind === "user" ? "owner" : serviceAccountAccess(actor.serviceAccount);
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  const userName = user && (user.displayName || user.uid);

  let credential: RequestCaller["credential"] = null;
  if (signedInWith !== "mandate" && signedInWith !== "invocation") {
    const signIn = originalSignIn(authority);
    const mobile = signedInWith === "session" && actor.sessionKind === "app";
    const keyId = actor.kind === "service_account" ? actor.credentialId : null;
    const unlimited = signedInWith === "session" || signedInScopes(authority) === null;
    credential = {
      kind: mobile ? "mobile" : signedInWith,
      id: (signedInWith === "oauth" ? signIn.oauthClientId : keyId) ?? null,
      scopes: unlimited ? null : [...authority.scopes],
      expiresAt: signIn.expiresAt ?? null,
    };
  }

  return {
    account:
      actor.kind === "user"
        ? { kind: "person", id: actor.user.id, name: actor.user.displayName || actor.user.uid, avatarHash: actor.user.avatarHash }
        : {
            kind: "service_account",
            id: actor.serviceAccount.id,
            name: actor.serviceAccount.title ?? actor.serviceAccount.name,
            avatarHash: actor.serviceAccount.avatarHash ?? null,
            ownerName: userName ?? actor.serviceAccount.ownerPerson?.name ?? null,
          },
    person: access === "owner" ? user : null,
    credential,
    relayedBy: relay?.callingAppId ?? null,
    mandate: relay?.mandateId && relay.mandateRevision ? { id: relay.mandateId, revision: relay.mandateRevision } : null,
    signInLimit: relay?.signInLimit ? { kind: relay.signInLimit.kind, scopes: [...relay.signInLimit.scopes] } : null,
  };
};

/**
 * The object that the calling account belongs to and ends with, such as the mailbox of an API key. Null for a person and
 * for every other account, also for that of a Code. It grants nothing, and it does not say whether the account may use other
 * objects: the application decides that in the `binding` of its grant rule. To keep the account at its object, compare the
 * two there.
 */
export const objectOfAccount = ({ actor }: RequestAuthority): CloudResourceRef | null => {
  if (actor.kind === "user" || !isAccountOfObject(actor.serviceAccount)) return null;
  const { owner } = actor.serviceAccount;
  // Null would say that the account belongs to no object. Every account that Cloud loads names it.
  if (owner?.kind !== "resource") throw new Error("The service account of an object does not name its object");
  return owner.ref;
};
