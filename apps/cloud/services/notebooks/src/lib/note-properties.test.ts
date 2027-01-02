import { expect, test } from "bun:test";
import {
  findProperty,
  type NoteProperty,
  noteProperties,
  propertyEdit,
  propertyKey,
  propertyName,
  samePropertyName,
  withHistoryWarning,
  writtenInput,
} from "./note-properties";

const block = (...lines: string[]) => `@_properties\n:::data\n${lines.join("\n")}\n:::\n`;
const properties: NoteProperty[] = [
  { key: "status", name: "Status", kind: "text" },
  { key: "price", name: "Preis", kind: "euro" },
  { key: "due", name: "Fällig am", kind: "date" },
  { key: "done", name: "Fertig", kind: "checkbox" },
];

test("a key is made from the first name, and a second property with that key gets a number", () => {
  const taken = new Set<string>();
  const keys = ["Status", "STATUS!", "Fällig am", "2. Preis (€)", "日本", "€", "a".repeat(80)].map((name) => {
    const key = propertyKey(name, taken);
    taken.add(key);
    return key;
  });
  expect(keys).toEqual(["status", "status-2", "faellig-am", "preis", "property", "property-2", "a".repeat(48)]);
});

test("a name is one line of up to 60 characters, and its case makes no second one", () => {
  expect(propertyName("  Due \n date ")).toBe("Due date");
  expect([propertyName("  "), propertyName("a".repeat(61))]).toEqual([null, null]);
  expect(propertyName("👩‍👩‍👧".repeat(12))).not.toBeNull();
  expect([samePropertyName("FÄLLIG", "fällig"), samePropertyName("Due", "Dues")]).toEqual([true, false]);
});

test("a note shows what has a value, in the order of the notebook and the language of the person", () => {
  const text = `${block("due: 2027-01-15", "gone: 1", "price: 1234.5", "done: false")}# Market\n`;
  const shown = (locale: string) => noteProperties(text, properties, locale).map(({ key, text }) => [key, text.replace(/\s/g, " ")]);
  expect(shown("de")).toEqual([
    ["price", "1.234,50 €"],
    ["due", "15.1.2027"],
    ["done", expect.any(String)],
  ]);
  expect(shown("en")[0]).toEqual(["price", "€1,234.50"]);
  // Nothing in the text below counts, and a note without a block has none.
  expect(noteProperties("# Market\n\n@status\n:::data\nstatus: open\n:::\n", properties, "en")).toEqual([]);
  expect(noteProperties(null, properties, "en")).toEqual([]);
});

test("a value that does not fit its kind stays as it is written and is marked", () => {
  const [price, due] = noteProperties(`${block("price: soon", "due: 2027-02-30")}# Market\n`, properties, "de");
  expect(price).toMatchObject({ value: "soon", text: "soon", unfit: true });
  expect(due).toMatchObject({ value: "2027-02-30", text: "2027-02-30", unfit: true });
});

test("what a person types is stored the same way in every language, or as it was typed", () => {
  const context = { locale: "de", today: "2027-01-02" };
  expect(writtenInput("euro", "1.234,50", context)).toBe("1234.5");
  expect(writtenInput("percent", "12 %", context)).toBe("12");
  expect(writtenInput("date", "15.1.2027", context)).toBe("2027-01-15");
  expect(writtenInput("date", "2027-02-30", context)).toBe("2027-02-30");
  expect(writtenInput("euro", "bald", context)).toBe("bald");
  expect(writtenInput("text", "  ", context)).toBe("");
  // Words that a data block would read as something else stay words.
  expect(writtenInput("text", "42", context)).toBe('"42"');
});

test("a machine names a property by key or name, and is refused what a person would only see marked", () => {
  expect(findProperty([{ key: "a", name: "status", kind: "text" }, ...properties], "status")?.key).toBe("status");
  expect(propertyEdit(properties, { property: "fällig AM", value: "15.1.2027" }, "de")).toEqual({
    property: properties[2]!,
    value: "2027-01-15",
  });
  expect(propertyEdit(properties, { property: "price", value: "" }, "de")).toEqual({ property: properties[1]!, value: null });
  expect(propertyEdit(properties, { property: "price", value: "bald" }, "de")).toEqual({ refused: "unfit", property: properties[1]! });
  expect(propertyEdit(properties, { property: "cost", value: 1 }, "de")).toEqual({ refused: "unknown" });
});

test("a warning above the text leaves the properties at the top", () => {
  expect(withHistoryWarning(`${block("status: open")}# Market\n`, "Incomplete.")).toBe(
    `${block("status: open")}> Incomplete.\n\n# Market\n`,
  );
  expect(withHistoryWarning("# Market\n", "Incomplete.")).toBe("> Incomplete.\n\n# Market\n");
});
