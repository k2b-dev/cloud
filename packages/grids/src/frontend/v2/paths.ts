/**
 * Where Grids v2 lives while it is built beside the old Grids (bauplan §14: one route base, so the cutover in slice
 * 12 changes one value). Every page of v2 answers 404 while the admin switch `grids.v2_preview` is off.
 */
export const GRIDS_V2_BASE = "/app/grids/v2";

/** The areas of a table's configuration, in the order of its tabs. */
export const CONFIG_TABS = ["felder", "regeln", "darstellung"] as const;
export type ConfigTab = (typeof CONFIG_TABS)[number];

/** The areas of a base's settings, in the order of their tabs; "code" comes with a base's Code (slice 10). */
export const BASE_SETTINGS_TABS = ["allgemein", "zugriff"] as const;
export type BaseSettingsTab = (typeof BASE_SETTINGS_TABS)[number];

export const v2Paths = {
  base: (base: string) => `${GRIDS_V2_BASE}/${base}`,
  /** A base's settings; the tab Allgemein has the plain address. */
  settings: (base: string, tab: BaseSettingsTab = "allgemein") =>
    `${GRIDS_V2_BASE}/${base}/einstellungen${tab === "allgemein" ? "" : `/${tab}`}`,
  table: (base: string, table: string) => `${GRIDS_V2_BASE}/${base}/${table}`,
  record: (base: string, table: string, record: string) => `${GRIDS_V2_BASE}/${base}/${table}/${record}`,
  /** A table's configuration; the fields tab may name the field whose editor is open. */
  config: (base: string, table: string, tab: ConfigTab = "felder", field?: string) =>
    `${GRIDS_V2_BASE}/${base}/${table}/konfiguration${tab === "felder" ? "" : `/${tab}`}${field ? `?field=${encodeURIComponent(field)}` : ""}`,
  page: (base: string, page: string) => `${GRIDS_V2_BASE}/${base}/seiten/${page}`,
};

/** Grids' own colour (`appearance.accent` in `src/config.ts`): the marks of its tables in the sidebar. */
export const GRIDS_ACCENT = "#008f4c";
