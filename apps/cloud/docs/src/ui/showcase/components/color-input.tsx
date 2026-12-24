import { ColorInput, Field, Mark } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const swatches = ["#2563eb", "#047857", "#7c3aed", "#c2410c", "#0e7490"];

export default showcase(ColorInput, {
  lead: "Picks a colour from swatches, from a colour area or by its code.",
  start: {
    open: true,
    label: "Accent colour",
    value: "#2563eb",
    presets: true,
    compact: false,
    custom: true,
    none: false,
    preview: false,
    disabled: false,
  },
  options: [
    "label",
    { name: "presets", label: "Swatches" },
    "compact",
    { name: "custom", label: "Own colours" },
    { name: "none", label: "“No colour”" },
    "preview",
    "disabled",
  ],
  variants: {
    "Picker open": {},
    Swatches: { open: false },
    "Code only": { open: false, presets: false },
    Compact: { open: false, compact: true },
    "Fixed colours": { open: false, label: "Project colour", custom: false, preview: true },
    "No colour": { open: false, label: "Label colour", value: "", none: true },
    Disabled: { open: false, disabled: true },
  },
  defaults: { custom: true },
  opens: "Picker open",
  place: "field",
  height: 340,
  example: (p) => {
    const [color, setColor] = createSignal(p.value);
    return (
      <Field label={p.label}>
        <ColorInput
          value={color()}
          onChange={setColor}
          swatches={p.presets ? swatches : undefined}
          compact={p.compact}
          custom={p.custom}
          none={p.none}
          preview={p.preview ? <Mark icon="folder" color={color()} /> : undefined}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
