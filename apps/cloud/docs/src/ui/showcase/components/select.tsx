import { Field, type LookupLoad, Select, type SelectOption } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const states = ["Draft", "Sent", "Partly paid", "Cancelled", { value: "Paid", label: "Paid", disabled: true }];
const priorities: SelectOption[] = [
  { value: "", label: "No priority", icon: "minus" },
  { value: "urgent", label: "Urgent", icon: "alert-triangle", color: "#dc2626" },
  { value: "high", label: "High", icon: "arrow-up", color: "#ea580c" },
  { value: "low", label: "Low", icon: "arrow-down", color: "#2563eb" },
];
const countries = [
  "Austria",
  "Belgium",
  "Czechia",
  "Denmark",
  "Finland",
  "France",
  "Germany",
  "Iceland",
  "Italy",
  "Netherlands",
  "Norway",
  "Poland",
  "Sweden",
  "Switzerland",
];
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const people = [
  "Lea Brandt",
  "Tom Adler",
  "Nora Lind",
  "Jonas Roth",
  "Clara Weber",
  "Sami Yilmaz",
  "Mira Solberg",
  "Henrik Vogel",
  "Lena Kaya",
  "Paul Fischer",
].map((name) => ({ value: name, label: name, face: { avatar: { name } } }));

/** Stands for a request to the server; `signal` stops it when the person types on. */
const findPeople: LookupLoad = async (text, { limit }) => ({
  items: people.filter((person) => person.label.toLowerCase().includes(text.trim().toLowerCase())).slice(0, limit),
});
const findNobody: LookupLoad = async () => ({ items: [] });
const fails: LookupLoad = () => Promise.reject(new Error("offline"));

export default showcase(Select, {
  lead: "One or several choices from a list that opens, with a search for long lists.",
  start: {
    open: false,
    label: "Status",
    value: "Sent",
    placeholder: "Choose a status",
    multiple: false,
    long: false,
    icons: false,
    search: false,
    openOnFocus: false,
    oneLine: false,
    answer: "matches",
    hint: false,
    error: false,
    subtle: false,
    disabled: false,
  },
  options: [
    "label",
    "placeholder",
    "multiple",
    { name: "long", label: "Long list" },
    { name: "icons", label: "Icons" },
    { name: "search", label: "Search people" },
    { name: "openOnFocus", label: "Opens with the focus" },
    { name: "oneLine", label: "Several in one line" },
    { name: "answer", label: "The search", values: { matches: "Finds people", nothing: "Finds nothing", failed: "Fails" } },
    "hint",
    "error",
    { name: "subtle", label: "Subtle" },
    "disabled",
  ],
  variants: {
    "List open": { open: true },
    "Long list": { open: true, label: "Country", placeholder: "Choose a country", long: true, value: "Germany" },
    "With icons": { open: true, label: "Priority", icons: true, value: "high" },
    Several: { open: true, label: "Working days", multiple: true },
    "Search several": { open: true, label: "Assignees", placeholder: "Search people", search: true, multiple: true },
    "A list at once": { open: true, label: "Assignees", placeholder: "Search people", search: true, multiple: true, openOnFocus: true },
    "Several in one line": {
      open: true,
      label: "Assignees",
      placeholder: "Choose people",
      search: true,
      multiple: true,
      openOnFocus: true,
      oneLine: true,
    },
    "Search one": { label: "Contact", placeholder: "Search people", search: true, value: "Nora Lind" },
    "Nobody found": { open: true, label: "Contact", placeholder: "Search people", search: true, value: "", answer: "nothing" },
    "Search failed": { open: true, label: "Contact", placeholder: "Search people", search: true, value: "", answer: "failed" },
    Error: { error: true },
    Subtle: { subtle: true },
    Disabled: { disabled: true },
  },
  opens: "List open",
  place: "field",
  height: 440,
  example: (p) => {
    const [choice, setChoice] = createSignal(p.error ? "" : p.value);
    const [days, setDays] = createSignal<string[]>(["Monday", "Thursday"]);
    const [team, setTeam] = createSignal<string[]>(["Lea Brandt", "Tom Adler"]);
    return (
      <Field
        label={p.label}
        hint={
          p.search && p.multiple && p.oneLine
            ? "Enter takes the row that typing or the arrow keys marked. The mouse shows its row, and a click takes it."
            : p.hint
              ? "People see it at once."
              : undefined
        }
        error={p.error && !p.multiple ? (choice() ? undefined : "Choose one.") : undefined}
      >
        {p.search && p.multiple ? (
          <Select
            multiple
            placeholder={p.placeholder}
            noResults="Nobody found"
            load={p.answer === "nothing" ? findNobody : p.answer === "failed" ? fails : findPeople}
            openOnFocus={p.openOnFocus || p.oneLine}
            oneLine={p.oneLine}
            known={people}
            value={team()}
            onChange={setTeam}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        ) : p.search ? (
          <Select
            placeholder={p.placeholder}
            noResults="Nobody found"
            load={p.answer === "nothing" ? findNobody : p.answer === "failed" ? fails : findPeople}
            openOnFocus={p.openOnFocus}
            known={people}
            value={choice()}
            onChange={setChoice}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        ) : p.multiple ? (
          <Select
            multiple
            options={weekdays}
            value={days()}
            onChange={setDays}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        ) : (
          <Select
            options={p.long ? countries : p.icons ? priorities : states}
            value={choice()}
            onChange={setChoice}
            placeholder={p.placeholder}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        )}
      </Field>
    );
  },
});
