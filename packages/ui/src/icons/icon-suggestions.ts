import { ICON_LIST } from "./icon-list";

export type IconSuggestion = {
  value: string;
  label: string;
  groups: readonly string[];
  names: readonly string[];
  keywords: readonly string[];
};

const byLanguage = new Map<string, ReadonlyMap<string, IconSuggestion>>();

const suggestionsIn = (locale: string) => {
  const language = locale === "de" ? "de" : "en";
  let list = byLanguage.get(language);
  if (!list) {
    list = new Map(
      ICON_LIST.map(([name, groups, en, enWords, de, deWords]) => [
        `ti ti-${name}`,
        {
          value: `ti ti-${name}`,
          label: language === "de" ? de : en,
          groups: groups.split(" "),
          // the name in the other language, and the one in the font
          names: [language === "de" ? en : de, name],
          keywords: [enWords, deWords],
        },
      ]),
    );
    byLanguage.set(language, list);
  }
  return list;
};

/** The list with its labels in German or English. The words of both languages find an icon in either. */
export const iconSuggestions = (locale: string): readonly IconSuggestion[] => [...suggestionsIn(locale).values()];

/** One icon of the list by its class. */
export const iconSuggestion = (value: string, locale: string) => suggestionsIn(locale).get(value);

/** What an icon outside the list is called: the words of its name. */
export const iconWords = (value: string) => {
  const words = value.replace(/^ti ti-/, "").replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
