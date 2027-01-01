import { type ColorGradient, ColorInput, Field, Mark } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const swatches = ["#2563eb", "#047857", "#7c3aed", "#c2410c", "#0e7490"];

export default showcase(ColorInput, {
  lead: "Picks a colour from swatches, on a colour wheel or by its code.",
  start: {
    open: true,
    label: "Accent colour",
    value: "#2563eb",
    presets: true,
    compact: false,
    custom: true,
    none: false,
    opacity: false,
    gradients: false,
    button: "none",
    preview: false,
    disabled: false,
  },
  options: [
    "label",
    { name: "presets", label: "Swatches" },
    "compact",
    { name: "custom", label: "Own colours" },
    { name: "none", label: "“No colour”" },
    "opacity",
    { name: "gradients", label: "Gradient" },
    { name: "button", label: "Round button", values: { none: "None", dot: "Full", ring: "Ring" } },
    "preview",
    "disabled",
  ],
  variants: {
    "Picker open": {},
    Swatches: { open: false },
    "Code only": { open: false, presets: false },
    Compact: { open: false, compact: true },
    "Fixed colours": { open: false, label: "Project colour", custom: false, preview: true },
    "Opacity and gradient": { label: "Fill", opacity: true, gradients: true },
    "Round button": { open: false, label: "Fill colour", button: "dot", none: true },
    "No colour": { open: false, label: "Label colour", value: "", none: true },
    Disabled: { open: false, disabled: true },
  },
  defaults: { custom: true },
  opens: "Picker open",
  place: "field",
  height: 420,
  example: (p) => {
    const [color, setColor] = createSignal(p.value);
    const [gradient, setGradient] = createSignal<ColorGradient | undefined>({ to: "#7c3aed", angle: 135 });
    return (
      <Field label={p.label}>
        <ColorInput
          value={color()}
          onChange={setColor}
          swatches={p.presets ? swatches : undefined}
          compact={p.compact}
          custom={p.custom}
          none={p.none}
          opacity={p.opacity}
          gradient={p.gradients ? gradient() : undefined}
          onGradientChange={p.gradients ? setGradient : undefined}
          button={p.button === "dot" || p.button === "ring" ? p.button : undefined}
          preview={p.preview ? <Mark icon="folder" color={color()} /> : undefined}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
