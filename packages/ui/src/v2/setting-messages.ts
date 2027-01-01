import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";

/** The words of `Setting` and `SettingsCategory`, resolved from the inherited render locale. */
const settingMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      changedFrom: ({ value }: { value: string }) => `changed · was ${value}`,
      changed: "changed",
      defaultIs: ({ value }: { value: string }) => `Default: ${value}`,
      moreSettings: "More settings",
      changedInside: ({ count }: { count: number }) => `${count} changed`,
    },
    de: {
      changedFrom: ({ value }: { value: string }) => `geändert · vorher ${value}`,
      changed: "geändert",
      defaultIs: ({ value }: { value: string }) => `Standard: ${value}`,
      moreSettings: "Weitere Einstellungen",
      changedInside: ({ count }: { count: number }) => `${count} geändert`,
    },
  },
});

export type SettingMessages = ReturnType<(typeof settingMessages)["resolve"]>["t"];

export const useSettingMessages = (): (() => SettingMessages) => {
  const locale = useLocale();
  return () => settingMessages.resolve([locale()]).t;
};

export const checkSettingMessages = () => settingMessages.check();
