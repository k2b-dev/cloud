import type { AccessEntry } from "@k2b/cloud/contracts";
import type { BaseAccessEntry } from "../../../v2/access";
import type { RetentionSummary } from "../../../v2/retention-contracts";
import type { BaseLink, BaseView } from "../bases/api";

/** The moment the fixtures are read at: Monday, 30.11.2026, 10:40 in Berlin (the start of the week is today). */
export const FIXTURE_NOW = "2026-11-30T09:40:00.000Z";
export const FIXTURE_TIME_ZONE = "Europe/Berlin";

const JONAS = { id: "account:22222222-2222-4222-8222-222222222222", name: "Jonas Weber", kind: "user" } as const;
const SAMI = { id: "account:55555555-5555-4555-8555-555555555555", name: "Sami Yilmaz", kind: "user" } as const;
const ANNA = { id: "account:11111111-1111-4111-8111-111111111111", name: "Anna Roth", kind: "user" } as const;
const CODE = { id: "service_account:66666666-6666-4666-8666-666666666666", name: "Code von Werkstatt", kind: "code" } as const;

/**
 * Stored bases as `GET /api/grids/bases/:id?since=` answers them, for the render and browser tests of the base
 * pages: "Werkstatt" with the six tables and three groups of mockup v20 and the figures of the approved home
 * (w4-grids-home v3), an empty base, and the switcher's list.
 */
export const WERKSTATT_BASE: BaseView = {
  id: "0f6d3c1e-5b7a-4c2d-9e8f-1a2b3c4d5e6f",
  name: "Werkstatt",
  icon: "tool",
  color: "orange",
  permission: "admin",
  schemaVersion: 12,
  createdAt: "2026-11-02T08:00:00.000Z",
  updatedAt: "2026-11-30T09:28:00.000Z",
  tables: [
    {
      id: "a1111111-1111-4111-8111-111111111111",
      name: "auftraege",
      label: "Aufträge",
      records: 128,
      createdSince: 14,
      changedAt: "2026-11-30T09:28:00.000Z",
      changedBy: JONAS,
    },
    {
      id: "a2222222-2222-4222-8222-222222222222",
      name: "kunden",
      label: "Kunden",
      records: 342,
      createdSince: 5,
      changedAt: "2026-11-29T15:40:00.000Z",
      changedBy: SAMI,
    },
    {
      id: "a3333333-3333-4333-8333-333333333333",
      name: "rechnungen",
      label: "Rechnungen",
      records: 214,
      createdSince: 11,
      recordName: "Rechnung",
      // three invoices wait to be finalised, the oldest since Friday (mockup v3)
      unfinalised: { records: 3, since: "2026-11-27T13:05:00.000Z" },
      changedAt: "2026-11-30T08:09:00.000Z",
      changedBy: CODE,
    },
    { name: "zahlungen", label: "Zahlungen", records: 198, createdSince: 3, changedAt: "2026-11-30T06:00:00.000Z", changedBy: CODE },
    {
      name: "ersatzteile",
      label: "Ersatzteile",
      records: 642,
      createdSince: 0,
      view: "tiles",
      changedAt: "2026-11-29T15:31:00.000Z",
      changedBy: SAMI,
    },
    {
      name: "termine",
      label: "Termine",
      records: 56,
      createdSince: 4,
      view: "calendar",
      changedAt: "2026-11-30T07:12:00.000Z",
      changedBy: ANNA,
    },
  ],
  groups: [
    { name: "Annahme", tables: ["auftraege", "kunden"] },
    { name: "Abrechnung", tables: ["rechnungen", "zahlungen"] },
    { name: "Lager und Planung", tables: ["ersatzteile", "termine"] },
  ],
  activity: [
    { at: "2026-11-30T09:28:00.000Z", by: JONAS, table: "auftraege", record: 418, op: "update", title: "A-0418 Inspektion, Licht hinten" },
    { at: "2026-11-30T09:00:00.000Z", by: ANNA, table: "auftraege", record: 423, op: "insert", title: "A-0423 Kinderrad, Klingel" },
    { at: "2026-11-30T08:09:00.000Z", by: CODE, table: "rechnungen", record: 182, op: "update", title: "RE-2026-0182" },
    { at: "2026-11-29T15:40:00.000Z", by: SAMI, table: "kunden", record: 342, op: "insert", title: "Haus Bergmann" },
    { at: "2026-11-29T15:31:00.000Z", by: SAMI, table: "ersatzteile", record: 77, op: "delete" },
  ],
};

export const EMPTY_BASE: BaseView = {
  id: "7a1c2e3f-4b5d-4e6f-8a9b-0c1d2e3f4a5b",
  name: "Lager",
  icon: "box",
  color: "cyan",
  permission: "admin",
  schemaVersion: 1,
  createdAt: "2026-11-30T07:50:00.000Z",
  updatedAt: "2026-11-30T07:50:00.000Z",
  tables: [],
  groups: [],
  activity: [],
};

/**
 * A base with more than a screen holds: two hundred tables in fifty groups, and its last changes with long titles, so its home
 * must scroll to its last table and its last change at every width.
 */
export const crowded = (base: BaseView): BaseView => ({
  ...base,
  tables: Array.from({ length: 200 }, (_, i) => ({
    ...base.tables[i % base.tables.length]!,
    name: `tabelle_${i + 1}`,
    label: `Tabelle ${i + 1}`,
    unfinalised: undefined,
  })),
  groups: Array.from({ length: 50 }, (_, i) => ({
    name: `Gruppe ${i + 1}`,
    tables: Array.from({ length: 4 }, (_, j) => `tabelle_${i * 4 + j + 1}`),
  })),
  activity: base.activity.map((change) => ({
    ...change,
    title: `${change.title ?? "Eintrag"}, ${"mit einem Titel, der über mehrere Zeilen läuft, ".repeat(3)}Ende`,
  })),
});

export const SWITCHER: BaseLink[] = [
  { id: EMPTY_BASE.id, name: EMPTY_BASE.name, icon: EMPTY_BASE.icon, color: EMPTY_BASE.color },
  { id: WERKSTATT_BASE.id, name: WERKSTATT_BASE.name, icon: WERKSTATT_BASE.icon, color: WERKSTATT_BASE.color },
];

const grant = (id: string, entry: Omit<AccessEntry, "id" | "createdAt">): AccessEntry => ({
  id: `5e0c9a1b-2c3d-4e5f-8a6b-${id.padStart(12, "0")}`,
  createdAt: "2026-11-02T08:00:00.000Z",
  ...entry,
});

/** The five grants of "Zugriff 5" in mockup v20: three people, a group and all signed-in people. */
export const WERKSTATT_ACCESS: AccessEntry[] = [
  grant("1", {
    principal: { type: "user", userId: "11111111-1111-4111-8111-111111111111" },
    permission: "admin",
    displayName: "Anna Roth",
  }),
  grant("2", {
    principal: { type: "user", userId: "22222222-2222-4222-8222-222222222222" },
    permission: "write",
    displayName: "Jonas Weber",
  }),
  grant("3", {
    principal: { type: "user", userId: "33333333-3333-4333-8333-333333333333" },
    permission: "write",
    displayName: "Mia Lindqvist",
  }),
  grant("4", {
    principal: { type: "group", groupId: "44444444-4444-4444-8444-444444444444" },
    permission: "read",
    displayName: "Buchhaltung",
  }),
  grant("5", { principal: { type: "authenticated" }, permission: "read" }),
];

const accountId = (id: number) => `99999999-9999-4999-8999-${String(id).padStart(12, "0")}`;
/** The service accounts of Werkstatt, as the routes that Cloud adds to Grids answer them: two by hand and its Code. */
export const WERKSTATT_ACCOUNTS = [
  { id: accountId(1), name: "Waage", level: "write", lastUsedAt: "2026-11-30T06:40:00Z", code: false },
  { id: accountId(2), name: "Wochenbericht", level: "read", lastUsedAt: null, code: false },
  { id: accountId(3), name: "Code von Werkstatt", level: "write", lastUsedAt: null, code: true },
] as const;

/**
 * The five grants with the accounts of the base, one of another base that may read here, and one of a person who does not
 * manage the base any more, with two entries.
 */
export const WERKSTATT_ACCOUNT_ACCESS: BaseAccessEntry[] = [
  ...WERKSTATT_ACCESS,
  ...WERKSTATT_ACCOUNTS.map(({ id, name, level, code }, index) => ({
    ...grant(String(11 + index), {
      principal: { type: "service_account", serviceAccountId: id },
      permission: level,
      displayName: name,
      serviceAccountOwner: code ? "code" : "object",
    }),
    ofBase: true as const,
  })),
  grant("21", {
    principal: { type: "service_account", serviceAccountId: accountId(21) },
    permission: "read",
    displayName: "Lagerabgleich",
    serviceAccountOwner: "object",
  }),
  grant("22", {
    principal: { type: "service_account", serviceAccountId: accountId(22) },
    permission: "write",
    displayName: "Nachtlauf",
    serviceAccountOwner: "organization",
    atRest: true,
  }),
  grant("23", {
    principal: { type: "service_account", serviceAccountId: accountId(22) },
    permission: "read",
    displayName: "Nachtlauf",
    serviceAccountOwner: "organization",
    atRest: true,
  }),
];

/** What Werkstatt holds in rsql and its own budget, as the settings read them (mockup: "334 MB von 1 GB"). */
export const WERKSTATT_STORAGE = { used: 334_000_000, limit: 1_000_000_000, files: 310_000_000 };

/** What Werkstatt keeps: invoices and payments ten years, the other four tables without a period, and one hold. */
export const WERKSTATT_RETENTION: RetentionSummary = {
  periods: [{ days: 3650, tables: ["Rechnungen", "Zahlungen"] }],
  without: 4,
  holds: [
    { id: "77777777-7777-4777-8777-777777777777", reason: "Betriebsprüfung 2026", since: "2026-11-27T08:15:00.000Z", by: "Anna Roth" },
  ],
  more: false,
};
