import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import {
  Bar,
  Button,
  Canvas,
  Dialog,
  Digest,
  Disclosure,
  Facts,
  Field,
  Input,
  Loading,
  Notice,
  Pane,
  Popover,
  Section,
  Text,
  UnsavedBar,
  Workspace,
} from "../src/v2";

// One edge around the buttons of a dialog and of a small panel, and one left edge in a detail column: every kind of
// dialog foot (a question, a form, a wide one, one with a status, a stage, one with the docked UnsavedBar, one without
// buttons), a Popover with `foot` (short, and longer than the window), and a column of sections, facts and events as a
// v2 side pane, as ported markup with its own padding, and as the body of a section in a v1 DetailPanel.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2OneEdge?: (kind: Kind | null) => void;
  }
}

export type Kind = "question" | "form" | "wide" | "status" | "wrapped" | "stage" | "unsaved" | "empty";

const portCss = `
.own { padding: 16px 24px; }
.own h3 { margin: 0 0 8px; font: var(--k2-t-body); font-weight: 600; }
`;

const events = () => [
  { id: "1", icon: "calendar-event", text: "Der Termin steht jetzt am Montag", time: "Heute, 15:54" },
  { id: "2", icon: "user", text: "Kim Beispiel übernimmt die Aufgabe", time: "Heute, 14:41" },
];

const Column = () => (
  <>
    <Digest timeline label="Verlauf" activity={events()} />
    <Loading rows={2} lines={2} lead="timeline" />
  </>
);

const App = () => {
  const [kind, setKind] = createSignal<Kind | null>(null);
  const close = () => setKind(null);
  window.__k2OneEdge = (next) => {
    if (next === "question")
      return void Dialog.confirm({
        title: "Eintrag löschen?",
        description: "Der Eintrag und seine Kommentare werden gelöscht.",
        confirm: "Löschen",
        danger: true,
      });
    setKind(next);
  };
  const status = () =>
    kind() === "status"
      ? "3 ausgewählt"
      : kind() === "wrapped"
        ? "Die Änderung wurde nicht gespeichert, weil die Verbindung fehlt."
        : undefined;
  return (
    <Workspace>
      <Pane.Split>
        <Pane label="Aufgaben">
          <Bar
            end={
              <>
                <Popover
                  title="Fällig"
                  content={
                    <Field label="Datum" name="due">
                      <Input value="21.12." onInput={() => {}} />
                    </Field>
                  }
                  foot={
                    <>
                      <Button>Entfernen</Button>
                      <Button variant="primary">Speichern</Button>
                    </>
                  }
                >
                  Fällig
                </Popover>
                <Popover
                  title="Viele Felder"
                  content={
                    <For each={Array.from({ length: 24 }, (_, index) => index + 1)}>
                      {(index) => (
                        <Field label={`Feld ${index}`} name={`field-${index}`}>
                          <Input value="" onInput={() => {}} />
                        </Field>
                      )}
                    </For>
                  }
                  foot={<Button variant="primary">Übernehmen</Button>}
                >
                  Felder
                </Popover>
              </>
            }
          />
          <Dialog
            title="Aufgabe"
            open={kind() !== null}
            onOpenChange={(open) => !open && close()}
            wide={kind() === "wide"}
            stage={kind() === "stage"}
            status={status()}
            foot={
              kind() === "empty" ? null : kind() === "unsaved" ? (
                <UnsavedBar changes={{ count: () => 2, discard: () => {}, save: async () => {} }} />
              ) : (
                <>
                  <Button onClick={close}>Abbrechen</Button>
                  <Button variant="primary">Speichern</Button>
                </>
              )
            }
          >
            {kind() === "stage" ? (
              <Canvas label="Spalten">
                <Text>Inhalt in Spalten</Text>
              </Canvas>
            ) : (
              <Field label="Titel" name="title">
                <Input value="Neue Kaffeemaschine" onInput={() => {}} />
              </Field>
            )}
          </Dialog>
        </Pane>
        <Pane label="Detail" side width={{ min: 320, default: 420 }}>
          <Section title="Beschreibung">
            <Text>Den Wasseranschluss prüfen.</Text>
          </Section>
          <Section title="Verlauf">
            <Column />
          </Section>
          <Canvas label="Eigene Spalte">
            <div class="own" data-port="" data-probe="port">
              <h3>Verlauf</h3>
              <Column />
              <Disclosure title="Mehr zur Aufgabe" inline open>
                <Facts items={[{ label: "Nummer", value: "128" }]} />
                <Digest timeline label="Mehr Verlauf" activity={events()} />
              </Disclosure>
            </div>
          </Canvas>
          <Canvas label="Eigenes Markup">
            {/* an app's own column that is no port (no `data-port`): its padding is the edge too */}
            <div class="own" data-probe="bare">
              <h3>Verlauf</h3>
              <Digest timeline label="Offener Eintrag" activity={events().map((entry, index) => ({ ...entry, selected: index === 1 }))} />
              <Loading rows={2} lines={2} lead="timeline" />
            </div>
          </Canvas>
          {/* the section body of a v1 DetailPanel, whose panel gives the edge; its v2 parts carry their own scope */}
          <div class="k2b-detail-panel">
            <div class="k2b-section__body" data-probe="panel">
              <div class="k2-ui">
                <Column />
                <Notice tone="note">Nur für dich sichtbar.</Notice>
              </div>
            </div>
          </div>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("one-edge: #root is missing");
const style = document.createElement("style");
style.textContent = portCss;
document.head.append(style);
render(() => <App />, root);
window.__k2Mounted = true;
