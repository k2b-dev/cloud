import { Input } from "@k2b/ui/v2";

/**
 * v2's text field for the drawn parts of the ported screens (`project-settings-port.tsx`), which their screen places in
 * its `Canvas`: the shared look, and a multiline value written as the textarea's content in the server's first picture
 * (a raw textarea's `value` stands there as an attribute, which browsers ignore).
 */
export function PortTextField(props: {
  label: string;
  value: string;
  maxLength: number;
  rows?: number;
  multiline?: boolean;
  disabled?: boolean;
  onInput: (value: string) => void;
}) {
  return (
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
}
