import { expect, test } from "bun:test";
import { ICON_LIST } from "./icon-list";
import { iconNames } from "./icon-names";
import { searchIconNames, searchIcons } from "./icon-search";
import { iconSuggestions } from "./icon-suggestions";

const find = (language: string, query: string) =>
  searchIcons(iconSuggestions(language), query, new Intl.Collator(language).compare).map((item) => item.label);
const first = (language: string, words: readonly string[]) => Object.fromEntries(words.map((word) => [word, find(language, word)[0]]));

test("what a person in an office types comes first, in German", () => {
  const wanted = {
    brot: "Brot",
    Rechnung: "Beleg",
    urlaub: "Flugzeug",
    kunde: "Person",
    schulung: "Schule",
    drucker: "Drucker",
    telefon: "Telefon",
    schlüssel: "Schlüssel",
    schluessel: "Schlüssel",
    schlussel: "Schlüssel",
    gebaeude: "Gebäude",
    LOHN: "Bargeld",
    vertrag: "Dokument",
    müll: "Papierkorb",
    karte: "Karte",
    einkaufswagen: "Warenkorb",
    lkw: "Lastwagen",
    truck: "Lastwagen",
    invoice: "Beleg",
  };
  expect(first("de", Object.keys(wanted))).toEqual(wanted);
});

test("and in English, also with a German word", () => {
  const wanted = {
    invoice: "Receipt",
    holiday: "Plane",
    customer: "User",
    printer: "Printer",
    phone: "Phone",
    key: "Key",
    office: "Building",
    salary: "Cash",
    contract: "Document",
    bin: "Trash",
    lorry: "Truck",
    TRUCK: "Truck",
    drucker: "Printer",
    schlüssel: "Key",
    brot: "Bread",
  };
  expect(first("en", Object.keys(wanted))).toEqual(wanted);
});

test("the exact name of a suggestion puts it first, in either language, on a German and on an English page", () => {
  const umlauts: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue", ß: "ss" };
  const wrong: string[] = [];
  for (const page of ["de", "en"]) {
    const compare = new Intl.Collator(page, { sensitivity: "base" }).compare;
    // also as a keyboard without umlauts writes it, and the name in the font
    for (const [name, , en, , de] of ICON_LIST)
      for (const typed of new Set([en, de, de.replace(/[äöüß]/gi, (letter) => umlauts[letter]!), name])) {
        const found = searchIcons(iconSuggestions(page), typed, compare)[0];
        if (found?.value !== `ti ti-${name}`) wrong.push(`${page}: "${typed}" finds ${found?.value} before ${name}`);
      }
  }
  // no icon has a name that means another icon in the other language, so there is no exception
  expect(wrong).toEqual([]);
}, 20_000);

test("after an exact name come the names that begin with the word, then its other words", () => {
  const icon = (label: string, ...names: string[]) => ({ label, names, keywords: ["lock"] });
  const source = [icon("Alarm"), icon("Lock open"), icon("Zugang", "Lock"), icon("Lock"), icon("Big lock")];
  expect(searchIcons(source, "lock", (left, right) => left.localeCompare(right)).map((item) => item.label)).toEqual([
    "Lock",
    "Zugang",
    "Lock open",
    "Big lock",
    "Alarm",
  ]);
});

test("a word in the middle and two words find their icon, an unknown word finds none", () => {
  expect(find("de", "karte")).toContain("Kreditkarte");
  expect(find("en", "card credit")).toEqual(["Credit card"]);
  expect(find("de", "kredit karte")).toEqual(["Kreditkarte"]);
  for (const nothing of ["qwertz", "brot qwertz", "ß", "🚚"]) expect(find("de", nothing)).toEqual([]);
});

test("the names of all icons: the name itself, then those that begin with it, then a word, then a part of one", () => {
  const names = ["a-car", "car", "car-crane", "oscar", "scarf", "truck"];
  expect(searchIconNames(names, "Car")).toEqual(["car", "car-crane", "a-car", "oscar", "scarf"]);
  expect(searchIconNames(names, "crane car")).toEqual(["car-crane"]);
  // two letters are only looked for where a word begins
  expect(searchIconNames(names, "ca")).toEqual(["car", "car-crane", "a-car"]);
  expect(searchIconNames(iconNames(), "truck loading")[0]).toBe("truck-loading");
});

test("a name is English: a word with an umlaut or a sign is never left out to find something", () => {
  for (const query of ["öl", "truck €", "€", "größe", "…", ""]) expect(searchIconNames(iconNames(), query), query).toEqual([]);
});
