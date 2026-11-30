import { For, render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Canvas, createDraft, Field, Input, Pane, Text, UnsavedBar, Workspace } from "../src/v2";

// A record that a screen draws itself (Grids' record, a port in a Canvas) with its unsaved changes: the form stands in
// the Canvas, long enough that the pane scrolls, and the bar of its unsaved changes is last in the pane. The last
// field is "E-Rechnung", as in the record the design QA saw covered.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const labels = [...Array.from({ length: 14 }, (_, index) => `Angabe ${index + 1}`), "E-Rechnung"];
const stored = Object.fromEntries(labels.map((label) => [label, ""])) as Record<string, string>;

const root = document.getElementById("root");
if (!root) throw new Error("unsaved canvas: #root is missing");
render(() => {
  const draft = createDraft(stored);
  return (
    <LocaleProvider locale="de">
      <Workspace head={<Bar start={<Text type="body">Rechnung 2026-118</Text>} />}>
        <Pane label="Rechnung 2026-118">
          <Canvas label="Rechnung 2026-118">
            <div data-port="" style={{ display: "grid", gap: "12px", padding: "16px" }}>
              <For each={labels}>
                {(label) => (
                  <Field name={label} label={label}>
                    <Input value={draft.value()[label] ?? ""} onInput={(value) => draft.set(label, value)} />
                  </Field>
                )}
              </For>
            </div>
          </Canvas>
          <UnsavedBar draft={draft} onSave={() => undefined} />
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
