import { parseNoteLink } from "@k2b/editor/markdown/lib/heading-anchors";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import { membersOf, type PropertyValue, propertyBlockEnd, readProperties, writtenValue } from "@k2b/editor/markdown/lib/property-block";
import { normalizeTag } from "@k2b/editor/markdown/lib/tags";
import {
  accountOf,
  isFactKind,
  isMemberKind,
  type MemberKind,
  readMember,
  readValue,
  showMember,
  showValue,
  typedValue,
  VALUE_KINDS,
  type Value,
  type ValueContext,
  type ValueKind,
} from "@k2b/editor/values";

/**
 * A property of a notebook. Its notes store only the key and a value (`property-block.ts` in `@k2b/editor`), so a new
 * name or kind is seen in every note and changes none.
 */
export type NoteProperty = {
  /** Made from the first name, such as `status`; it never changes. */
  key: string;
  name: string;
  kind: ValueKind;
};

export const PROPERTY_KINDS = VALUE_KINDS;
/** A data block, and so the block of the values, holds 64 entries. */
export const PROPERTY_LIMIT = 50;
export const PROPERTY_NAME_MAX = 60;

/** A name as it is stored: one line without spaces at its edges; null when it is empty or too long. */
export const propertyName = (given: string): string | null => {
  const name = given.normalize("NFC").replace(/\s+/g, " ").trim();
  return name && Array.from(name).length <= PROPERTY_NAME_MAX ? name : null;
};

/** Upper and lower case make no difference between two names. */
export const samePropertyName = (a: string, b: string): boolean => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

const LETTERS = new Map([
  ["ä", "ae"],
  ["ö", "oe"],
  ["ü", "ue"],
  ["ß", "ss"],
  ["æ", "ae"],
  ["ø", "o"],
  ["ł", "l"],
]);

/** The key for a new name: `Due date` is `due-date`, and `due-date-2` where that one exists. */
export const propertyKey = (name: string, taken: ReadonlySet<string>): string => {
  const plain = name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[äöüßæøł]/g, (letter) => LETTERS.get(letter)!)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  const key = plain || "property";
  for (let count = 1; ; count++) {
    const next = count === 1 ? key : `${key}-${count}`;
    if (!taken.has(next)) return next;
  }
};

/** A person, a tag or a link in a property. */
export type PropertyMember = {
  /** As the text holds it. */
  stored: string;
  /** As this kind reads it, such as `#garden` for `Garden`; null when it does not fit. */
  member: string | null;
  /** What people read: a name, a title, an address. */
  text: string;
};

/** A property of a note as it is drawn: `text` is its value in the person's language. */
export type NotePropertyValue = NoteProperty & {
  value: Value;
  text: string;
  /** The value does not fit the kind; it stays as it is written. */
  unfit: boolean;
  /** The people, tags or links of the value, in their order. Only a property of such a kind has them. */
  members?: PropertyMember[];
};

/** The account of a person in a property, as the server knows it today. The note stores only its id. */
export type PropertyPerson = {
  id: string;
  name: string;
  /** What tells two people with the same name apart, and what a command line takes. */
  account: string;
  avatarHash: string | null;
};
/** People by the id of their account; `null` is an account that no longer exists. */
export type PropertyPeople = Readonly<Record<string, PropertyPerson | null>>;

const memberOf = (kind: MemberKind, stored: string, nameOf: ValueContext["nameOf"]): PropertyMember => {
  const member = readMember(kind, stored);
  return { stored, member, text: member === null ? stored : showMember(member, { nameOf }) };
};

const shown = (property: NoteProperty, stored: Value, context: ValueContext): NotePropertyValue => {
  const value = readValue(property.kind, stored, { locale: context.locale });
  if (isMemberKind(property.kind) && typeof stored === "string") {
    const { kind } = property;
    const members = membersOf(stored).map((member) => memberOf(kind, member, context.nameOf));
    return { ...property, value: value ?? stored, text: members.map(({ text }) => text).join(", "), unfit: value === null, members };
  }
  return value === null
    ? { ...property, value: stored, text: String(stored), unfit: true }
    : { ...property, value, text: showValue(property.kind, value, context), unfit: false };
};

/**
 * The properties with a value in this text, in the order of the notebook. A value whose property is gone is not among
 * them, and neither is a fact about the note: no text holds one.
 */
export const noteProperties = (
  text: string | null,
  properties: readonly NoteProperty[],
  locale: string,
  nameOf?: ValueContext["nameOf"],
): NotePropertyValue[] => propertyValues(readProperties(text ?? ""), properties, locale, nameOf);

/** As `noteProperties`, of values that were read already. */
export const propertyValues = (
  read: readonly PropertyValue[],
  properties: readonly NoteProperty[],
  locale: string,
  nameOf?: ValueContext["nameOf"],
): NotePropertyValue[] => {
  const values = new Map(read.map(({ key, value }) => [key, value]));
  return properties.flatMap((property) => {
    const value = values.get(property.key);
    return value === undefined || isFactKind(property.kind) ? [] : [shown(property, value, { locale, nameOf })];
  });
};

const membersIn = (
  read: readonly PropertyValue[],
  properties: readonly Pick<NoteProperty, "key" | "kind">[],
  kind: MemberKind,
): string[] => {
  const keys = new Set(properties.filter((property) => property.kind === kind).map(({ key }) => key));
  return [
    ...new Set(
      read.flatMap(({ key, value }) =>
        keys.has(key) && typeof value === "string" ? membersOf(value).flatMap((stored) => readMember(kind, stored) ?? []) : [],
      ),
    ),
  ];
};

/** The names of the tags that stand in a property. They are tags of the note like those in its text. */
export const propertyTags = (read: readonly PropertyValue[], properties: readonly Pick<NoteProperty, "key" | "kind">[]): string[] =>
  membersIn(read, properties, "tags").map(normalizeTag);

/** The notes that a property links to, by their short ids. */
export const propertyLinks = (read: readonly PropertyValue[], properties: readonly Pick<NoteProperty, "key" | "kind">[]): string[] => [
  ...new Set(membersIn(read, properties, "link").flatMap((member) => parseNoteLink(member)?.noteId ?? [])),
];

/** The accounts of the people in the properties of a note. */
export const propertyAccounts = (read: readonly PropertyValue[], properties: readonly Pick<NoteProperty, "key" | "kind">[]): string[] =>
  membersIn(read, properties, "person").flatMap((member) => accountOf(member) ?? []);

/** All tags of a note, each once: first those in its properties, then those in its text. */
export const allNoteTags = (text: string | null, properties: readonly Pick<NoteProperty, "key" | "kind">[]): string[] => [
  ...new Set([...propertyTags(readProperties(text ?? ""), properties), ...noteTags(text)]),
];

/** What a person is called in a list with these people: two with the same name are told apart by their accounts. */
export const personName = (person: PropertyPerson, others: Iterable<PropertyPerson | null>): string =>
  [...others].some((other) => other && other.id !== person.id && samePropertyName(other.name, person.name))
    ? `${person.name} (${person.account})`
    : person.name;

/** What a typed text becomes behind the key: its value, or the text itself where it does not fit the kind. */
export const writtenInput = (kind: ValueKind, typed: string, context: ValueContext): string => {
  if (!typed.trim()) return "";
  return writtenValue(readValue(kind, typed, context) ?? typed);
};

/** The text that a field opens with. */
export const propertyInput = ({ kind, value, unfit }: NotePropertyValue, locale: string): string =>
  unfit ? String(value) : typedValue(kind, value, { locale });

/** The property that a key or a name means; a key comes first. */
export const findProperty = (properties: readonly NoteProperty[], given: string): NoteProperty | undefined =>
  properties.find(({ key }) => key === given) ?? properties.find(({ name }) => samePropertyName(name, given));

/** A value that a machine sets: the property and the value as it is stored, or why it cannot be. */
export const propertyEdit = (
  properties: readonly NoteProperty[],
  { property: given, value }: { property: string; value: Value | null },
  locale: string,
): { property: NoteProperty; value: Value | null } | { refused: "unknown" } | { refused: "unfit" | "fact"; property: NoteProperty } => {
  const property = findProperty(properties, given);
  if (!property) return { refused: "unknown" };
  if (isFactKind(property.kind)) return { refused: "fact", property };
  if (value === null || value === "") return { property, value: null };
  const read = readValue(property.kind, value, { locale });
  return read === null ? { refused: "unfit", property } : { property, value: read };
};

/** A note whose history is incomplete, with a warning above its text. The properties stay at the top, or they would be read as text. */
export const withHistoryWarning = (text: string, warning: string): string => {
  const start = propertyBlockEnd(text);
  return `${text.slice(0, start)}> ${warning}\n\n${text.slice(start)}`;
};
