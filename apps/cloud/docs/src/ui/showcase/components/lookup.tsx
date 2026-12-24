import { Lookup, type LookupLoad } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const people: LookupItem[] = [
  { value: "lea", label: "Lea Brandt", meta: "lea.brandt@example.org" },
  { value: "tom", label: "Tom Adler", meta: "tom.adler@example.org" },
  { value: "nora", label: "Nora Lind", meta: "nora.lind@example.org", unavailable: "Already in the project" },
  { value: "jonas", label: "Jonas Roth", meta: "jonas.roth@example.org" },
  { value: "clara", label: "Clara Weber", meta: "clara.weber@example.org" },
  { value: "sami", label: "Sami Yilmaz", meta: "sami.yilmaz@example.org" },
  { value: "mira", label: "Mira Solberg", meta: "mira.solberg@example.org" },
];
const withFaces = people.map((person) => ({ ...person, face: { avatar: { name: person.label } } }));

/** Stands for a request to the server; `signal` stops it when the person types on. */
const search =
  (list: readonly LookupItem[]): LookupLoad =>
  async (text, { limit }) => {
    await new Promise((done) => setTimeout(done, 300));
    return { items: list.filter((item) => item.label.toLowerCase().includes(text.toLowerCase())).slice(0, limit) };
  };
const never: LookupLoad = () => new Promise(() => {});
const fails: LookupLoad = () => Promise.reject(new Error("offline"));

export default showcase(Lookup, {
  lead: "A search field over a list that loads its matches while the person types.",
  start: { label: "People", chosen: true, single: false, faces: true, answer: "matches", limit: 5, disabled: false },
  options: [
    "label",
    "single",
    { name: "faces", label: "Avatars" },
    {
      name: "answer",
      label: "The search",
      values: { matches: "Finds people", loading: "Is loading", failed: "Fails", nothing: "Finds nothing" },
    },
    { name: "limit", min: 2, max: 7 },
    "disabled",
  ],
  variants: {
    Several: {},
    "One choice": { single: true },
    "Names only": { faces: false, chosen: false },
    Loading: { answer: "loading", chosen: false },
    "Nothing found": { answer: "nothing", chosen: false },
    Failed: { answer: "failed", chosen: false },
    Disabled: { disabled: true },
  },
  defaults: { limit: 8 },
  place: "field",
  loads: true,
  height: 500,
  example: (p) => {
    const [chosen, setChosen] = createSignal<string[]>(p.chosen ? ["lea"] : []);
    return (
      <Lookup
        label={p.label}
        placeholder="Name"
        value={chosen()}
        onChange={setChosen}
        single={p.single}
        limit={p.limit}
        disabled={p.disabled}
        known={p.faces ? withFaces : people}
        load={
          p.answer === "loading"
            ? never
            : p.answer === "failed"
              ? fails
              : p.answer === "nothing"
                ? search([])
                : p.faces
                  ? search(withFaces)
                  : search(people)
        }
      />
    );
  },
});
