import { byName } from "../../backend/groups/order";
import type { GroupOverview } from "./GroupsScreen";
import type { ListedGroup, Member, Person } from "./groups.port";

/** Invented people and groups of the approved mockup cloud-dev/freeipa-groups-v1 v8 (example data only). */
const NAMES: Record<string, string> = {
  aren: "Ada Renz",
  aweber: "Anika Weber",
  gwulf: "Gero Wulf",
  jkramer: "Jana Kramer",
  jhartwig: "Jonas Hartwig",
  mhorvat: "Milan Horvat",
  pbecker: "Paul Becker",
  afalk: "Aylin Falk",
  fthal: "Felix Thal",
  lhartwig: "Lena Hartwig",
  syilmaz: "Sami Yilmaz",
  elang: "Erik Lang",
  rvoss: "Ruben Voss",
  zvoss: "Zoe Voss",
  hbrandt: "Henrik Brandt",
  cneumann: "Clara Neumann",
  lgerber: "Lars Gerber",
  hberg: "Hanna Berg",
};
export const person = (handle: string): Person => ({ externalId: `u-${handle}`, handle, displayName: NAMES[handle] ?? null });

type Row = ListedGroup & { excluded: boolean };
const row = (handle: string, description: string | null, gid: number | null, members: number, canManage = false): Row => ({
  externalId: `g-${handle}`,
  handle,
  description,
  gidNumber: gid,
  members,
  canManage,
  excluded: false,
});

/** The list of the mockup: fifteen groups, the manager persona manages three of them. */
export const GROUPS: Row[] = [
  row("alle-mitarbeiter", "Alle Personen im Betrieb", 10001, 2340),
  row("azubis", "Auszubildende der Werkstatt", null, 3, true),
  row("bauleitung", "Bauleitung und Planung", 10014, 6),
  row("bereitschaft", "Notdienst am Wochenende", null, 4, true),
  row("buchhaltung", "Zugriff auf die Finanzbuchhaltung", 10021, 3),
  row("buero", "Empfang, Post und Termine", 10011, 9),
  row("cad-nutzer", "CAD-Lizenzen und Plotter", 10030, 7),
  row("drucker-admins", null, null, 2),
  row("einkauf", "Bestellungen und Lieferanten", null, 4),
  row("lager", "Wareneingang, Lagerorte und Versand", 10013, 12),
  row("nfs-projekte", "Netzlaufwerk Projekte", 10040, 188),
  row("team-leads", "Leitung der Teams", null, 5),
  row("vertrieb", "Angebote und Kunden", null, 6),
  row("vpn-nutzer", "Zugang von außen über VPN", 10050, 412),
  row("werkstatt", "Monteure, Termine und Aufträge", 10012, 14, true),
];

const DIRECT = ["aren", "aweber", "gwulf", "jkramer", "jhartwig", "mhorvat", "pbecker"];
const VIA: Record<string, string> = {
  afalk: "bereitschaft",
  fthal: "bereitschaft",
  lhartwig: "bereitschaft",
  syilmaz: "bereitschaft",
  elang: "azubis",
  rvoss: "azubis",
  zvoss: "azubis",
};
const ref = (handle: string) => ({ externalId: `g-${handle}`, handle });
const group = (handle: string) => {
  const { members: _members, canManage: _manage, ...rest } = GROUPS.find((entry) => entry.handle === handle)!;
  return { ...rest, excluded: false };
};
const counted = (handle: string) => ({ ...group(handle), members: GROUPS.find((entry) => entry.handle === handle)!.members });

/** Every member of werkstatt, by name: seven directly, seven through bereitschaft and azubis. */
export const WERKSTATT_MEMBERS: Member[] = [
  ...DIRECT.map((handle) => ({ ...person(handle), via: null })),
  ...Object.entries(VIA).map(([handle, via]) => ({ ...person(handle), via: ref(via) })),
].sort(byName);

/** werkstatt as the group screen reads it, for an administrator (with its access) or for a manager. */
export const werkstatt = (
  options: { admin?: boolean; canManage?: boolean; gid?: number | null; direct?: boolean } = {},
): GroupOverview => ({
  group: { ...group("werkstatt"), gidNumber: options.gid === undefined ? 10012 : options.gid },
  canManage: options.canManage ?? true,
  parents: [group("alle-mitarbeiter"), group("vpn-nutzer")],
  contained: [counted("azubis"), counted("bereitschaft")],
  managers: {
    users: [person("mhorvat")],
    groups: [counted("team-leads")],
    effective: ["mhorvat", "aren", "hbrandt", "cneumann", "jkramer", "lgerber"].map(person).sort(byName),
  },
  members: {
    all: 14,
    direct: 7,
    first: options.direct ? WERKSTATT_MEMBERS.filter((member) => member.via === null) : WERKSTATT_MEMBERS,
  },
  pending: { people: 0, changes: 0, failures: [], message: null },
  access: options.admin
    ? {
        grants: 23,
        apps: [
          { id: "grids", manages: true },
          { id: "spaces", manages: false },
          { id: "files", manages: false },
          { id: "chat", manages: false },
        ],
      }
    : undefined,
});

/** The apps of the access section, as the shell lists them. */
export const APPS = {
  grids: { name: "Grids", icon: "table", color: "#15803d" },
  spaces: { name: "Spaces", icon: "layout-kanban", color: "#0f766e" },
  files: { name: "Dateien", icon: "folder", color: "#c2410c" },
  chat: { name: "Chat", icon: "message-circle", color: "#be123c" },
};
