import type { PeopleEntry, PeopleNeed, PeopleOverview, PeoplePage } from "@k2b/cloud/contracts";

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
    handle: kind === "agent" ? null : handle,
    mail: kind === "agent" ? null : `${handle}@solberg-kramer.example`,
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
  entry("Tom Oswald", "guest", ["Lager"], -1, {
    mail: "t.oswald@auental.example",
    expires: lastDay("2026-12-03"),
    why: "ends",
    at: lastDay("2026-12-03"),
  }),
  entry("Karla Winter", "guest", ["Büro"], -4, {
    mail: "winter@architektur-winter.example",
    expires: lastDay("2026-12-05"),
    why: "ends",
    at: lastDay("2026-12-05"),
  }),
  entry("Import Buchhaltung", "agent", ["Alle im Haus"], 0, { why: "key", at: day(5) }),
  entry("Henrik Brandt", "person", ["Büro"], -118, { admin: true, why: "admin", at: day(-118) }),
  entry("Felix Thom", "guest", ["Alle im Haus"], null, { mail: "f.thom@holzwerk.example", why: "invited", at: day(-34) }),
];
export const others: PeopleEntry[] = [
  entry("Ada Renz", "person", ["Werkstatt"], 0, { admin: true }),
  entry("Angebotsentwurf", "agent", ["Alle im Haus"], -1),
  entry("Anika Weber", "person", ["Büro", "Werkstatt"], -15),
  entry("Clara Neumann", "person", ["Büro"], -2, { admin: true }),
  entry("Erik Lang", "person", ["ipa-labor", "Lehrlinge", "Alle im Haus"], -77, { source: "freeipa", expires: lastDay("2027-09-30") }),
  entry("Felix Thal", "person", ["ipa-projekte", "ipa-labor", "Bereitschaft", "Alle im Haus"], 0, {
    source: "freeipa",
    admin: true,
    expires: lastDay("2028-03-31"),
  }),
  entry("Hannah Stein", "person", ["Empfang"], -18),
  entry("Jana Kramer", "person", ["Werkstatt"], 0),
  entry("Jonas Hartwig", "person", ["Büro", "Werkstatt"], -44),
  entry("Jonas Kern", "person", ["Lager"], 0),
  entry("Karim Haddad", "guest", ["Fotostudio"], -4, { mail: "k.haddad@studio-haddad.example", expires: lastDay("2027-01-31") }),
  entry("Lena Hartwig", "person", ["Bereitschaft"], 0),
  entry("Milan Horvat", "person", ["Werkstatt", "Lager"], 0),
  entry("Mira Solberg", "person", ["Büro"], -14, { locked: true }),
  entry("Petra Lindqvist", "guest", ["Empfang"], -6, { mail: "petra@lindqvist-metall.example", expires: lastDay("2027-06-30") }),
  entry("Sami Yilmaz", "guest", ["Fotostudio"], -1, { mail: "s.yilmaz@bildhaus.example", expires: lastDay("2027-02-28") }),
  entry("Wochenbericht", "agent", ["Werkstatt", "Alle im Haus"], 0),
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
  entry("王小明", "person", ["Büro"], 0, { handle: "wang.xiaoming" }),
  entry("محمد العربي", "guest", ["Empfang"], -964, { handle: "m.alarabi", expires: lastDay("2099-12-31") }),
  entry("Familie 👩‍👩‍👧 Oswald", "guest", [], -1, { handle: "familie.oswald", mail: null }),
];
const filler = (index: number) =>
  entry(`Person ${String(index).padStart(5, "0")}`, "person", ["Alle im Haus"], -(index % 60), { handle: `person.${index}` });
export const many = (count: number) => Array.from({ length: count }, (_, index) => filler(index + 1));

const ends = (days: Record<number, number>) => Array.from({ length: 30 }, (_, index) => days[index] ?? 0);
export const overview: PeopleOverview = {
  person: { total: 128, needs: 1, ends: ends({ 27: 1 }) },
  guest: { total: 176, needs: 3, ends: ends({ 1: 1, 3: 1, 15: 1, 27: 1, 29: 4 }) },
  agent: { total: 8, needs: 1, ends: ends({}) },
};
export const worstOverview: PeopleOverview = {
  person: { total: 4_120, needs: 12_345, ends: ends(Object.fromEntries(Array.from({ length: 30 }, (_, index) => [index, 1_234]))) },
  guest: { total: 8_312, needs: 0, ends: ends({}) },
  agent: { total: 48, needs: 0, ends: ends({}) },
};
const zero = { total: 0, needs: 0, ends: ends({}) };
export const emptyOverview: PeopleOverview = { person: { ...zero, total: 128 }, guest: { ...zero, total: 176 }, agent: zero };

export const page = (items: PeopleEntry[], total: number | null = items.length, next: string | null = null): PeoplePage => ({
  items,
  total,
  next,
});
