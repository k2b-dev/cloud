import { usedWhen } from "./key-time";
import { serviceAccountMessages } from "./messages";

/**
 * "Last used today at 08:12" or "Never used", for a list that an application shows itself. Pass the time zone of the
 * person for a page that the server renders first.
 */
export const accountLastUsed = (lastUsedAt: string | null, { locale, timeZone }: { locale: string; timeZone?: string }): string => {
  const { t } = serviceAccountMessages.resolve([locale]);
  return lastUsedAt ? t.usedAlone({ when: usedWhen(lastUsedAt, { t, locale, timeZone }) }) : t.neverUsedAlone;
};
