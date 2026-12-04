import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Group, Pane, Row, Section, Workspace } from "../src/v2";

// The deeds of a head are `Action`s as anywhere (Warenfluss "Angaben"): "Hinzufügen" with `items` opens its choices as
// a menu, "Prüfen" shows its progress while `busy`; a Group's text deed and its "…" (`menu`) with `items` open theirs
// too. `window.__k2Busy(true)` rebuilds the section's actions with "Prüfen" busy, as an app's state does. Every choice
// writes its words to `window.__k2Deeds`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Deeds?: string[];
    __k2Busy?: (busy: boolean) => void;
    __k2Notes?: (state: "two" | "second" | "renamed" | "both") => void;
  }
}

const deed = (words: string) => () => {
  window.__k2Deeds = [...(window.__k2Deeds ?? []), words];
};

const [busy, setBusy] = createSignal(false);
window.__k2Busy = setBusy;

// Two deeds with the same words in the head of "Notizen": `__k2Notes("second")` removes the first (the second stays the
// same object), `__k2Notes("renamed")` rebuilds the second with new words, as an app's state does;
// `__k2Notes("both")` does both in one step.
const first = { label: "Bearbeiten", icon: "pencil", onClick: deed("Bearbeiten 1") };
const second = { label: "Bearbeiten", icon: "pencil", onClick: deed("Bearbeiten 2") };
const [notes, setNotes] = createSignal<"two" | "second" | "renamed" | "both">("two");
window.__k2Notes = setNotes;
const noteActions = () => {
  const state = notes();
  if (state === "two") return [first, second] as const;
  if (state === "second") return [second] as const;
  return [{ ...second, label: "Speichern" }] as const;
};

const root = document.getElementById("root");
if (!root) throw new Error("head actions: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Einlieferung">
          <Section
            title="Angaben"
            actions={[
              {
                label: "Hinzufügen",
                icon: "plus",
                items: [
                  { label: "Position", onClick: deed("Position") },
                  { label: "Notiz", onClick: deed("Notiz") },
                ],
              },
              { label: "Prüfen", icon: "check", busy: busy(), onClick: deed("Prüfen") },
            ]}
          >
            <Group
              title="Lieferung 4711"
              actions={[
                {
                  label: "Status",
                  items: [
                    { label: "Angekommen", onClick: deed("Angekommen") },
                    { label: "Fehlt", onClick: deed("Fehlt") },
                  ],
                },
              ]}
              menu={{ label: "Mehr zur Lieferung", items: [{ label: "Teilen", onClick: deed("Teilen") }] }}
            >
              <Row lines={["Kommode, Eiche"]} />
            </Group>
          </Section>
          <Section title="Notizen" actions={noteActions()}>
            <Row lines={["Kante links bestoßen"]} />
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
