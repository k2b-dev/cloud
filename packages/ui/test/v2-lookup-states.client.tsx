import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Field, Lookup, Pane, Workspace } from "../src/v2";

// A lookup in each state its list can have (`#mode=`): its load failed, it found nothing, something is chosen while
// the load failed, and matches. In `several` and `one` a person chooses, and every load waits in `__lookupLoads` for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __lookupLoads: { query: string; answer: () => void; fail: () => void }[];
  }
}

const mode = new URLSearchParams(location.hash.slice(1)).get("mode") ?? "failed";
const live = mode === "several" || mode === "one";
const PEOPLE = ["Ada Renz", "Ben Schulz", "Cleo Wolf", "Dora Lang"].map((label) => ({ value: label.slice(0, 3).toLowerCase(), label }));
const [value, setValue] = createSignal<string[]>(live ? ["eva"] : mode === "chosen" ? ["ada"] : []);
window.__lookupLoads = [];
const root = document.getElementById("root");
if (!root) throw new Error("lookup-states: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Gruppe">
        <Field name="people" label="Personen">
          <Lookup
            label="Personen"
            single={mode === "one"}
            value={value()}
            known={[
              { value: "ada", label: "Ada Renz" },
              { value: "eva", label: "Eva Kern" },
            ]}
            onChange={(next) => live && setValue(next)}
            load={async (query) => {
              if (live)
                return new Promise((resolve, reject) =>
                  window.__lookupLoads.push({
                    query,
                    answer: () => resolve({ items: PEOPLE.filter(({ label }) => label.toLowerCase().includes(query)) }),
                    fail: () => reject(new Error("Not found")),
                  }),
                );
              if (mode === "empty") return { items: [] };
              if (mode === "found") return { items: [{ value: "ben", label: "Ben Schulz" }] };
              throw new Error("Not found");
            }}
          />
        </Field>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
