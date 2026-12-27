import type { NotificationDefinitionMap } from "../../contracts/notification-types";

const mailAccess = Symbol("cloud.notification.mail-access");

/**
 * Records for every notification of one of the platform's own applications whether its mail carries access to an
 * account: a sign-in link or code, a password reset, or a temporary password. A kind without a decision is a type error.
 * Cloud never shows the content of a mail that carries access, and removes it once the mail is sent or given up.
 */
export const decideMailAccess = <const N extends NotificationDefinitionMap>(
  definitions: N,
  carriesAccess: { readonly [K in keyof NoInfer<N>]: boolean },
): N => {
  const decided: NotificationDefinitionMap = {};
  for (const [key, definition] of Object.entries(definitions)) {
    decided[key] = Object.freeze({ ...definition, [mailAccess]: carriesAccess[key] });
  }
  // Each definition keeps its key and its shape; only the decision, which no caller can name, is added.
  return decided as N;
};

/** The recorded decision, or `undefined` for a notification that has none. */
export const mailAccessDecision = (definition: object): boolean | undefined =>
  mailAccess in definition && typeof definition[mailAccess] === "boolean" ? definition[mailAccess] : undefined;
