import { type RequestCaller, requestCaller } from "../../server/caller";
import type { RequestAuthority } from "../../server/middleware/auth";

/**
 * Whether a person sits at this kind of sign-in. An OAuth client is a program, also `cld` on the person's own computer.
 * It is only half of the answer: a session can also act through a service account.
 */
export const SIGN_IN_OF_A_PERSON = {
  session: true,
  mobile: true,
  oauth: false,
  api_key: false,
} as const satisfies Record<NonNullable<RequestCaller["credential"]>["kind"], boolean>;

/**
 * Whether a person does this themselves: they are signed in with a session of their own, in the browser or in the mobile
 * app, no service account acts for them, and no application passed the call on.
 *
 * The request must show the session it was admitted with. Cloud also runs work in the name of a person and calls it a
 * session, such as the tools of an agent; without that proof it does not count as the person.
 */
export const isInPerson = (authority: RequestAuthority): boolean => {
  const { account, credential, relayedBy, mandate } = requestCaller(authority);
  const { accessSubject: subject, credentialProof: proof } = authority;
  return (
    account.kind === "person" &&
    subject.type === "user" &&
    subject.userId === account.id &&
    !subject.delegatedByServiceAccountId &&
    credential !== null &&
    SIGN_IN_OF_A_PERSON[credential.kind] === true &&
    proof?.kind === "session" &&
    proof.userId === account.id &&
    !authority.actor.delegation &&
    relayedBy === null &&
    mandate === null
  );
};
