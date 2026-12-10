import { createSignal, type JSX, mergeProps } from "solid-js";
import { Band, Bar, Button, Field, Input, Pane, Popover, RecordHead, Workspace } from "../src/v2";
import { FieldContext, useField } from "../src/v2/controls";

const Lock = (props: { disabled: boolean; children: JSX.Element }) => {
  const field = useField();
  if (!field) throw new Error("Lock needs a Field");
  return (
    <FieldContext.Provider
      value={mergeProps(field, {
        get disabled() {
          return props.disabled;
        },
      })}
    >
      {props.children}
    </FieldContext.Provider>
  );
};

export const PopoverValueFixture = () => {
  const [value, setValue] = createSignal("North coast print workshop · delivery entrance beside the courtyard, second floor");
  const [open, setOpen] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  if (typeof window !== "undefined") window.__popoverLock = setDisabled;
  return (
    <Workspace head={<Bar start={<RecordHead name="Workshop delivery" />} />}>
      <Pane label="Delivery details">
        <Band>
          <Field label="Destination" hint="Choose where the workshop copies should arrive.">
            <Lock disabled={disabled()}>
              <Popover
                value={value()}
                title="Choose destination"
                open={open()}
                onOpenChange={setOpen}
                content={
                  <>
                    <Field label="Search destinations">
                      <Input placeholder="Town or workshop" />
                    </Field>
                    <Button
                      variant="text"
                      onClick={() => {
                        setValue("Harbour workshop");
                        setOpen(false);
                      }}
                    >
                      Use harbour workshop
                    </Button>
                  </>
                }
              >
                Choose a destination
              </Popover>
            </Lock>
          </Field>
          <Field label="Return destination" error="Choose a destination for returned copies.">
            <Popover value="" title="Return destination" content={<Input label="Return search" />}>
              Choose a destination
            </Popover>
          </Field>
          <Field label="Archived destination" hint="This workshop is closed.">
            <Popover value="Old town workshop" disabled title="Archived destination" content={<Input label="Archive search" />} />
          </Field>
        </Band>
      </Pane>
    </Workspace>
  );
};
