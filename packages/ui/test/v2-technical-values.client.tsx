import { render } from "solid-js/web";
import { Facts, Pane, Section, Workspace } from "../src/v2";
import { technicalValues } from "./v2-technical-values";

// The access data of a client of the sign-in service in a side column: values read sign by sign. They are long on
// purpose, as real addresses are; the test reads where they break.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("technical values: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Zugang">
        <Section title="Zugang">
          <Facts items={technicalValues.map(([label, value]) => ({ label, value, mono: true, copy: value, hint: "Eingerichtet" }))} />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
