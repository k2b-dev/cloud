import { createSignal } from "solid-js";
import { Button, Dialog, Field, Input, type LookupLoad, Pane, Select, Workspace } from "../src/v2";

/** A long form in a dialog: its last field searches for people, right above the dialog's own buttons. */
const people = ["Ada Alt", "Ben Brandt", "Clara Conrad", "Dario Falk", "Edda Engel", "Emre Haas"].map((label) => ({ value: label, label }));
const load: LookupLoad = async (query) => ({ items: people.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase())) });

export const Demo = () => {
  const [open, setOpen] = createSignal(false);
  const [chosen, setChosen] = createSignal<string[]>(["Ada Alt"]);
  return (
    <Workspace>
      <Pane label="Tasks">
        <Button onClick={() => setOpen(true)}>Edit</Button>
        <Dialog
          title="Edit task"
          open={open()}
          onOpenChange={setOpen}
          foot={
            <>
              <Button onClick={() => setOpen(false)}>Cancel</Button>
              <Button variant="primary">Save</Button>
            </>
          }
        >
          <Field label="First field">
            <Select multiple placeholder="Search people" noResults="Nobody found" load={load} />
          </Field>
          {["Title", "Place", "Room", "Phone", "Start", "End", "Duration", "Cost", "Note", "Link", "Colour"].map((label) => (
            <Field label={label}>
              <Input value="" />
            </Field>
          ))}
          <Field label="Assignees">
            <Select
              multiple
              placeholder="Search people"
              noResults="Nobody found"
              value={chosen()}
              onChange={setChosen}
              known={people.filter(({ value }) => chosen().includes(value))}
              load={load}
            />
          </Field>
        </Dialog>
      </Pane>
    </Workspace>
  );
};
