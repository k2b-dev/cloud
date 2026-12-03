import { createSignal, For } from "solid-js";
import { isServer } from "solid-js/web";
import { Pane, Row, Section, SectionSearch, Workspace } from "../src/v2";

// A chat's members as a side panel lists them (the first user of Section search): the section's head holds a magnifier
// beside a deed, and its words filter the rows. The value reaches the search through a condition, as an app may write
// it, so a read outside an owner would make a memo. In the browser, `window.__k2SetQuery` sets the words from outside
// (as the app does when it restores them) and `window.__k2Typed` is every value the search handed back.

declare global {
  interface Window {
    __k2Typed: string[];
    __k2SetQuery: (value: string) => void;
  }
}

const members = ["Nora Weber", "Tobias Brandt", "Lena Hoffmann", "Jonas Keller", "Mira Schulz"];

export const Members = (props: { start: string }) => {
  const [query, setQuery] = createSignal(props.start);
  const [trimmed] = createSignal(false);
  if (!isServer) {
    window.__k2Typed = [];
    window.__k2SetQuery = setQuery;
  }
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
              value={trimmed() ? query().trim() : query()}
              onInput={(value) => {
                if (!isServer) window.__k2Typed.push(value);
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
};
