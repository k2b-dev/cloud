import { ART } from "./views/view-address";

/**
 * Where Grids v2 lives while it is built beside the old Grids (bauplan §14: one route base, so the cutover in slice
 * 12 changes one value). Every page of v2 answers 404 while the admin switch `grids.v2_preview` is off.
 */
export const GRIDS_V2_BASE = "/app/grids/v2";

/** The areas of a table's configuration, in the order of its tabs. */
export const CONFIG_TABS = ["felder", "regeln", "darstellung"] as const;
export type ConfigTab = (typeof CONFIG_TABS)[number];

/** The areas of a base's settings, in the order of their tabs. A base's Code has its own page, "Automationen". */
export const BASE_SETTINGS_TABS = ["allgemein", "zugriff"] as const;
export type BaseSettingsTab = (typeof BASE_SETTINGS_TABS)[number];

export const v2Paths = {
  trashBases: (after?: string, base?: string, table?: string) => {
    const query = new URLSearchParams();
    if (after) query.set("after", after);
    if (base) query.set("base", base);
    if (table) query.set("table", table);
    return `${GRIDS_V2_BASE}/papierkorb${query.size ? `?${query}` : ""}`;
  },
  trash: (base: string, table?: string, after?: string) => {
    const query = new URLSearchParams();
    if (table) query.set("table", table);
    if (after) query.set("after", after);
    return `${GRIDS_V2_BASE}/${base}/-/papierkorb${query.size ? `?${query}` : ""}`;
  },
  /** The trash's tab "Frist erreicht": a base's drafts past their table's period, to review and destroy. */
  expired: (base: string, after?: string) =>
    `${GRIDS_V2_BASE}/${base}/-/papierkorb/frist${after ? `?${new URLSearchParams({ after })}` : ""}`,
  base: (base: string) => `${GRIDS_V2_BASE}/${base}`,
  /** A base's settings; the tab Allgemein has the plain address. */
  settings: (base: string, tab: BaseSettingsTab = "allgemein") =>
    `${GRIDS_V2_BASE}/${base}/einstellungen${tab === "allgemein" ? "" : `/${tab}`}`,
  table: (base: string, table: string) => `${GRIDS_V2_BASE}/${base}/${table}`,
  /** A table's records not finalised yet, as a table whatever kind its first view has: a calendar would show only one week. */
  drafts: (base: string, table: string) => `${GRIDS_V2_BASE}/${base}/${table}?state=draft&art=${ART.table}`,
  record: (base: string, table: string, record: string) => `${GRIDS_V2_BASE}/${base}/${table}/${record}`,
  /** A table's configuration; the fields tab may name the field whose editor is open. */
  config: (base: string, table: string, tab: ConfigTab = "felder", field?: string) =>
    `${GRIDS_V2_BASE}/${base}/${table}/konfiguration${tab === "felder" ? "" : `/${tab}`}${field ? `?field=${encodeURIComponent(field)}` : ""}`,
  page: (base: string, page: string) => `${GRIDS_V2_BASE}/${base}/seiten/${page}`,
  /**
   * A base's Code, "Automationen" in the sidebar (mockup cloud-dev/code-ueberall v4). Under `-` like the SQL console:
   * a table's address is its name, so a table "automationen" keeps its own.
   */
  automations: (base: string) => `${GRIDS_V2_BASE}/${base}/-/automationen`,
  /** A base's SQL console; `saved` opens one of the person's saved queries. */
  sql: (base: string, saved?: string) => `${GRIDS_V2_BASE}/${base}/-/sql${saved ? `?q=${saved}` : ""}`,
};

/** Grids' own colour (`appearance.accent` in `src/config.ts`): the marks of its tables in the sidebar. */
export const GRIDS_ACCENT = "#008f4c";
