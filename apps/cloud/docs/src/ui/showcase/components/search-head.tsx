import { Chip, Pane, SearchHead, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(SearchHead, {
  lead: "The head of a search window: the whole line is one text field.",
  start: { value: "", placeholder: "Search invoices", scope: false, busy: false },
  options: [
    "value",
    "placeholder",
    { name: "scope", label: "An area before the field" },
    { name: "busy", label: "A sign after the field" },
  ],
  variants: {
    Empty: {},
    "With words": { value: "northwind" },
    "In one area": { scope: true, placeholder: "Search in Archive" },
    Searching: { value: "northwind", busy: true },
  },
  place: "pane",
  height: 160,
  example: (p) => {
    const [query, setQuery] = createSignal(p.value);
    return (
      <Pane
        head={
          <SearchHead
            label="Search invoices"
            placeholder={p.placeholder}
            value={query()}
            onInput={setQuery}
            results={{ expanded: false }}
            start={p.scope && <Chip icon="archive">Archive</Chip>}
            end={p.busy && <Text muted>Searching …</Text>}
            onCancel={() => setQuery("")}
          />
        }
      >
        <Text muted>The results stand here.</Text>
      </Pane>
    );
  },
});
