import { createDraft, Field, Input, Section, UnsavedBar } from "@k2b/ui/v2";
import { showcase } from "../showcase";

type Project = { name: string; email: string };

/** Stands for a request to your server. */
const store = () => new Promise<void>((done) => setTimeout(done, 800));
const refuse = async () => {
  await store();
  throw new Error("The server did not answer.");
};

export default showcase(UnsavedBar<Project>, {
  lead: "Shows that a settings page has changes, and saves or discards them.",
  start: { name: "Northwind Studio", more: false, saveLabel: "", fails: false },
  options: [
    { name: "name", label: "Name" },
    { name: "more", label: "Second change" },
    "saveLabel",
    { name: "fails", label: "Saving fails" },
  ],
  variants: {
    "One change": {},
    "Two changes": { more: true },
    "A step before saving": { saveLabel: "Preview" },
    "Nothing changed": { name: "Northwind" },
  },
  place: "pane",
  height: 340,
  example: (p) => {
    const draft = createDraft<Project>({ name: "Northwind", email: "hello@example.org" });
    draft.set("name", p.name);
    p.more && draft.set("email", "studio@example.org");
    return (
      <>
        <Section title="Project">
          <Field label="Name">
            <Input value={draft.value().name} onInput={(name) => draft.set("name", name)} />
          </Field>
          <Field label="Contact address">
            <Input type="email" value={draft.value().email} onInput={(email) => draft.set("email", email)} />
          </Field>
        </Section>
        <UnsavedBar draft={draft} saveLabel={p.saveLabel || undefined} onSave={p.fails ? refuse : store} />
      </>
    );
  },
});
