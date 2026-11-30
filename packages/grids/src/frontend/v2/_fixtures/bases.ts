import type { AccessEntry } from "@k2b/cloud/contracts";
import type { BaseLink, BaseView } from "../bases/api";

/**
 * Stored bases as `GET /api/grids/v2/bases/:id` answers them, for the render and browser tests of the base pages:
 * "Werkstatt" with the six tables of mockup v20, an empty base, and the switcher's list.
 */
export const WERKSTATT_BASE: BaseView = {
  id: "0f6d3c1e-5b7a-4c2d-9e8f-1a2b3c4d5e6f",
  name: "Werkstatt",
  permission: "admin",
  createdAt: "2026-11-02T08:00:00.000Z",
  updatedAt: "2026-11-30T07:40:00.000Z",
  tables: [
    { name: "auftraege", label: "Aufträge" },
    { name: "kunden", label: "Kunden" },
    { name: "rechnungen", label: "Rechnungen" },
    { name: "zahlungen", label: "Zahlungen" },
    { name: "ersatzteile", label: "Ersatzteile" },
    { name: "termine", label: "Termine" },
  ],
};

export const EMPTY_BASE: BaseView = {
  id: "7a1c2e3f-4b5d-4e6f-8a9b-0c1d2e3f4a5b",
  name: "Lager",
  permission: "admin",
  createdAt: "2026-11-30T07:50:00.000Z",
  updatedAt: "2026-11-30T07:50:00.000Z",
  tables: [],
};

export const SWITCHER: BaseLink[] = [
  { id: EMPTY_BASE.id, name: EMPTY_BASE.name },
  { id: WERKSTATT_BASE.id, name: WERKSTATT_BASE.name },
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
