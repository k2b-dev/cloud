import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Lookup, Pane, Workspace } from "../src/v2";

// A lookup directly in a dialog, as "Mitglieder hinzufügen" places it: something chosen and a few matches. `#limit=`
// sets how many matches a search shows (8 by default), `#people=` how many people there are to find (4 by default,
// at most 12).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const options = new URLSearchParams(location.hash.slice(1));
const roster = [
  "Ada Renz",
  "Ben Schulz",
  "Clara Vogt",
  "Dana Ilić",
  "Emil Brandt",
  "Frida Haas",
  "Gero Lindner",
  "Hanna Pohl",
  "Ida Kranz",
  "Jonas Wolf",
  "Kira Sommer",
  "Lea Martens",
];
const people = roster.slice(0, Number(options.get("people") ?? 4)).map((name) => ({ value: name.toLowerCase(), label: name }));
const limit = Number(options.get("limit") ?? 8);
const root = document.getElementById("root");
if (!root) throw new Error("lookup-dialog: #root is missing");
render(() => {
  const [chosen, setChosen] = createSignal<string[]>(["ada renz"]);
  return (
    <Workspace touch={options.has("touch")}>
      <Pane label="Gruppe">
        <Dialog
          title="Mitglieder hinzufügen"
          open
          onOpenChange={() => {}}
          foot={
            <>
              <Button>Abbrechen</Button>
              <Button variant="primary">Hinzufügen</Button>
            </>
          }
        >
          <Lookup
            single={options.has("single")}
            label="Personen"
            placeholder="Name oder Adresse"
            value={chosen()}
            onChange={setChosen}
            known={people}
            limit={limit}
            load={async (query) => ({ items: people.filter((person) => person.label.toLowerCase().includes(query.toLowerCase())) })}
          />
        </Dialog>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
