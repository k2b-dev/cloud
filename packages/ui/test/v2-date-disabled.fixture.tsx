import { createSignal } from "solid-js";
import {
  Bar,
  Button,
  Check,
  Choice,
  CodeField,
  CodeInput,
  ColorInput,
  Combobox,
  DateInput,
  DateTimeInput,
  Field,
  ImageInput,
  Input,
  Lookup,
  Pane,
  Rating,
  Section,
  SegmentedControl,
  Select,
  Slider,
  TagsInput,
  TimeInput,
  Workspace,
} from "../src/v2";
import type { CodeFieldHandle } from "../src/v2/code-field";

declare global {
  interface Window {
    __setDateDisabled?: (disabled: boolean) => void;
    __dateSubmits?: number;
    __setCodeCompletion?: (open: boolean) => void;
    __replaceCode?: () => void;
    __codeCompletions?: number;
    __lookupChanges?: number;
  }
}
export const DateDisabledFixture = () => {
  const [disabled, setDisabled] = createSignal(true);
  const [completion, setCompletion] = createSignal(false);
  const [code, setCode] = createSignal("quantity * price");
  const [owners, setOwners] = createSignal<string[]>(["ada"]);
  const people = [
    { value: "ada", label: "Ada Brook" },
    { value: "lee", label: "Lee Rowan" },
  ];
  let editor: CodeFieldHandle | undefined;
  if (typeof window !== "undefined") {
    window.__setDateDisabled = setDisabled;
    window.__dateSubmits = 0;
    window.__setCodeCompletion = setCompletion;
    window.__replaceCode = () => editor?.replace(0, code().length, "total");
    window.__codeCompletions = 0;
    window.__lookupChanges = 0;
  }
  return (
    <form
      id="dates"
      onSubmit={(event) => {
        event.preventDefault();
        window.__dateSubmits = (window.__dateSubmits ?? 0) + 1;
      }}
    >
      <Workspace>
        <Pane
          label="Project dates"
          head={<Bar start="Aurora · project dates" end={<Button onClick={() => setDisabled(!disabled())}>Toggle availability</Button>} />}
        >
          <Section title="Schedule">
            <Field
              label="Delivery date"
              name="delivery"
              disabled={disabled()}
              hint="Available after the project is approved."
              action={{ label: "Review project", onClick: () => {} }}
            >
              <DateInput disabled={false} value="2026-12-15" />
            </Field>
            <Field label="Locked date" name="locked">
              <DateInput disabled value="2026-12-16" />
            </Field>
            <Field label="Start date" name="start">
              <DateInput value="2026-12-17" />
            </Field>
            <Field label="Appointment" name="appointment" disabled={disabled()}>
              <DateTimeInput value="2026-12-18T09:30" />
            </Field>
            <Field.Row>
              <DateTimeInput label="Locked appointment" name="lockedAppointment" disabled value="2026-12-19T10:00" />
            </Field.Row>
            <Field label="Project name" name="project" disabled={disabled()}>
              <Input value="Aurora" />
            </Field>
            <Field label="Priority" name="priority" disabled={disabled()}>
              <Select value="normal" options={["normal", "high"]} />
            </Field>
            <Field label="Regions" name="regions" disabled={disabled()}>
              <Select multiple value={["north"]} options={["north", "south"]} />
            </Field>
            <Field disabled={disabled()}>
              <Check label="Send updates" name="updates" checked />
            </Field>
            <Field label="Shipping" name="shipping" disabled={disabled()}>
              <Choice name="shipping" value="standard" options={["standard", "express"]} />
            </Field>
            <Field label="Dispatch time" name="time" disabled={disabled()}>
              <TimeInput value="10:30" />
            </Field>
            <Field label="Maker" name="maker" disabled={disabled()}>
              <Combobox value="Aurora" onChange={() => {}} load={async () => ({ items: [] })} />
            </Field>
            <Field label="Code" name="code" disabled={disabled()}>
              <CodeInput length={4} value="1234" />
            </Field>
            <Field label="Progress" name="progress" disabled={disabled()}>
              <Slider value={50} />
            </Field>
            <Field label="Rating" name="rating" disabled={disabled()}>
              <Rating value={3} />
            </Field>
            <Field label="Recipients" name="recipients" disabled={disabled()}>
              <TagsInput type="email" />
            </Field>
            <Field label="Project image" name="image" disabled={disabled()}>
              <ImageInput onChange={() => {}} />
            </Field>
            <Field label="Project colour" name="colour" disabled={disabled()}>
              <ColorInput value="#123456" />
            </Field>
            <Field label="Formula" name="formula" disabled={disabled()}>
              <CodeField
                value={code()}
                onInput={setCode}
                ref={(handle) => {
                  editor = handle;
                }}
                popup={
                  completion()
                    ? {
                        at: 0,
                        content: (
                          <CodeField.Option
                            id="formula-total"
                            label="total"
                            onChoose={() => {
                              window.__codeCompletions = (window.__codeCompletions ?? 0) + 1;
                              editor?.replace(0, code().length, "total");
                            }}
                          />
                        ),
                      }
                    : undefined
                }
              />
            </Field>
            <Field label="Format" name="format" disabled={disabled()}>
              <SegmentedControl
                value="pdf"
                options={[
                  { value: "pdf", label: "PDF" },
                  { value: "text", label: "Text" },
                ]}
              />
            </Field>
            <Field label="Delivery method" disabled={disabled()}>
              <SegmentedControl
                value="email"
                options={[
                  { value: "email", label: "Email", href: "#email" },
                  { value: "print", label: "Print", href: "#print" },
                ]}
              />
            </Field>
            <Field label="Owners" disabled={disabled()}>
              <Lookup
                label="Owners"
                disabled={false}
                value={owners()}
                known={people}
                load={async (query) => ({ items: people.filter((person) => person.label.toLowerCase().includes(query.toLowerCase())) })}
                onChange={(next) => {
                  setOwners(next);
                  window.__lookupChanges = (window.__lookupChanges ?? 0) + 1;
                }}
              />
            </Field>
          </Section>
        </Pane>
      </Workspace>
    </form>
  );
};
