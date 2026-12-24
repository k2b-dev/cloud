import { Empty, Illustration, Row, Section, SectionSearch } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const members = [
  { name: "Clara Brandt", role: "Owner" },
  { name: "Jonas Roth", role: "Can edit" },
  { name: "Lea Brandt", role: "Can edit" },
  { name: "Lena Weber", role: "Can view" },
];

const matching = (words: string) => {
  const wanted = words.trim().toLowerCase();
  return members.filter((member) => member.name.toLowerCase().includes(wanted));
};

export default showcase(SectionSearch, {
  lead: "Opens a search field in the head of a section and filters its rows.",
  start: { label: "Search members", value: "" },
  options: ["label", { name: "value", label: "Search words" }],
  variants: {
    Closed: {},
    "With words": { value: "brandt" },
    "Nothing found": { value: "Max" },
  },
  place: "pane",
  height: 300,
  example: (p) => {
    const [query, setQuery] = createSignal(p.value);
    return (
      <Section
        title="Members"
        measure
        count={matching(query()).length}
        search={<SectionSearch label={p.label} value={query()} onInput={setQuery} />}
      >
        <For each={matching(query())} fallback={<Empty illustration={<Illustration name="search" />} text="No matching members." />}>
          {(member) => <Row avatar={{ name: member.name }} lines={[member.name, member.role]} />}
        </For>
      </Section>
    );
  },
});
