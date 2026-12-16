import { render } from "solid-js/web";
import { Field, Lookup, Pane, Workspace } from "../src/v2";

// A lookup in each state its list can have (`#mode=`): its load failed, it found nothing, something is chosen while
// the load failed, and matches.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const mode = new URLSearchParams(location.hash.slice(1)).get("mode") ?? "failed";
const root = document.getElementById("root");
if (!root) throw new Error("lookup-states: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Gruppe">
        <Field name="people" label="Personen">
          <Lookup
            label="Personen"
            value={mode === "chosen" ? ["ada"] : []}
            known={[{ value: "ada", label: "Ada Renz" }]}
            onChange={() => {}}
            load={async () => {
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
