// Recipe: a form with a required field, a range limit, an error from the server at its field, and a conflict that
// blocks saving. The form state lives in the app; the primitives only show it. This form has a page of its own; a
// form over the page is a `Dialog`. Its buttons are the pane's `foot`: a bar at its end on a wide screen, fixed at the
// bottom of the phone's window, so "Save" stays in reach from every field.
import { Band, Button, Check, Choice, Combobox, Facts, Field, Input, Notice, Pane, Picker, Select, Workspace } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";

type Values = { name: string; kind: string; interval: string; url: string };
type Errors = Partial<Record<keyof Values, string>>;

const source: Values = { name: "Stock updates", kind: "Polling", interval: "30", url: "" };
// What the server answered on the last save: one error at its field, one conflict for the whole form.
const answer: Errors = { url: "Enter the source address.", interval: "At least 60 seconds." };

type Props = { values?: Values; errors?: Errors; conflict?: boolean; saving?: boolean; maker?: boolean; people?: boolean };

// The usual spellings of makers, as a marketplace knows them; a maker it does not know is typed as it is.
const MAKERS: readonly LookupItem[] = [
  { value: "brandt-timber", label: "Brandt Timber", meta: "142 items" },
  { value: "timberland", label: "Timber Land", meta: "38 items" },
  { value: "hollandia", label: "Hollandia", meta: "6 items" },
];

// Who looks after the source, picked from the directory: each with a face, a group with its mark, and one who cannot
// be chosen, with the reason (`unavailable`).
const PEOPLE: readonly LookupItem[] = [
  { value: "lead", label: "Shift lead", face: { avatar: { name: "Shift lead" } } },
  { value: "g-ops", label: "Operations", meta: "Group · 6 people", face: { mark: { icon: "users-group", color: "#22c55e" } } },
  { value: "planner", label: "Planner", face: { avatar: { name: "Planner" } } },
  { value: "buyer", label: "Buyer", unavailable: "Away" },
];

export default function SourceForm(props: Props) {
  const [maker, setMaker] = createSignal("");
  const [owners, setOwners] = createSignal(["lead", "g-ops"]);
  const values = props.values ?? source;
  const errors = props.errors ?? answer;
  const conflict = props.conflict ?? true;
  return (
    <Workspace>
      <Pane
        label="New source"
        footFixed
        foot={
          <>
            <Button href="#">Cancel</Button>
            {/* the one primary of the page: dimmed while the conflict lasts, turning while the save runs */}
            <Button variant="primary" type="submit" disabled={conflict} busy={props.saving}>
              Save
            </Button>
          </>
        }
      >
        {conflict && (
          <Notice tone="warn" title="Changed in the meantime" actions={[{ label: "Reload", icon: "refresh" }]}>
            Someone else changed this source. Reload before you save.
          </Notice>
        )}
        <Band>
          <Field name="name" label="Name" required hint="How the source appears in the list." error={errors.name}>
            <Input value={values.name} />
          </Field>
          <Field.Row>
            <Field name="kind" label="Type">
              <Select options={["Webhook", "Polling"]} value={values.kind} />
            </Field>
            <Field name="interval" label="Interval" optional="seconds" error={errors.interval}>
              <Input type="number" value={values.interval} min={60} max={86400} />
            </Field>
          </Field.Row>
          <Field name="url" label="Address" required error={errors.url}>
            <Input type="url" value={values.url} />
          </Field>
        </Band>
        {props.people && (
          <Band>
            <Field name="owners" label="Responsible" hint="They are told when the source fails.">
              <Select
                multiple
                placeholder="Search people and groups"
                noResults="Nobody found"
                value={owners()}
                onChange={setOwners}
                known={PEOPLE}
                load={async (query) => ({ items: PEOPLE.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())) })}
              />
            </Field>
          </Band>
        )}
        {props.maker && (
          <Band>
            <Field name="maker" label="Manufacturer" hint="As printed on the label. The list suggests the usual spelling.">
              <Combobox
                value={maker()}
                onChange={setMaker}
                load={async (query) => ({ items: MAKERS.filter((item) => item.label.toLowerCase().includes(query.toLowerCase())) })}
              />
            </Field>
          </Band>
        )}
        <Band>
          <Choice name="notify" label="Notify" options={["On every error", "Once a day"]} value="On every error" />
          <Check name="active" switch label="Active at once" checked />
        </Band>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  // a new source: nothing sent yet, so no field shows an error
  fresh: () => <SourceForm values={{ name: "", kind: "Webhook", interval: "", url: "" }} errors={{}} conflict={false} />,
  // the save came back with errors at their fields; nothing blocks the next save
  errors: () => <SourceForm values={{ ...source, name: "" }} errors={{ ...answer, name: "Required." }} conflict={false} />,
  saving: () => <SourceForm errors={{}} conflict={false} saving />,
  // who looks after it, picked from the directory: people with their faces, a group with its mark
  people: () => <SourceForm errors={{}} conflict={false} people />,
  // several values changed where they stand, each at once; the rest of the form is not involved
  picker: () => {
    const [names, setNames] = createSignal(["Planning", "Sales"]);
    return (
      <Workspace>
        <Pane label="Price list">
          <Band>
            <Facts
              items={[
                { label: "Valid from", value: "1 March 2026" },
                {
                  label: "Teams",
                  value: (
                    <Picker
                      label="Teams"
                      placeholder="Search teams"
                      noResults="No team found"
                      options={["Planning", "Sales", "Support", "Design"]}
                      value={names()}
                      onChange={setNames}
                    >
                      {names().join(", ") || "Add teams"}
                    </Picker>
                  ),
                },
              ]}
            />
          </Band>
        </Pane>
      </Workspace>
    );
  },
  // who made it: any text, with the usual spellings suggested while typing
  maker: () => <SourceForm errors={{}} conflict={false} maker />,
};
