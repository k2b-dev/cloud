import { Field, Input } from "@k2b/ui/v2";

type TextProps = {
  value: string;
  maxLength: number;
  rows?: number;
  multiline?: boolean;
  disabled?: boolean;
  onInput: (value: string) => void;
};

const text = (props: TextProps & { label?: string }) => (
  <Input
    label={props.label}
    value={props.value}
    maxLength={props.maxLength}
    multiline={props.multiline}
    rows={props.rows}
    disabled={props.disabled}
    onInput={(value) => props.onInput(value)}
  />
);

/**
 * v2's fields for the drawn parts of the ported screens (`project-settings-port.tsx`), which their screen places in its
 * `Canvas`: the shared label line, control and error line, and a multiline value written as the textarea's content in
 * the server's first picture (a raw textarea's `value` stands there as an attribute, which browsers ignore).
 */
export function PortField(props: TextProps & { label: string; required?: boolean; error?: string }) {
  return (
    <Field label={props.label} required={props.required} error={props.error}>
      {text(props)}
    </Field>
  );
}

/** A text field without a label line, for a section whose heading names it; `label` names it for assistive technology. */
export function PortTextField(props: TextProps & { label: string }) {
  return text(props);
}
