import { type LookupLoad, Picker } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const people = ["Lea Brandt", "Tom Adler", "Nora Lind", "Jonas Roth", "Clara Weber", "Sami Yilmaz", "Mira Solberg"].map((name) => ({
  value: name,
  label: name,
  face: { avatar: { name } },
}));
const findPeople: LookupLoad = async (query, { limit }) => ({
  items: people.filter((person) => person.label.toLowerCase().includes(query.toLowerCase())).slice(0, limit),
});
const offline: LookupLoad = async () => {
  throw new Error("Offline");
};

export default showcase(Picker, {
  lead: "Change several choices directly on their value and keep the list open between picks.",
  start: { open: true, label: "Reviewers", placeholder: "Search people", empty: false, failed: false, disabled: false },
  options: ["label", "placeholder", "empty", "failed", "disabled"],
  variants: {
    Reviewers: {},
    Empty: { empty: true },
    Offline: { failed: true },
    Disabled: { open: false, disabled: true },
  },
  opens: "Open",
  height: 440,
  example: (p) => {
    const [names, setNames] = createSignal<string[]>(p.empty ? [] : ["Lea Brandt", "Tom Adler"]);
    return (
      <Picker
        label={p.label}
        placeholder={p.placeholder}
        noResults="Nobody found"
        known={people}
        load={p.failed ? offline : findPeople}
        value={names()}
        onChange={setNames}
        disabled={p.disabled}
      >
        {names().join(", ") || "Add reviewers"}
      </Picker>
    );
  },
});
