import { Check, Setting } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Check, {
  lead: "A setting that is on or off and takes effect at once.",
  start: { label: "Email notifications", checked: true, description: "", setting: false, disabled: false },
  options: ["label", "description", { name: "setting", label: "In a settings row" }, "disabled"],
  variants: {
    On: {},
    Off: { checked: false },
    "With description": { label: "Weekly summary", description: "Every Monday morning." },
    "In a settings row": { label: "Weekly summary", description: "Every Monday morning.", setting: true },
    Disabled: { label: "Two-step sign-in", description: "Required by your organisation.", disabled: true },
  },
  place: "field",
  height: 220,
  example: (p) => {
    const [on, setOn] = createSignal(p.checked);
    return p.setting ? (
      <Setting label={p.label} hint={p.description} compact>
        <Check switch label={p.label} labelHidden checked={on()} onChange={setOn} disabled={p.disabled} />
      </Setting>
    ) : (
      <Check switch label={p.label} description={p.description} checked={on()} onChange={setOn} disabled={p.disabled} />
    );
  },
});
