import type { PeopleEntry, PeopleNeed, PeopleOverview, PeoplePage, PersonRecord } from "@k2b/cloud/contracts";
import type { OpenPerson } from "./PersonRecordPane";

// Invented people for the render and browser tests and their pictures, as the approved mockup draws them: no production
// data. The moment is fixed, so every word about days is the same on any day the tests run.

export const PEOPLE_NOW = "2026-12-02T09:00:00.000Z";
const day = (days: number, time = "08:12:00.000Z") =>
  `${new Date(Date.parse(PEOPLE_NOW) + days * 86_400_000).toISOString().slice(0, 10)}T${time}`;
const lastDay = (date: string) => `${date}T23:59:59.000Z`;

const id = (index: number) => `0193f2a4-71c8-7000-8000-${String(index).padStart(12, "0")}`;
let made = 0;
const entry = (
  name: string,
  kind: PeopleEntry["kind"],
  groups: string[],
  seen: number | null,
  extra: Partial<PeopleEntry> & { why?: PeopleNeed["reason"]; at?: string } = {},
): PeopleEntry => {
  made += 1;
  const { why, at, ...rest } = extra;
  const handle = name
    .toLowerCase()
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/[^a-z ]/g, "")
    .trim()
    .replace(/ +/g, ".");
  return {
    id: id(made),
    kind,
    name,
    handle: kind === "service_account" ? null : handle,
    mail: kind === "service_account" ? null : `${handle}@solberg-kramer.example`,
    avatarHash: null,
    source: "core",
    admin: false,
    locked: false,
    expires: null,
    lastSeen: seen === null ? null : day(seen),
    group: groups[0] ? { id: id(900 + made), name: groups[0] } : null,
    groupCount: groups.length,
    need: why && at ? { reason: why, at } : null,
    ...rest,
  };
};

export const needing: PeopleEntry[] = [
  entry("Tom Oswald", "guest", ["lager"], -1, {
    mail: "t.oswald@auental.example",
    expires: lastDay("2026-12-03"),
    why: "ends",
    at: lastDay("2026-12-03"),
  }),
  entry("Karla Winter", "guest", ["buero"], -4, {
    mail: "winter@architektur-winter.example",
    expires: lastDay("2026-12-05"),
    why: "ends",
    at: lastDay("2026-12-05"),
  }),
  entry("Import Buchhaltung", "service_account", ["alle-im-haus"], 0, { why: "key", at: day(5) }),
  entry("Henrik Brandt", "person", ["buero"], -118, { admin: true, why: "admin", at: day(-118) }),
  entry("Felix Thom", "guest", ["alle-im-haus"], null, { mail: "f.thom@holzwerk.example", why: "invited", at: day(-34) }),
];
export const others: PeopleEntry[] = [
  entry("Ada Renz", "person", ["werkstatt"], 0, { admin: true }),
  entry("Angebotsentwurf", "service_account", ["alle-im-haus"], -1),
  entry("Anika Weber", "person", ["buero", "werkstatt"], -15),
  entry("Clara Neumann", "person", ["buero"], -2, { admin: true }),
  entry("Erik Lang", "person", ["ipa-labor", "lehrlinge", "alle-im-haus"], -77, { source: "freeipa", expires: lastDay("2027-09-30") }),
  entry("Felix Thal", "person", ["ipa-projekte", "ipa-labor", "bereitschaft", "alle-im-haus"], 0, {
    source: "freeipa",
    admin: true,
    expires: lastDay("2028-03-31"),
  }),
  entry("Hannah Stein", "person", ["empfang"], -18),
  entry("Jana Kramer", "person", ["werkstatt"], 0),
  entry("Jonas Hartwig", "person", ["buero", "werkstatt"], -44),
  entry("Jonas Kern", "person", ["lager"], 0),
  entry("Karim Haddad", "guest", ["fotostudio"], -4, { mail: "k.haddad@studio-haddad.example", expires: lastDay("2027-01-31") }),
  entry("Lena Hartwig", "person", ["bereitschaft"], 0),
  entry("Milan Horvat", "person", ["werkstatt", "lager"], 0),
  entry("Mira Solberg", "person", ["buero"], -14, { locked: true }),
  entry("Petra Lindqvist", "guest", ["empfang"], -6, { mail: "petra@lindqvist-metall.example", expires: lastDay("2027-06-30") }),
  entry("Sami Yilmaz", "guest", ["fotostudio"], -1, { mail: "s.yilmaz@bildhaus.example", expires: lastDay("2027-02-28") }),
  entry("Wochenbericht", "service_account", ["werkstatt", "alle-im-haus"], 0),
];
/** Worst cases: long names and addresses without a space, one letter, other scripts, an emoji with joiners, far dates. */
export const extremes: PeopleEntry[] = [
  entry(
    "Dr. Maximiliane-Theodora von und zu Hohenstein-Wittelsbach-Auental",
    "person",
    ["Werkstatt für Sondermaschinen und Prüfstände Nord"],
    0,
    {
      handle: "maximiliane-theodora.von-und-zu-hohenstein-wittelsbach",
      mail: "maximiliane-theodora.von-und-zu-hohenstein-wittelsbach-auental@rechnungspruefung.zentrallager-nord.solberg-kramer.example",
      admin: true,
      source: "freeipa",
    },
  ),
  entry("Donaudampfschifffahrtsgesellschaftskapitänsmützenfabrikant", "guest", [], null, { why: "invited", at: day(-4_018) }),
  entry("Ö", "guest", [], null, { handle: "oe", mail: "o@o.example" }),
  entry("王小明", "person", ["buero"], 0, { handle: "wang.xiaoming" }),
  entry("محمد العربي", "guest", ["empfang"], -964, { handle: "m.alarabi", expires: lastDay("2099-12-31") }),
  entry("Familie 👩‍👩‍👧 Oswald", "guest", [], -1, { handle: "familie.oswald", mail: null }),
];
const filler = (index: number) =>
  entry(`Person ${String(index).padStart(5, "0")}`, "person", ["alle-im-haus"], -(index % 60), { handle: `person.${index}` });
export const many = (count: number) => Array.from({ length: count }, (_, index) => filler(index + 1));

const ends = (days: Record<number, number>) => Array.from({ length: 30 }, (_, index) => days[index] ?? 0);
export const overview: PeopleOverview = {
  person: { total: 128, needs: 1, ends: ends({ 27: 1 }) },
  guest: { total: 176, needs: 3, ends: ends({ 1: 1, 3: 1, 15: 1, 27: 1, 29: 4 }) },
  service_account: { total: 8, needs: 1, ends: ends({}) },
};
export const worstOverview: PeopleOverview = {
  person: { total: 4_120, needs: 12_345, ends: ends(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [index, 1_234]))) },
  guest: { total: 8_312, needs: 0, ends: ends({}) },
  service_account: { total: 48, needs: 0, ends: ends({}) },
};
const zero = { total: 0, needs: 0, ends: ends({}) };
export const emptyOverview: PeopleOverview = { person: { ...zero, total: 128 }, guest: { ...zero, total: 176 }, service_account: zero };

export const page = (items: PeopleEntry[], total: number | null = items.length, next: string | null = null): PeoplePage => ({
  items,
  total,
  next,
});

const called = (name: string) => [...needing, ...others, ...extremes].find((entry) => entry.name === name)!;
/** An open account of the list, as the page reads it. */
const opened = (name: string, over: Partial<PersonRecord> = {}, beside: Partial<OpenPerson> = {}): OpenPerson => {
  const { group: _group, groupCount: _count, ...entry } = called(name);
  return {
    id: entry.id,
    failed: false,
    record: {
      ...entry,
      givenname: entry.kind === "service_account" ? null : (entry.name.split(" ")[0] ?? null),
      sn: entry.kind === "service_account" ? null : entry.name.split(" ").slice(1).join(" "),
      createdAt: "2026-09-01T08:00:00.000Z",
      lockedAt: null,
      groups: [],
      inherited: [],
      passkeys: {
        count: entry.kind === "service_account" || !entry.lastSeen ? 0 : 1,
        lastUsedAt: entry.kind === "service_account" ? null : entry.lastSeen,
      },
      ...over,
    },
    confirming: [],
    phones: [],
    keys: { items: [], total: 0 },
    ...beside,
  };
};
const standing = (name: string, description: string | null = null, over: Partial<PersonRecord["groups"][number]> = {}) => ({
  id: id(800 + name.length),
  name,
  description,
  source: "core" as const,
  manages: false,
  ...over,
});
const device = (name: string, paired: string, used: number) => ({
  id: id(700 + name.length),
  name,
  createdAt: paired,
  lastUsedAt: day(used),
});
const key = (name: string, over: Partial<NonNullable<OpenPerson["keys"]>["items"][number]> = {}) => ({
  id: id(600 + name.length),
  name,
  account: name,
  state: "active" as const,
  prefix: "cld_19bd…",
  lastUsedAt: day(-1),
  expiresAt: null,
  ...over,
});
export const milan = opened(
  "Milan Horvat",
  {
    groups: [standing("lager", null, { manages: true }), standing("werkstatt", null, { manages: true })],
    inherited: [{ id: id(850), name: "alle-im-haus", via: ["werkstatt", "lager"] }],
    passkeys: { count: 2, lastUsedAt: day(0) },
  },
  {
    confirming: [device("Telefon", "2026-09-12T09:00:00.000Z", 0)],
    phones: [device("Tablet Werkstatt", "2026-10-03T09:00:00.000Z", -3)],
    keys: { items: [key("Skripte Lager"), key("Kalender-Abgleich", { account: "Kalender", state: "account_disabled" })], total: 2 },
  },
);
export const fromFreeIpa = opened("Felix Thal", {
  groups: [standing("ipa-labor", null, { source: "freeipa" }), standing("bereitschaft", "Notdienst am Wochenende")],
});
export const ending = opened("Tom Oswald", { groups: [standing("lager", "Wareneingang, Lagerorte und Versand")] });
export const lockedPerson = opened("Mira Solberg", { lockedAt: day(-14) });
export const invitedGuest = opened("Felix Thom");
export const awayAdmin = opened("Henrik Brandt");
export const accountOpen = opened(
  "Import Buchhaltung",
  { groups: [standing("alle-im-haus", "Personen, Gäste und Dienstkonten")] },
  {
    keys: {
      items: [
        key("Nachtlauf", { expiresAt: day(5) }),
        key("Monatsabschluss", { lastUsedAt: null }),
        key("Jahresabschluss 2025", { expiresAt: day(-90), state: "expired" }),
      ],
      total: 3,
    },
  },
);
const longName = "donaudampfschifffahrtsgesellschaftskapitaensmuetzenfabrikation-nord-und-sued";
export const worstPerson = opened(
  "Donaudampfschifffahrtsgesellschaftskapitänsmützenfabrikant",
  {
    mail: "extrem-langer-name-ohne-leerzeichen@eine-sehr-lange-domain.example",
    handle: longName,
    groups: [standing(longName, "Eine sehr lange Beschreibung dessen, wofür diese Gruppe da ist, mit allem, was dazu gehört")],
    inherited: [{ id: id(851), name: longName, via: [longName, "x", "y"] }],
    passkeys: { count: 12, lastUsedAt: day(-964) },
  },
  {
    confirming: null,
    phones: [device(longName, "2020-01-01T09:00:00.000Z", -964)],
    keys: { items: [key(longName, { state: "owner_expired" })], total: 1_234 },
  },
);
export const unreadParts = opened("Ada Renz", {}, { confirming: null, phones: null, keys: null });
