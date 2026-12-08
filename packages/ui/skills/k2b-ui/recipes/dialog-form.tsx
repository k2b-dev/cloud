// Recipe: a form in a dialog. "Öffentlich teilen" on a file opens a dialog whose labels stand in one column beside
// their controls (`Field.Beside`), so a short form reads down one edge; on the phone's sheet they stand over their
// controls. What the link will allow stands quiet in the foot, beside the dialog's own one primary.
import { Button, Dialog, Field, Input, List, Pane, Row, Section, SegmentedControl, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

type File = { id: string; name: string; meta: string; icon: string };

const files: File[] = [
  { id: "f1", name: "Angebot 2026-118.pdf", meta: "312 KB · heute, 08:10", icon: "file-type-pdf" },
  { id: "f2", name: "Aufmaß Küche Lindqvist.dxf", meta: "1,8 MB · gestern", icon: "file" },
  { id: "f3", name: "Materialliste.xlsx", meta: "48 KB · 22.11.2026", icon: "file-spreadsheet" },
];
const durations = ["1 Tag", "7 Tage", "30 Tage", "90 Tage", "Ohne Ende"].map((label) => ({ value: label, label }));

export default function ShareFile(props: { passwordError?: string }) {
  const toast = useToast();
  const [sharing, setSharing] = createSignal<File>();
  const [name, setName] = createSignal("");
  const [valid, setValid] = createSignal("7 Tage");
  const open = (file: File) => {
    setName(file.name.replace(/\.[^.]+$/, ""));
    setSharing(file);
  };
  const create = () => {
    setSharing();
    toast("Link erstellt und kopiert", { status: "ok" });
  };
  return (
    <Workspace>
      <Pane label="Projekte">
        <Section icon="folder" title="Projekte" count={files.length}>
          <List label="Dateien in Projekte">
            <For each={files}>
              {(file) => (
                <Row
                  icon={file.icon}
                  lines={[file.name, file.meta]}
                  action={{ label: "Öffentlich teilen", icon: "link", onClick: () => open(file) }}
                />
              )}
            </For>
          </List>
        </Section>
      </Pane>
      <Dialog
        title="Öffentlich teilen"
        meta={sharing()?.name}
        mark={{ icon: "link" }}
        open={sharing() !== undefined}
        onOpenChange={(next) => !next && setSharing()}
        status={valid() === "Ohne Ende" ? "Der Link gilt, bis du ihn löschst." : `Der Link gilt ${valid()}.`}
        foot={
          <>
            <Button onClick={() => setSharing()}>Abbrechen</Button>
            <Button variant="primary" icon="link" onClick={create}>
              Link erstellen
            </Button>
          </>
        }
      >
        <Field.Beside>
          <Field name="name" label="Name" hint="Sieht, wer den Link öffnet.">
            <Input value={name()} onInput={setName} />
          </Field>
          <Field name="valid" label="Gültig">
            <SegmentedControl options={durations} value={valid()} onChange={setValid} wide />
          </Field>
          <Field name="password" label="Passwort" optional="optional" error={props.passwordError}>
            <Input type="password" placeholder="mindestens 8 Zeichen" />
          </Field>
          <Field name="note" label="Notiz" optional="optional">
            <Input multiline rows={2} placeholder="für Besucher des Links" />
          </Field>
        </Field.Beside>
      </Dialog>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default: the dialog open, and open after a refused password.
export const states = {
  dialog: { render: () => <ShareFile />, press: "Öffentlich teilen Angebot 2026-118.pdf" },
  error: { render: () => <ShareFile passwordError="Mindestens 8 Zeichen." />, press: "Öffentlich teilen Angebot 2026-118.pdf" },
};
