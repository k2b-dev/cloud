import { usedWhen } from "./key-time";
import { serviceAccountMessages } from "./messages";

/**
 * "Last used today at 08:12" or "Never used", for a list that an application shows itself. Pass the time zone of the
 * person for a page that the server renders first, and as `now` the time of that render, so that both say the same day.
 */
export const accountLastUsed = (
  lastUsedAt: string | null,
  { locale, timeZone, now }: { locale: string; timeZone?: string; now?: Date },
): string => {
  const { t } = serviceAccountMessages.resolve([locale]);
  return lastUsedAt ? t.usedAlone({ when: usedWhen(lastUsedAt, { t, locale, timeZone, now }) }) : t.neverUsedAlone;
};
