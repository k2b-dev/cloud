import { Icon } from "@k2b/ui/v2";

/**
 * A box to tick in the app's colour: 22 px beside the item's title, 16 px before a subtask. A press beside it counts
 * too, so a finger finds it.
 */
// k2b-ui gap: `Check` has one size and the primary's colour; the title's box and the app's tone are drawn here.
export default function Tick(props: {
  label: string;
  size: "title" | "row";
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label class="it-tick" classList={{ "it-tick-title": props.size === "title" }} data-port="">
      <input
        type="checkbox"
        aria-label={props.label}
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => {
          const checked = event.currentTarget.checked;
          // The caller owns the state: a change it refuses leaves the box as it was.
          event.currentTarget.checked = props.checked;
          props.onChange(checked);
        }}
      />
      <Icon name="check" />
    </label>
  );
}
