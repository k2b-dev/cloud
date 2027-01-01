import { i18n } from "@k2b/stdlib";
import type { CodeActivationFailure } from "./activation-contracts";

/**
 * Why switching on waits or stopped, by the code that the activation keeps. Others than the person who started it read
 * these sentences too, so none of them takes the reader for that person.
 */
const activationMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      cancelled: "It was cancelled, or the approval of this version was revoked.",
      person_inactive:
        "The account of the person who started this is locked, has expired or no longer exists. Someone who may switch on this Code can start again.",
      authority_revoked: "The sign-in of the person who started this has ended. Start again after signing in.",
      authority_changed:
        "The person who started this is now a Cloud administrator. Start again to confirm switching on with administrator rights.",
      access_lost: "The person who started this may no longer change this Code. Someone who may switch it on can start again.",
      not_owner_manager:
        "The person who started this does not manage the place this Code belongs to. Someone with Manage there can start again.",
      code_unavailable: "This Code is being deleted.",
      running_version_changed: "Another version was switched on or the Code was paused in the meantime. Look at it again before you start.",
      mandate_inactive: "The permission with which this version ran is paused or has ended. Submit it as a new version and switch that on.",
      event_place_unreadable: ({ place }: { place: string }) =>
        `The account of this Code cannot read the place ${place}, whose events start it. Share the place with the account, then start again.`,
      event_app_removed:
        "The app whose events start this Code is no longer part of this Cloud. Submit a new version without these events and switch that on.",
      code_approval_required: "A Cloud administrator has to approve this version first.",
      code_approval_revoked: "The approval of this version no longer applies. Submit a new version.",
      code_policy_never: "The rules for Code in this Cloud do not allow this version.",
      activation_retry: "Something that is needed cannot be reached right now. Cloud goes on by itself; the running version stays on.",
    },
    de: {
      cancelled: "Es wurde abgebrochen, oder die Freigabe dieser Version wurde zurückgezogen.",
      person_inactive:
        "Das Konto der Person, die das gestartet hat, ist gesperrt, abgelaufen oder gelöscht. Wer diesen Code einschalten darf, kann neu starten.",
      authority_revoked: "Die Anmeldung der Person, die das gestartet hat, ist beendet. Nach dem Anmelden lässt es sich neu starten.",
      authority_changed:
        "Die Person, die das gestartet hat, ist jetzt Cloud-Admin. Ein neuer Start bestätigt das Einschalten mit Admin-Rechten.",
      access_lost: "Die Person, die das gestartet hat, darf diesen Code nicht mehr ändern. Wer ihn einschalten darf, kann neu starten.",
      not_owner_manager:
        "Die Person, die das gestartet hat, verwaltet den Ort nicht, zu dem dieser Code gehört. Wer dort Verwalten hat, kann neu starten.",
      code_unavailable: "Dieser Code wird gerade gelöscht.",
      running_version_changed:
        "Inzwischen wurde eine andere Version eingeschaltet oder der Code pausiert. Vor einem neuen Start lohnt sich ein Blick darauf.",
      mandate_inactive:
        "Die Erlaubnis, mit der diese Version lief, ist pausiert oder beendet. Als neue Version eingereicht lässt sie sich einschalten.",
      event_place_unreadable: ({ place }: { place: string }) =>
        `Das Konto dieses Codes kann den Ort ${place} nicht lesen, dessen Ereignisse ihn starten. Nach einer Freigabe für das Konto lässt es sich neu starten.`,
      event_app_removed:
        "Die App, deren Ereignisse diesen Code starten, gehört nicht mehr zu dieser Cloud. Ohne diese Ereignisse lässt sich eine neue Version einschalten.",
      code_approval_required: "Zuerst muss ein Cloud-Admin diese Version freigeben.",
      code_approval_revoked: "Die Freigabe dieser Version gilt nicht mehr. Dafür braucht es eine neue Version.",
      code_policy_never: "Die Regeln für Code in dieser Cloud erlauben diese Version nicht.",
      activation_retry: "Etwas Nötiges ist gerade nicht erreichbar. Cloud macht von selbst weiter; die laufende Version bleibt an.",
    },
  },
});

/** The reason in the language of whoever reads it. A code without a sentence here keeps the words it was stored with. */
export const activationReason = ({ target, code, reason }: CodeActivationFailure, locale: string | undefined): string => {
  const { t } = activationMessages.resolve(locale ? [locale] : []);
  // The other lists know this refusal as FORBIDDEN; only the place says that it is one about an event.
  if (code === "FORBIDDEN") return target ? t.event_place_unreadable({ place: `${target.type}:${target.id}` }) : reason;
  const text = code === "event_place_unreadable" ? undefined : Object.entries(t).find(([key]) => key === code)?.[1];
  return typeof text === "string" ? text : reason;
};
