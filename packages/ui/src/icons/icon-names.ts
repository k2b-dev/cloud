import { ICON_NAMES_TEXT } from "./icon-names-data";

// About 23 kB compressed. A server checks a name against it (`@k2b/ui/icon-names`); a browser gets it only with an open
// icon picker (v2/icon-all.tsx).

let names: readonly string[] | undefined;
let known: ReadonlySet<string> | undefined;

/** The names of all icons, without `ti-`, in the order of the alphabet. */
export const iconNames = (): readonly string[] => {
  names ??= ICON_NAMES_TEXT.split("_");
  return names;
};

/**
 * Whether an icon picker offers an icon with this name, such as "truck". It takes the bare name, so that an application
 * that stores names never accepts a class by mistake: for the value of an `IconInput` or an `IconPicker`, "ti ti-truck",
 * check the part after "ti ti-".
 */
export const isIconName = (name: string): boolean => {
  known ??= new Set(iconNames());
  return known.has(name);
};
