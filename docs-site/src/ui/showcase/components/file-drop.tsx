import { FileDrop, Section, Text, useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(FileDrop, {
  lead: "Takes files that people drop, paste or choose.",
  start: { hint: "", images: false, limit: false, single: false, chosen: false, disabled: false },
  options: [
    "hint",
    { name: "images", label: "Pictures only" },
    { name: "limit", label: "At most 5 MB each" },
    { name: "single", label: "One file" },
    "disabled",
  ],
  variants: {
    "Any file": {},
    "Pictures only": { hint: "JPG or PNG, up to 5 MB", images: true, limit: true },
    "One file": { hint: "One PDF or picture", single: true },
    "With chosen files": { hint: "2 of 5 files", chosen: true },
    Disabled: { hint: "Uploading 2 files…", disabled: true },
  },
  place: "field",
  height: 320,
  example: (p) => {
    const [names, setNames] = createSignal<string[]>(p.chosen ? ["Quote 118.pdf", "Front view.jpg"] : []);
    const toast = useToast();
    const skip = (files: File[]) => toast(`Skipped ${files.map((file) => file.name).join(", ")}`, { status: "bad" });
    const take = (files: File[]) => {
      const added = files.map((file) => file.name);
      setNames(p.single ? added : [...names(), ...added]);
    };
    return (
      <Section title="Attachments">
        <FileDrop
          onFiles={take}
          onReject={skip}
          accept={p.images ? "image/*" : undefined}
          maxSize={p.limit ? 5_000_000 : undefined}
          single={p.single}
          hint={p.hint}
          disabled={p.disabled}
        />
        <Text type="meta">{names().length ? `Chosen: ${names().join(", ")}` : "No files chosen yet"}</Text>
      </Section>
    );
  },
});
