import { err } from "@k2b/stdlib";
import { DRAFT_LEASE_ERROR_CODES } from "../contracts";
import { draftAdoptionMessages } from "../draft-adoption-messages";
import { isHydrationFailure, mailErrorMessages } from "../mail-error-messages";
import { localizedComposeRenderMessage } from "./compose-render-errors";
import { localizedMailLimitMessage } from "./limit-errors";
import { localizedMailboxLogoMessage } from "./mailbox-logo-errors";
import { localizedProviderConnectionMessage } from "./provider-connection-errors";

type HumanFacingError = { code: string; message: string; status: number };

/** A rejection whose message is already in the request's language, such as a capability's own words; the localizer keeps it. */
export const localizedRejection = (message: string) => Object.assign(err.badInput(message), { localized: true as const });

/** Longest error detail shown to people after a generic message. */
export const MAX_ERROR_DETAIL_LENGTH = 300;

const REDACTED = "[redacted]";

/**
 * Makes an error detail safe to show: removes known secret values and credential-shaped text,
 * collapses whitespace, and bounds the length. Returns null when nothing useful remains.
 */
export const safeErrorDetail = (text: string, secrets: readonly string[] = []): string | null => {
  let detail = text;
  for (const secret of secrets) if (secret) detail = detail.split(secret).join(REDACTED);
  detail = detail
    .replace(/\b(AUTH(?:ENTICATE)?\s+(?:PLAIN|LOGIN|XOAUTH2|OAUTHBEARER)|Bearer)\s+\S+/gi, `$1 ${REDACTED}`)
    .replace(/\b(password|passwd|token|secret)\s*[=:]\s*\S+/gi, `$1=${REDACTED}`)
    .replace(/[A-Za-z0-9+/]{32,}={0,2}/g, REDACTED)
    .replace(/\s+/g, " ")
    .trim();
  if (!detail) return null;
  return detail.length > MAX_ERROR_DETAIL_LENGTH ? `${detail.slice(0, MAX_ERROR_DETAIL_LENGTH - 1).trimEnd()}…` : detail;
};

const genericGermanMessage = (error: HumanFacingError): string => {
  if (error.code === "DRAFT_QUARANTINE_RECOVERY_CHANGED")
    return "Der Entwurf hat sich während der Wiederherstellung geändert. Prüfe ihn vor einer Wiederholung mit recovery inspect.";
  if (error.code === "DRAFT_QUARANTINE_RECOVERY_UNAVAILABLE")
    return "Die Wiederherstellung konnte nicht bestätigt werden. Prüfe den Entwurf mit recovery inspect und wiederhole die Anfrage mit derselben Request-ID.";
  if (error.code === "DRAFT_RECOVERY_SEND_PENDING")
    return "Für diesen Entwurf steht noch ein Sendeauftrag aus. Kläre ihn vor der Wiederherstellung, damit die Nachricht nicht doppelt gesendet wird.";
  if (error.message === "Only a Cloud administrator can stop keeping a conversation")
    return "Nur eine Cloud-Administratorin oder ein Cloud-Administrator kann die Aufbewahrung aufheben.";
  if (
    error.message === "The draft's editing state changed. Keep any text on this device and reopen the draft before editing." ||
    error.message === "The draft changed while loading. Keep any text on this device and reopen it."
  )
    return "Der Entwurf hat sich beim Laden geändert. Sichere den Text auf diesem Gerät und öffne den Entwurf erneut.";
  if (error.code === "DRAFT_DOCUMENT_HISTORY_UNAVAILABLE")
    return "Die Bearbeitungshistorie dieses Entwurfs ist nicht verfügbar. Sichere den Text auf diesem Gerät und bitte die Postfach-Administration, den Entwurf vor dem Senden wiederherzustellen.";
  if (error.code === "DRAFT_DOCUMENT_INVALID_HISTORY")
    return "Die Bearbeitungshistorie dieses Entwurfs konnte nicht sicher gelesen werden. Sichere den Text auf diesem Gerät und bitte die Postfach-Administration, den Entwurf vor dem Senden wiederherzustellen.";
  if (error.code === "DRAFT_DOCUMENT_READ_UNAVAILABLE")
    return "Der Entwurf konnte nicht geladen werden. Sichere den Text auf diesem Gerät und versuche es gleich erneut. Bleibt das Problem bestehen, bitte die Postfach-Administration um Wiederherstellung.";
  if (error.code === "DRAFT_DOCUMENT_UNAVAILABLE")
    return "Der Entwurf konnte nicht zum Senden vorbereitet werden. Es wurde nichts eingereiht. Die Bearbeitung kann noch bis zu einer Minute gesperrt sein. Öffne und prüfe den aktuellen Entwurf vor einem erneuten Sendeversuch.";
  if (error.code === "DOCUMENT_FROZEN")
    return "Der Entwurf ist vorübergehend gesperrt. Es wurde nichts eingereiht. Öffne und prüfe ihn erneut, sobald die laufende Sendevorbereitung endet oder die Sperre nach spätestens einer Minute abläuft.";
  if (error.code === "SEND_CONTENT_CHANGED" || error.code === "DOCUMENT_CLOSED" || error.code === "GENERATION_CHANGED")
    return "Der Nachrichteninhalt hat sich geändert. Es wurde nichts eingereiht. Öffne den Entwurf, prüfe ihn erneut und gib einen neuen Sendeversuch frei.";
  if (error.code === "CONVERSATION_KEPT")
    return "Diese Unterhaltung wird aufbewahrt und kann nicht gelöscht oder in den Papierkorb, den Spam-Ordner oder die Entwürfe verschoben werden. Verschieben und Archivieren sind weiterhin möglich.";
  if (error.code === "FOLDER_HAS_KEPT_CONVERSATIONS")
    return "Dieser Ordner enthält aufbewahrte Unterhaltungen und kann nicht gelöscht werden. Verschiebe sie zuerst in einen anderen Ordner.";
  if (error.code === "KEPT_COPY_ONLY")
    return "Von diesen Nachrichten ist nur noch die in Cloud aufbewahrte Kopie vorhanden. Sie können auf dem Mailserver nicht geändert werden.";
  if (error.code === "BAD_INPUT" && error.message === "At least one recipient is required before sending")
    return "Gib mindestens eine Empfängeradresse an.";
  // The service's sentence is English and stays in the API's English message; a German text never carries it (#3677).
  if (error.code === "BAD_INPUT") return mailErrorMessages.resolve(["de"]).t.invalidInput;
  if (error.code === "NOT_FOUND") return "Die angeforderte Mail-Ressource wurde nicht gefunden";
  if (error.code === "PROVIDER_BUSY") return "Die Synchronisierung läuft gerade. Versuche es in einem Moment erneut.";
  if (error.code === "CONFLICT") return "Der aktuelle Stand hat sich geändert. Lade die Daten neu und versuche es erneut.";
  if (error.code === DRAFT_LEASE_ERROR_CODES.HELD) return "Dieser Entwurf ist gerade in einer anderen Sitzung geöffnet.";
  if (error.code === DRAFT_LEASE_ERROR_CODES.NOT_OWNED)
    return "Die Bearbeitung dieses Entwurfs ist abgelaufen. Lade den Entwurf neu und versuche es erneut.";
  if (error.code === DRAFT_LEASE_ERROR_CODES.BUSY) return "Der Entwurf wird gerade aktualisiert. Versuche es gleich erneut.";
  if (error.code === "FORBIDDEN") return "Du hast nicht die erforderliche Berechtigung";
  if (error.status === 429) return "Zu viele Anfragen. Versuche es gleich erneut.";
  if (error.status === 503) return "Mail ist vorübergehend nicht verfügbar. Versuche es gleich erneut.";
  return "Mail konnte die Anfrage nicht verarbeiten";
};

/** Localizes a final API or capability error while preserving its stable code and status. */
export const localizeMailError = <T extends HumanFacingError>(error: T, locale?: string | null): T => {
  if ("localized" in error && error.localized === true) return error;
  if (error.code === "ONLY_FOR_PEOPLE" && "subject" in error) {
    const t = mailErrorMessages.resolve([locale ?? "en"]).t;
    return { ...error, message: error.subject === "reminders" ? t.remindersOnlyForPeople : t.acknowledgementOnlyForPeople };
  }
  // The shared guard's sentence does not say that only active accounts count, which Mail's rule does.
  if (error.code === "LAST_MANAGER") return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.lastAdministrator };
  if (error.code === "MAIL_MESSAGE_HYDRATION_FAILED")
    return {
      ...error,
      message: mailErrorMessages.resolve([locale ?? "en"]).t.messageNotLoaded({
        reason: "reason" in error && isHydrationFailure(error.reason) ? error.reason : null,
      }),
    };
  if (error.code === "ATTACHMENTS_BLOCKED") return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.attachmentsBlocked };
  if (error.code === "ATTACHMENTS_LOADING") return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.attachmentsLoading };
  if (error.code === "ATTACHMENTS_LOAD_FAILED")
    return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.attachmentsLoadFailed };
  if (error.code === "ATTACHMENTS_TOO_LARGE")
    return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.attachmentsTooLarge };
  if (error.code === "MESSAGE_SOURCE_UNBUILDABLE")
    return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.originalUnbuildable };
  if (error.code === "DRAFT_MOVE_NOT_ALLOWED")
    return {
      ...error,
      message: mailErrorMessages.resolve([locale ?? "en"]).t.draftMoveNotAllowed({
        reason: "reason" in error && typeof error.reason === "string" ? error.reason : null,
      }),
    };
  if (error.code === "DRAFT_DOCUMENT_STREAM_FULL")
    return { ...error, message: mailErrorMessages.resolve([locale ?? "en"]).t.draftStorageFull };
  if (error.code === "SENDER_IDENTITY_UNVERIFIED")
    return {
      ...error,
      message: mailErrorMessages.resolve([locale ?? "en"]).t.senderUnverified({
        address: "senderAddress" in error && typeof error.senderAddress === "string" ? error.senderAddress : null,
      }),
    };
  if (error.code === "DRAFT_REPLY_BOX_OCCUPIED" && "draftId" in error && typeof error.draftId === "string")
    return { ...error, message: draftAdoptionMessages.resolve([locale ?? "en"]).t.replyOccupied({ draftId: error.draftId }) };
  if (error.code === "DRAFT_ADOPTED") return { ...error, message: draftAdoptionMessages.resolve([locale ?? "en"]).t.adopted };
  if (error.code === "DRAFT_SUGGESTION_CONFLICT")
    return { ...error, message: draftAdoptionMessages.resolve([locale ?? "en"]).t.mergeConflict };
  const logoMessage = localizedMailboxLogoMessage(error, locale ?? "en");
  if (logoMessage) return { ...error, message: logoMessage };
  const renderMessage = localizedComposeRenderMessage(error, locale ?? "en");
  if (renderMessage) return { ...error, message: renderMessage };
  const connectionMessage = localizedProviderConnectionMessage(error, locale ?? "en");
  if (connectionMessage) return { ...error, message: connectionMessage };
  const limitMessage = localizedMailLimitMessage(error, locale ?? "en");
  if (limitMessage) return { ...error, message: limitMessage };
  const normalizedLocale = locale?.toLowerCase();
  if (normalizedLocale !== "de" && !normalizedLocale?.startsWith("de-")) return error;
  if (error.code === "NOT_FOUND" && error.message === "Mailbox not found")
    return { ...error, message: "Das Postfach wurde nicht gefunden" };
  return { ...error, message: genericGermanMessage(error) };
};
