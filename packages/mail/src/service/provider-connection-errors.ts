import { err, i18n, type ServiceError } from "@k2b/stdlib";

/**
 * Why a mail server connection could not be confirmed. Each reason has Mail's own words; the mail server's answer
 * follows as it sent it, so a mailbox administrator can act on it. Mail's English sentence never follows a German one.
 */
const providerConnectionMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      loginUnavailable: "The mail server could not complete the login for now. Try again in a moment.",
      authentication: "The mail server refused the login. Check the user name and password.",
      tls: "The mail server's TLS connection could not be confirmed. Check the server, port and encryption.",
      connect: "Mail cannot reach the mail server. Check the server and port.",
      endpoint: "Mail cannot use this server. Check its name: it must be valid and publicly reachable.",
      endpointLookup: "The server's name could not be looked up for now. Try again in a moment.",
      verification: "Mail could not confirm the connection to the mail server.",
      answer: ({ head, answer }: { head: string; answer: string }) => `${head} The mail server answered: ${answer}`,
    },
    de: {
      loginUnavailable: "Der Mailserver konnte die Anmeldung gerade nicht abschließen. Versuche es gleich erneut.",
      authentication: "Der Mailserver hat die Anmeldung abgelehnt. Prüfe Benutzername und Passwort.",
      tls: "Die TLS-Verbindung zum Mailserver konnte nicht bestätigt werden. Prüfe Server, Port und Verschlüsselung.",
      connect: "Mail erreicht den Mailserver nicht. Prüfe Server und Port.",
      endpoint: "Mail kann diesen Server nicht verwenden. Prüfe seinen Namen: Er muss gültig und öffentlich erreichbar sein.",
      endpointLookup: "Der Name des Servers konnte gerade nicht aufgelöst werden. Versuche es gleich erneut.",
      verification: "Mail konnte die Verbindung zum Mailserver nicht bestätigen.",
      answer: ({ head, answer }) => `${head} Antwort des Mailservers: ${answer}`,
    },
  },
});

export type ProviderConnectionReason = Exclude<keyof ReturnType<typeof providerConnectionMessages.resolve>["t"], "answer">;
type ProviderConnectionFailure = ServiceError & { providerConnection: { reason: ProviderConnectionReason; answer: string | null } };

/**
 * A connection failure with its reason and the mail server's answer. `message` stays the English text API clients
 * have always read; people read the localized one (`localizedProviderConnectionMessage`).
 */
export const providerConnectionFailure = (
  message: string,
  reason: ProviderConnectionReason,
  answer: string | null = null,
): ProviderConnectionFailure => Object.assign(err.badInput(message), { providerConnection: { reason, answer } });

const isReason = (value: unknown): value is ProviderConnectionReason =>
  typeof value === "string" && value !== "answer" && Object.hasOwn(providerConnectionMessages.resolve(["en"]).t, value);

/** The localized message of a connection failure, or null for any other error. */
export const localizedProviderConnectionMessage = (error: object, locale: string): string | null => {
  const detail = "providerConnection" in error ? error.providerConnection : null;
  if (!detail || typeof detail !== "object" || !("reason" in detail) || !isReason(detail.reason)) return null;
  const t = providerConnectionMessages.resolve([locale]).t;
  const head = t[detail.reason];
  const answer = "answer" in detail && typeof detail.answer === "string" && detail.answer ? detail.answer : null;
  return answer ? t.answer({ head, answer }) : head;
};
