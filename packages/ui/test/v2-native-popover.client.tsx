import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Canvas, Dialog, Menu, Pane, Popover, SegmentedControl, Text, useToast, Workspace } from "../src/v2";

const Editor = () => {
  const toast = useToast();
  const [kind, setKind] = createSignal("Termin");
  const ask = () => {
    delete document.body.dataset.answer;
    return Dialog.confirm({ title: "Titel ersetzen?", confirm: "Ersetzen" }).then((answer) => {
      document.body.dataset.answer = String(answer);
    });
  };
  return (
    <>
      <input aria-label="Titel" />
      <SegmentedControl
        label="Art"
        value={kind()}
        onChange={setKind}
        options={[
          { value: "Aufgabe", label: "Aufgabe" },
          { value: "Termin", label: "Termin" },
        ]}
      />
      <button id="template" type="button" onClick={() => void ask()}>
        Vorlage wählen
      </button>
      <Menu
        label="Optionen"
        items={[
          {
            title: `${kind()}vorlagen`,
            items: [
              {
                label: "Übernehmen",
                onClick: () => {
                  document.body.dataset.picked = "yes";
                },
              },
              { label: "Titel aus Vorlage", onClick: () => void ask() },
              { label: "Titel nach Bestätigung", onClick: ask },
              { label: "Lieferantenbesuch", description: "Ein Termin mit Anfahrt und Besprechung." },
              { label: "Anlieferung" },
              { label: "Besprechung" },
              { label: "Abholung" },
            ],
          },
          "separator",
          { label: "Vorlage erstellen" },
        ]}
      />
      <Popover title="Hinweis" content={<Text>Vorlagen behalten den Entwurf.</Text>}>
        Hinweis öffnen
      </Popover>
      <button type="button" onClick={() => toast("Entwurf gespeichert")}>
        Melden
      </button>
    </>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("native-popover: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Kalender">
        <Canvas label="Schnellerfassung">
          <button
            type="button"
            onClick={() => {
              const editor = document.getElementById("editor");
              if (editor instanceof HTMLDialogElement) editor.showModal();
              else editor?.showPopover();
            }}
          >
            Entwurf öffnen
          </button>
          {window.location.hash === "#modal" ? (
            <dialog id="editor">
              <Editor />
            </dialog>
          ) : (
            <div id="editor" popover="auto">
              <Editor />
            </div>
          )}
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
