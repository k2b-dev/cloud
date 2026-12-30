import { Button } from "@k2b/ui/v2";

/** A new key in one field: every character is in sight, one press selects all of them, and "Copy" stands beside them. */
export const KeyField = (props: {
  label: string;
  token: string;
  hint: string;
  /** The words on the button. */
  copy: string;
  copied: boolean;
  onCopy: () => void;
  value?: (value: HTMLElement) => void;
}) => (
  <div class="cloud-account-key" data-port>
    <span class="cloud-account-key__label">{props.label}</span>
    <div class="cloud-account-key__field">
      <code ref={(element) => props.value?.(element)}>{props.token}</code>
      <Button variant="primary" icon={props.copied ? "check" : "copy"} onClick={() => props.onCopy()}>
        {props.copy}
      </Button>
    </div>
    <span class="cloud-account-key__hint">{props.hint}</span>
  </div>
);
