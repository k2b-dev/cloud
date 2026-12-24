import { Field, SegmentedControl } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(SegmentedControl, {
  lead: "Two to five short values side by side, one of them chosen.",
  start: { label: "Image format", content: "words", wide: false, compact: false, hint: false, disabled: false },
  options: [
    "label",
    { name: "content", values: { words: "Words", both: "Icons and words", icons: "Icons" } },
    "wide",
    "compact",
    "hint",
    "disabled",
  ],
  variants: {
    Words: {},
    "Icons and words": { label: "Image position", content: "both" },
    "Icons only": { label: "Image position", content: "icons" },
    "Full width": { wide: true },
    Compact: { compact: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 220,
  example: (p) => {
    const [format, setFormat] = createSignal("png");
    const [align, setAlign] = createSignal("left");
    return (
      <Field label={p.label} hint={p.hint ? "You can export it again in another one." : undefined}>
        {p.content === "words" ? (
          <SegmentedControl
            value={format()}
            onChange={setFormat}
            wide={p.wide}
            compact={p.compact}
            disabled={p.disabled}
            options={[
              { value: "png", label: "PNG" },
              { value: "jpeg", label: "JPEG" },
              { value: "webp", label: "WebP" },
            ]}
          />
        ) : (
          <SegmentedControl
            value={align()}
            onChange={setAlign}
            wide={p.wide}
            compact={p.compact}
            disabled={p.disabled}
            options={[
              { value: "left", label: "Left", icon: "align-left", iconOnly: p.content === "icons" || undefined },
              { value: "right", label: "Right", icon: "align-right", iconOnly: p.content === "icons" || undefined },
            ]}
          />
        )}
      </Field>
    );
  },
});
