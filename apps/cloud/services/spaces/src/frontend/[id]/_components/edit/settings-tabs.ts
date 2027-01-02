import type { SpaceSettingsContext } from "@/settings-context";

type Permission = SpaceSettingsContext["permission"];

export const SETTINGS_TABS = ["general", "workflow", "integrations", "access"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/** The tabs of a Space's settings, each with its sections in the order they stand. */
const TABS = {
  general: ["identity", "danger"],
  workflow: ["statuses", "tags", "templates", "defaults"],
  integrations: ["calendar", "wormholes", "github", "service-accounts"],
  access: ["access"],
} as const satisfies Record<SettingsTab, readonly string[]>;

export type SettingsSection = (typeof TABS)[SettingsTab][number];

/** Writers shape the Space, everyone sets their own defaults and reads the calendar address, admins manage the rest. */
const allowed = (section: SettingsSection, permission: Permission) =>
  section === "defaults" || section === "calendar"
    ? true
    : section === "identity" || section === "statuses" || section === "tags" || section === "templates"
      ? permission === "write" || permission === "admin"
      : permission === "admin";

export const visibleSections = (tab: SettingsTab, permission: Permission): SettingsSection[] =>
  TABS[tab].filter((section) => allowed(section, permission));

/** The tabs a person sees: those with at least one section they may see. */
export const visibleTabs = (permission: Permission): SettingsTab[] =>
  SETTINGS_TABS.filter((tab) => visibleSections(tab, permission).length > 0);

/** The tab an address names, if it names one of the four. */
export const settingsTabOf = (value: string | null | undefined): SettingsTab | undefined => SETTINGS_TABS.find((tab) => tab === value);

/**
 * The place a `tab` value names. The settings had a tab per area before (28.11.); each area is now a section of one of
 * four tabs, so an old value (`tags`) names its tab and section. The service accounts stood there as API keys.
 */
export const settingsPlaceOf = (value: string | null | undefined): { tab: SettingsTab; section?: SettingsSection } | undefined => {
  const tab = settingsTabOf(value);
  if (tab) return { tab };
  const name = value === "api-keys" ? "service-accounts" : value;
  for (const entry of SETTINGS_TABS) {
    const section = TABS[entry].find((each) => each === name);
    if (section) return { tab: entry, section };
  }
  return undefined;
};

/** An old address (`?tab=tags`) leads to its tab and section (`?tab=workflow#tags`) with every other parameter. */
export const movedSettingsHref = (url: URL): string | null => {
  const place = settingsPlaceOf(url.searchParams.get("tab"));
  if (!place?.section) return null;
  const params = new URLSearchParams(url.search);
  params.set("tab", place.tab);
  return `${url.pathname}?${params}#${place.section}`;
};
