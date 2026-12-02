import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Lookup, Pane, Workspace } from "../src/v2";

// A lookup directly in a dialog, as "Mitglieder hinzufügen" places it: something chosen, a few matches, the hint.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const people = ["Ada Renz", "Ben Schulz", "Clara Vogt", "Dana Ilić"].map((name) => ({ value: name.toLowerCase(), label: name }));
const root = document.getElementById("root");
if (!root) throw new Error("lookup-dialog: #root is missing");
render(() => {
  const [chosen, setChosen] = createSignal<string[]>(["ada renz"]);
  return (
    <Workspace>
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
            label="Personen"
            placeholder="Name oder Adresse"
            value={chosen()}
            onChange={setChosen}
            known={people}
            load={async (query) => ({ items: people.filter((person) => person.label.toLowerCase().includes(query.toLowerCase())) })}
          />
        </Dialog>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
