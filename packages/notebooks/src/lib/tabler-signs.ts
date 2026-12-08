import { TABLER_NAMES_TEXT } from "./tabler-names";

/**
 * The Tabler signs a note's symbol may be: every sign of the webfont Cloud ships. The server checks a chosen name
 * against them; the sign picker loads this module only when it opens.
 */

let names: readonly string[] | undefined;
let known: ReadonlySet<string> | undefined;

export const tablerNames = (): readonly string[] => {
  names ??= TABLER_NAMES_TEXT.split("_");
  return names;
};

export const isTablerName = (name: string): boolean => {
  known ??= new Set(tablerNames());
  return known.has(name);
};

/**
 * The signs whose name holds every word of the query, those whose name starts with the first word first. A sign name
 * is English words joined by dashes ("truck-loading"), so "truck load" finds it.
 */
export const searchTablerNames = (query: string): readonly string[] => {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return tablerNames();
  const matches = tablerNames().filter((name) => words.every((word) => name.includes(word)));
  const first = words[0]!;
  return [...matches.filter((name) => name.startsWith(first)), ...matches.filter((name) => !name.startsWith(first))];
};
