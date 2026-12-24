import { Field, ImageInput } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const picture =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'><path fill='%23bfdbfe' d='M0 0h48v48H0z'/><circle cx='34' cy='13' r='5' fill='%23fbbf24'/><path fill='%232563eb' d='M0 48V36l15-15 12 12 7-7 14 14v8z'/></svg>";

export default showcase(ImageInput, {
  lead: "Chooses one image, shows it and lets people replace or remove it.",
  start: { label: "Company logo", image: true, round: false, hint: false, error: false, disabled: false },
  options: ["label", { name: "image", label: "Image set" }, "round", "hint", "error", "disabled"],
  variants: {
    Image: {},
    Empty: { image: false },
    Round: { label: "Profile picture", round: true },
    "With hint": { image: false, hint: true },
    Error: { image: false, error: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [image, setImage] = createSignal<string | null>(p.image ? picture : null);
    return (
      <Field label={p.label} hint={p.hint ? "Drop or paste an image." : undefined} error={p.error ? "Add a logo first." : undefined}>
        <ImageInput value={image()} onChange={setImage} round={p.round} disabled={p.disabled} />
      </Field>
    );
  },
});
