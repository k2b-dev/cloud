import { adminAuthorityErrorMessage } from "@k2b/cloud/shared";
import { i18n } from "@k2b/stdlib";
import { linuxAccountMessages } from "../shared/linux-messages";

const catalog = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      invalidRequest: "The Accounts request is invalid",
      accessDenied: "You do not have permission to perform this Accounts operation",
      resourceNotFound: "The requested Accounts resource was not found",
      conflictingChange: "The Accounts change conflicts with the current state",
      emailAlreadyUsed: "An account with this email already exists.",
      ipaIdentityConflict:
        "The existing FreeIPA account cannot be safely linked to this person. Ask an administrator to verify its identity.",
      ipaMissingConflict: "The original FreeIPA account is missing. Restore its directory identity before approving this request.",
      ipaActiveConflict: "The existing FreeIPA account is active. Ask an administrator to verify its identity before linking it.",
      operationFailed: "The Accounts operation failed",
      userUpdated: "User updated.",
      avatarUpdated: "Avatar updated.",
      avatarDeleted: "Avatar deleted.",
      passwordReset: "Password reset. The user's sign-ins have ended; Cloud Login devices stay paired.",
      notificationSent: "Notification sent.",
      loginLinkSent: "Login link sent.",
      userDeleted: "User permanently deleted",
      userDemoted: "User demoted to guest",
      apiKeyRevoked: "API key revoked.",
      deviceRevoked: "Device revoked.",
      groupDeleted: "Group deleted.",
      groupUpdated: "Group updated.",
      groupConverted: "Group converted to POSIX.",
      requestDenied: "Request denied",
    },
    de: {
      invalidRequest: "Die Accounts-Anfrage ist ungültig",
      accessDenied: "Du hast keine Berechtigung für diesen Accounts-Vorgang",
      resourceNotFound: "Die angeforderte Accounts-Ressource wurde nicht gefunden",
      conflictingChange: "Die Accounts-Änderung steht im Konflikt mit dem aktuellen Stand",
      emailAlreadyUsed: "Diese E-Mail-Adresse wird bereits von einem Konto verwendet.",
      ipaIdentityConflict:
        "Das vorhandene FreeIPA-Konto kann dieser Person nicht sicher zugeordnet werden. Bitte einen Administrator, die Identität zu prüfen.",
      ipaMissingConflict: "Das ursprüngliche FreeIPA-Konto fehlt. Stelle vor der Freigabe die Verzeichnisidentität wieder her.",
      ipaActiveConflict: "Das vorhandene FreeIPA-Konto ist aktiv. Bitte einen Administrator, vor der Verknüpfung die Identität zu prüfen.",
      operationFailed: "Der Accounts-Vorgang ist fehlgeschlagen",
      userUpdated: "Benutzer aktualisiert.",
      avatarUpdated: "Profilbild aktualisiert.",
      avatarDeleted: "Profilbild gelöscht.",
      passwordReset: "Passwort zurückgesetzt. Die Anmeldungen der Person sind beendet; Geräte mit Cloud Login bleiben gekoppelt.",
      notificationSent: "Benachrichtigung gesendet.",
      loginLinkSent: "Anmeldelink gesendet.",
      userDeleted: "Benutzer endgültig gelöscht",
      userDemoted: "Benutzer zu Gast herabgestuft",
      apiKeyRevoked: "API Key widerrufen.",
      deviceRevoked: "Gerät widerrufen.",
      groupDeleted: "Gruppe gelöscht.",
      groupUpdated: "Gruppe aktualisiert.",
      groupConverted: "Gruppe in eine POSIX-Gruppe umgewandelt.",
      requestDenied: "Anfrage abgelehnt",
    },
  },
});

export const accountsApiMessages = (locale?: string | null) => catalog.resolve(locale ? [locale] : []).t;
export const checkAccountsApiMessages = () => catalog.check();

export const accountsApiErrorMessage = (status: number, locale?: string | null, baseMessage?: string, code?: string): string => {
  const adminMessage = adminAuthorityErrorMessage(code, locale);
  if (adminMessage) {
    // Older group service results carry the affected names in their message.
    // Preserve those names when translating the safeguard's explanation.
    const scopePrefix = "Remove administrator authority through its owner before changing directory scope for: ";
    return code === "ADMIN_REMOVE_FIRST" && baseMessage?.startsWith(scopePrefix)
      ? `${adminMessage} ${baseMessage.slice(scopePrefix.length)}`
      : adminMessage;
  }
  const linuxMessage = Object.entries(linuxAccountMessages.resolve(locale ? [locale] : []).t).find(([key]) => key === code)?.[1];
  if (typeof linuxMessage === "string") return linuxMessage;
  const resolved = catalog.resolve(locale ? [locale] : []);
  if (resolved.locale === "en" && baseMessage) return baseMessage;
  const { t } = resolved;
  if (status === 401 || status === 403) return t.accessDenied;
  if (status === 404) return t.resourceNotFound;
  if (status === 409 && baseMessage === "An account with this email already exists.") return t.emailAlreadyUsed;
  if (status === 409 && baseMessage === accountsApiMessages("en").ipaIdentityConflict) return t.ipaIdentityConflict;
  if (status === 409 && baseMessage === accountsApiMessages("en").ipaMissingConflict) return t.ipaMissingConflict;
  if (status === 409 && baseMessage === accountsApiMessages("en").ipaActiveConflict) return t.ipaActiveConflict;
  if (status === 409) return t.conflictingChange;
  if (status >= 500) return t.operationFailed;
  return t.invalidRequest;
};
