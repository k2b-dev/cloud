import { Field, Inline, Rating, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Rating, {
  lead: "One to five stars, to give a rating or to show one.",
  start: { label: "How was your visit?", value: 4, readOnly: false, hint: false, error: false, disabled: false },
  options: ["label", "readOnly", "hint", "error", "disabled"],
  variants: {
    Rated: {},
    "Not rated yet": { value: 0 },
    "With hint": { value: 5, hint: true },
    Error: { value: 0, error: true },
    "Average, read only": { value: 4.2, readOnly: true },
    Disabled: { value: 3, disabled: true },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [stars, setStars] = createSignal<number | undefined>(p.value || undefined);
    return p.readOnly ? (
      <Inline>
        <Rating readOnly value={p.value} />
        <Text type="meta">{p.value} from 38 visits</Text>
      </Inline>
    ) : (
      <Field label={p.label} hint={p.hint ? "Only we see this." : undefined} error={p.error ? "Choose one to five stars." : undefined}>
        <Rating value={stars()} onChange={setStars} disabled={p.disabled} />
      </Field>
    );
  },
});
