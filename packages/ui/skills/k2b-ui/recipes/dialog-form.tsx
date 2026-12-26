// Recipe: a form in a dialog. "Share publicly" on a file opens a dialog whose labels stand in one column beside
// their controls (`Field.Beside`), so a short form reads down one edge; on the phone's sheet they stand over their
// controls. What the link will allow stands quiet in the foot, beside the dialog's own one primary.
import { Button, Dialog, Field, Input, List, Pane, Row, Section, Select, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";

type File = { id: string; name: string; meta: string; icon: string };

const files: File[] = [
  { id: "f1", name: "Quote 2026-118.pdf", meta: "312 KB · today, 08:10", icon: "file-type-pdf" },
  { id: "f2", name: "Kitchen survey.dxf", meta: "1.8 MB · yesterday", icon: "file" },
  { id: "f3", name: "Material list.xlsx", meta: "48 KB · 22 Nov 2026", icon: "file-spreadsheet" },
];
// five choices of one or two words are too wide for a phone beside each other: a Select, not a SegmentedControl
const durations = ["1 day", "7 days", "30 days", "90 days", "No end date"];

export default function ShareFile(props: { passwordError?: string }) {
  const toast = useToast();
  const [sharing, setSharing] = createSignal<File>();
  const [name, setName] = createSignal("");
  const [valid, setValid] = createSignal("7 days");
  const open = (file: File) => {
    setName(file.name.replace(/\.[^.]+$/, ""));
    setSharing(file);
  };
  const create = () => {
    setSharing();
    toast("Link created and copied", { status: "ok" });
  };
  return (
    <Workspace>
      <Pane label="Projects">
        <Section title="Projects">
          <List label="Files in Projects">
            <For each={files}>
              {(file) => (
                <Row
                  icon={file.icon}
                  lines={[file.name, file.meta]}
                  end={<Button variant="ghost" label={`Share publicly ${file.name}`} icon="link" onClick={() => open(file)} />}
                />
              )}
            </For>
          </List>
        </Section>
      </Pane>
      <Dialog
        title="Share publicly"
        meta={sharing()?.name}
        mark={{ icon: "link" }}
        open={sharing() !== undefined}
        onOpenChange={(next) => !next && setSharing()}
        status={valid() === "No end date" ? "The link works until you delete it." : `The link is valid for ${valid()}.`}
        foot={
          <>
            <Button onClick={() => setSharing()}>Cancel</Button>
            <Button variant="primary" icon="link" onClick={create}>
              Create link
            </Button>
          </>
        }
      >
        <Field.Beside>
          <Field name="name" label="Name" hint="Shown to anyone who opens the link.">
            <Input value={name()} onInput={setName} />
          </Field>
          <Field name="valid" label="Valid for">
            <Select options={durations} value={valid()} onChange={setValid} />
          </Field>
          <Field name="password" label="Password" optional="optional" error={props.passwordError}>
            <Input type="password" placeholder="at least 8 characters" />
          </Field>
          <Field name="note" label="Note" optional="optional">
            <Input multiline rows={2} placeholder="for people who open the link" />
          </Field>
        </Field.Beside>
      </Dialog>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default: the dialog open, and open after a refused password.
export const states = {
  dialog: { render: () => <ShareFile />, press: "Share publicly Quote 2026-118.pdf" },
  error: { render: () => <ShareFile passwordError="At least 8 characters." />, press: "Share publicly Quote 2026-118.pdf" },
};
