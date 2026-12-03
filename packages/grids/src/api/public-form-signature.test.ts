import { expect, test } from "bun:test";
import { publicFormSignature } from "./public-form-signature";

const base = {
  form: {
    config: {
      title: "Auftrag",
      description: "Wir melden uns.",
      fields: [
        { fieldId: "F1", label: "Name", helpText: "Wie im Ausweis", required: true, defaultValue: "Mia" },
        { fieldId: "F2", label: "Ich bin einverstanden." },
      ],
      validations: [{ leftFieldId: "F1", operator: "before", rightFieldId: "F2" }],
    },
  },
  fields: [
    { id: "F1", name: "Name", type: "text", config: { maxLength: 80 }, updatedAt: "2026-12-01T10:00:00Z" },
    { id: "F2", name: "Einwilligung", type: "select", config: { options: [{ id: "A", label: "Ja" }] } },
  ],
  inlineTargetFields: { TABLE2: [{ id: "F9", name: "Titel", type: "text" }] },
};
const changed = (change: (copy: typeof base) => void) => {
  const copy = structuredClone(base);
  change(copy);
  return publicFormSignature(copy);
};

test("the signature changes with everything a visitor answers to", () => {
  const signatures = [
    publicFormSignature(base),
    changed((copy) => (copy.form.config.title = "Anfrage")),
    changed((copy) => (copy.form.config.description = "Wir rufen an.")),
    changed((copy) => (copy.form.config.fields[0]!.label = "Vor- und Nachname")),
    changed((copy) => (copy.form.config.fields[0]!.helpText = "Rufname genügt")),
    changed((copy) => (copy.form.config.fields[0]!.required = false)),
    changed((copy) => (copy.form.config.fields[1]!.label = "Ich bin mit Werbung einverstanden.")),
    changed((copy) => copy.form.config.fields.reverse()),
    changed((copy) => (copy.form.config.validations[0]!.operator = "after")),
    changed((copy) => (copy.fields[0]!.type = "longtext")),
    changed((copy) => (copy.fields[0]!.config = { maxLength: 20 })),
    changed((copy) => (copy.fields[1]!.config = { options: [{ id: "A", label: "Nein" }] })),
    changed((copy) => (copy.inlineTargetFields.TABLE2[0]!.name = "Name")),
  ];
  expect(new Set(signatures).size).toBe(signatures.length);
});

test("it stays with what a question starts with and when a field was touched", () => {
  expect(changed((copy) => (copy.form.config.fields[0]!.defaultValue = "Ada"))).toBe(publicFormSignature(base));
  expect(changed((copy) => (copy.fields[0]!.updatedAt = "2026-12-02T10:00:00Z"))).toBe(publicFormSignature(base));
});
