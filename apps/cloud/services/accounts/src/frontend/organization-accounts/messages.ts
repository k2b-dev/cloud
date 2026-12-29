import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createMemo } from "solid-js";

/** The words of the record of a service account that the organization owns. */
export const organizationAccountMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      kind: "Service account of the organization",
      active: "Active",
      disabled: "Disabled",
      status: "Status",
      created: "Created",
      createdBy: "Created by",
      details: "Details",
      keys: "API keys",
      keysFailed: "The API keys could not be loaded. The keys themselves are unchanged.",
      disabledNotice: "This service account is disabled. Its keys do not work, and it gets no new key until it is enabled again.",
      reachTitle: "What an API key reaches",
      reach: "Every REST API and cld command, as far as the rights of the account reach. A key has no limits of its own.",
      reachWhileActive: "A key works only while the account is active. Once the account is disabled, none of its keys works.",
    },
    de: {
      kind: "Dienstkonto der Organisation",
      active: "Aktiv",
      disabled: "Deaktiviert",
      status: "Status",
      created: "Angelegt",
      createdBy: "Angelegt von",
      details: "Angaben",
      keys: "API Keys",
      keysFailed: "Die API Keys konnten nicht geladen werden. Die Keys selbst bleiben unverändert.",
      disabledNotice:
        "Dieses Dienstkonto ist deaktiviert. Seine Keys funktionieren nicht, und es bekommt erst nach dem Aktivieren einen neuen.",
      reachTitle: "Was ein API Key erreicht",
      reach: "Jede REST-API und jeden cld-Befehl, soweit die Rechte des Kontos reichen. Ein Key hat keine eigenen Grenzen.",
      reachWhileActive: "Ein Key gilt nur, solange das Konto aktiv ist. Wird das Konto deaktiviert, wirkt keiner seiner Keys mehr.",
    },
  },
});

export const useOrganizationAccountMessages = () => {
  const locale = useLocale();
  return createMemo(() => organizationAccountMessages.resolve([locale()]).t);
};
