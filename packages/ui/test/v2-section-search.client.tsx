import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { Pane, Row, Section, SectionSearch, Workspace } from "../src/v2";

// A chat's members as a side panel lists them (the first user of Section search): the section's head holds a magnifier
// beside a deed, and its words filter the rows. `window.__k2Query`, set before the fixture mounts, is the words the
// page starts with; `window.__k2Typed` is every value the search handed back.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Query?: string;
    __k2Typed: string[];
  }
}

const members = ["Nora Weber", "Tobias Brandt", "Lena Hoffmann", "Jonas Keller", "Mira Schulz"];

const root = document.getElementById("root");
if (!root) throw new Error("section-search: #root is missing");
window.__k2Typed = [];
render(() => {
  const [query, setQuery] = createSignal(window.__k2Query ?? "");
  const shown = () => members.filter((name) => name.toLowerCase().includes(query().toLowerCase()));
  return (
    <Workspace>
      <Pane label="Info">
        <Section
          title="Mitglieder"
          count={members.length}
          search={
            <SectionSearch
              label="Mitglieder suchen"
              value={query()}
              onInput={(value) => {
                window.__k2Typed.push(value);
                setQuery(value);
              }}
            />
          }
          actions={[{ label: "Hinzufügen", icon: "user-plus" }]}
        >
          <For each={shown()}>{(name) => <Row lines={[name]} />}</For>
        </Section>
        <Section title="Dateien" count={2}>
          <Row lines={["Angebot.pdf"]} />
        </Section>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
