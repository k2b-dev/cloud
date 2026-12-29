import type {
  Administrators,
  GroupDirectoryEntry,
  GroupDirectoryPage,
  GroupMemberEntry,
  GroupMembersPage,
  GroupRecord,
} from "@k2b/cloud/contracts";

// Invented groups for the render and browser tests and their pictures, as the approved mockup draws them; Core's names
// follow Core's own rule (lower case, no spaces).

let made = 0;
const nextId = () => {
  made += 1;
  return `0193f2a4-71c8-7000-9000-${String(made).padStart(12, "0")}`;
};
const entry = (
  name: string,
  description: string | null,
  members: number,
  inside: string[],
  managers: string[],
  apps: string[],
  source: "core" | "freeipa" = "core",
): GroupDirectoryEntry => {
  return {
    id: nextId(),
    name,
    description,
    source,
    members,
    inside: { count: inside.length, first: inside[0] ?? null },
    managers: { count: managers.length, first: managers[0] ?? null },
    apps,
  };
};

export const groups: GroupDirectoryEntry[] = [
  entry("alle-im-haus", "Personen, Gäste und Dienstkonten", 312, ["buero", "lager", "werkstatt"], ["Ada Renz"], ["notebooks"]),
  entry("aushilfen", "Saisonkräfte in Laden und Lager", 0, [], ["Clara Neumann"], ["files"]),
  entry("bereitschaft", "Notdienst am Wochenende", 5, [], ["Milan Horvat"], ["chat"]),
  entry("buero", "Empfang, Post und Termine", 9, ["empfang"], ["Clara Neumann"], ["mail", "files", "spaces", "notebooks"]),
  entry("empfang", "Telefon und Besuch", 3, [], ["Anika Weber"], ["mail"]),
  entry("fotostudio", "Bilder für Katalog und Shop", 4, [], [], ["files", "grids"]),
  entry("lager", "Wareneingang, Lagerorte und Versand", 12, [], ["Milan Horvat"], ["grids", "spaces"]),
  entry("lehrlinge", "Auszubildende der Werkstatt", 2, [], ["Lena Hartwig"], ["notebooks"]),
  entry(
    "werkstatt",
    "Monteure, Termine und Aufträge",
    14,
    ["bereitschaft", "lehrlinge"],
    ["Ada Renz", "Milan Horvat"],
    ["grids", "spaces", "files", "chat"],
  ),
  entry("ipa-labor", "Rechner im Labor", 21, [], [], [], "freeipa"),
  entry("ipa-leitung", "Leitung und Vertretung", 6, [], [], ["files", "spaces"], "freeipa"),
  entry("ipa-projekte", "Netzlaufwerk Projekte", 38, [], [], ["files"], "freeipa"),
];
/** Worst cases: a name without a space, none at all to read, one letter, huge counts, an unknown app. */
export const extremes: GroupDirectoryEntry[] = [
  entry(
    "donaudampfschifffahrtsgesellschaftskapitaensmuetzenfabrikation-nord-und-sued",
    "Eine sehr lange Beschreibung dessen, wofür diese Gruppe da ist, mit allem, was dazu gehört und noch etwas mehr",
    12_480,
    ["donaudampfschifffahrtsgesellschaftskapitaensmuetzenfabrikation"],
    ["Dr. Maximiliane-Theodora von und zu Hohenstein-Wittelsbach-Auental"],
    ["eine-unbekannte-anwendung-mit-sehr-langem-namen"],
  ),
  entry("x", null, 0, [], [], []),
  entry("y", null, 1, Array(123).fill("z"), Array(1_234).fill("Ada"), Array(37).fill("files")),
];

export const administrators: Administrators = {
  total: 4,
  first: ["Ada Renz", "Clara Neumann", "Felix Thal", "Henrik Brandt"].map((name, index) => ({
    id: `0193f2a4-71c8-7000-8000-${String(index + 1).padStart(12, "0")}`,
    name,
    avatarHash: null,
  })),
};
export const manyAdministrators: Administrators = { ...administrators, total: 12_345 };

export const page = (items: GroupDirectoryEntry[], next: string | null = null): GroupDirectoryPage => ({
  items,
  totals: {
    core: items.filter((group) => group.source === "core").length,
    freeipa: items.filter((group) => group.source === "freeipa").length,
  },
  next,
});

const of = (name: string) => groups.find((group) => group.name === name)!;
const member = (name: string, over: Partial<GroupMemberEntry> = {}): GroupMemberEntry => ({
  id: nextId(),
  kind: "person",
  name,
  avatarHash: null,
  direct: true,
  via: [],
  manages: false,
  ...over,
});
const through = (name: string, ...via: string[]) => member(name, { direct: false, via });

export const membersPage = (
  items: GroupMemberEntry[],
  totals: Partial<NonNullable<GroupMembersPage["totals"]>> = {},
): GroupMembersPage => ({
  items,
  totals: { all: items.length, direct: items.filter((entry) => entry.direct).length, found: items.length, ...totals },
  next: null,
});
const empty = { count: 0, items: [] };
export const recordOf = (entry: GroupDirectoryEntry, over: Partial<GroupRecord> = {}): GroupRecord => ({
  id: entry.id,
  name: entry.name,
  description: entry.description,
  source: entry.source,
  inside: empty,
  managers: empty,
  parents: empty,
  opens: { apps: [], grants: 0 },
  ...over,
});
const account = (name: string) => ({ id: nextId(), kind: "person" as const, name, avatarHash: null });

/** Werkstatt as the mockup draws it: seven directly in it, seven through the two groups it contains. */
export const workshop = {
  record: recordOf(of("werkstatt"), {
    inside: {
      count: 2,
      items: [
        { id: of("bereitschaft").id, name: "bereitschaft", members: 5 },
        { id: of("lehrlinge").id, name: "lehrlinge", members: 2 },
      ],
    },
    managers: { count: 2, items: [account("Ada Renz"), account("Milan Horvat")] },
    parents: { count: 1, items: [{ id: of("alle-im-haus").id, name: "alle-im-haus", grants: 6 }] },
    opens: {
      apps: [
        { id: "grids", manages: true },
        { id: "spaces", manages: false },
        { id: "files", manages: false },
        { id: "chat", manages: false },
      ],
      grants: 23,
    },
  }),
  members: membersPage([
    member("Ada Renz", { manages: true }),
    member("Anika Weber"),
    through("Aylin Falk", "bereitschaft"),
    through("Erik Lang", "lehrlinge"),
    through("Felix Thal", "bereitschaft"),
    member("Gero Wulf"),
    member("Jana Kramer"),
    member("Jonas Hartwig"),
    through("Lena Hartwig", "bereitschaft"),
    member("Milan Horvat", { manages: true }),
    through("Ruben Voss", "lehrlinge"),
    member("Sami Yilmaz", { kind: "guest", direct: false, via: ["bereitschaft"] }),
    member("Wochenbericht", { kind: "service_account" }),
    through("Zoe Voss", "bereitschaft"),
  ]),
};

/** A FreeIPA group: its members come flat, its nesting and managers stay there. */
export const directoryGroup = {
  record: recordOf(of("ipa-projekte"), { opens: { apps: [{ id: "files", manages: false }], grants: 9 } }),
  members: membersPage(
    Array.from({ length: 38 }, (_, index) => through(`Person ${String(index + 1).padStart(2, "0")}`)),
    { direct: 38 },
  ),
};
/** Everyone in the house: more members than a page. */
export const house = {
  record: recordOf(of("alle-im-haus"), {
    inside: { count: 1, items: [{ id: of("werkstatt").id, name: "werkstatt", members: 14 }] },
    managers: { count: 1, items: [account("Ada Renz")] },
    opens: { apps: [{ id: "notebooks", manages: false }], grants: 6 },
  }),
  members: {
    ...membersPage(
      Array.from({ length: 100 }, (_, index) => member(`Person ${String(index + 1).padStart(3, "0")}`)),
      { all: 312, direct: 12, found: 312 },
    ),
    next: "next",
  },
};
export const houseRest = membersPage(Array.from({ length: 212 }, (_, index) => member(`Person ${String(index + 101).padStart(3, "0")}`)));
const longest = "Dr. Maximiliane-Theodora von und zu Hohenstein-Wittelsbach-Auental";
/** Worst cases: long names everywhere, no manager, more contained groups than the record lists. */
export const worstGroup = {
  record: recordOf(extremes[0]!, {
    inside: {
      count: 123,
      items: Array.from({ length: 100 }, (_, index) => ({
        id: nextId(),
        name: `${extremes[0]!.name}-${index}`,
        members: 12_480,
      })),
    },
    parents: { count: 1, items: [{ id: extremes[1]!.id, name: extremes[0]!.name, grants: 1 }] },
    opens: { apps: [{ id: "eine-unbekannte-anwendung-mit-sehr-langem-namen", manages: true }], grants: 1 },
  }),
  members: membersPage(
    [
      member(longest, { via: [extremes[0]!.name, "x", "y"], manages: true }),
      member("O"),
      member("extrem-langer-name-ohne-leerzeichen@eine-sehr-lange-domain.example", {
        kind: "guest",
        direct: false,
        via: [extremes[0]!.name],
      }),
    ],
    { all: 12_480, direct: 2, found: 12_480 },
  ),
};
export const lonelyGroup = { record: recordOf(extremes[1]!), members: membersPage([]) };
