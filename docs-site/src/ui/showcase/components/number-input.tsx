import { Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const rangeError = (text: string, min: number, max: number) =>
  Number(text) < min || Number(text) > max ? `Enter a number from ${min} to ${max}.` : undefined;

export default showcase(Input, {
  lead: "A quantity, a size or an amount of money to type.",
  start: {
    label: "Quantity",
    value: "12",
    min: 1,
    max: 100,
    end: "",
    optional: "",
    decimals: false,
    amount: false,
    subtle: false,
    disabled: false,
  },
  options: [
    "label",
    { name: "min", min: 0, max: 10 },
    { name: "max", min: 10, max: 1000, step: 10 },
    { name: "end", label: "Unit in the field" },
    { name: "optional", label: "Unit in the label" },
    { name: "decimals", label: "Decimals" },
    { name: "amount", label: "Large amount" },
    { name: "subtle", label: "Subtle" },
    "disabled",
  ],
  variants: {
    Quantity: {},
    "Unit in the field": { label: "Width", value: "640", max: 1000, end: "px" },
    "Unit in the label": { label: "Weight", value: "18", optional: "kg" },
    Price: { label: "Unit price", value: "25.90", end: "€", decimals: true },
    "Large amount": { label: "Amount received", value: "1,240.50", end: "€", decimals: true, amount: true },
    "Out of range": { value: "140" },
    Subtle: { label: "Suggested price", value: "25.90", end: "€", decimals: true, subtle: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 260,
  example: (p) => {
    const [value, setValue] = createSignal(p.value);
    return (
      <Field label={p.label} optional={p.optional} error={p.decimals ? undefined : rangeError(value(), p.min, p.max)}>
        <Input
          type={p.decimals ? undefined : "number"}
          inputMode={p.decimals ? "decimal" : undefined}
          min={p.decimals ? undefined : p.min}
          max={p.decimals ? undefined : p.max}
          variant={p.subtle ? "subtle" : undefined}
          amount={p.amount}
          align={p.end && !p.amount ? "end" : undefined}
          end={p.end}
          value={value()}
          onInput={setValue}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
