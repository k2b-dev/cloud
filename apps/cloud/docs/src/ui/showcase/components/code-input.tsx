import { CodeInput, Field } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(CodeInput, {
  lead: "A short code from a message or another device, one box for each character.",
  start: {
    label: "Verification code",
    value: "",
    length: 6,
    characters: "digits",
    autocomplete: "one-time-code",
    rejected: false,
    disabled: false,
  },
  options: ["label", { name: "length", min: 4, max: 8 }, "characters", { name: "rejected", label: "Rejected" }, "disabled"],
  variants: {
    "Verification code": {},
    "Half typed": { value: "419" },
    "Pairing code": { label: "Pairing code", value: "K7P2", length: 4, characters: "alphanumeric", autocomplete: "off" },
    Rejected: { value: "419207", rejected: true },
    Disabled: { value: "419207", disabled: true },
  },
  defaults: { length: 6, characters: "digits", autocomplete: "one-time-code" },
  place: "field",
  height: 260,
  example: (p) => {
    const [code, setCode] = createSignal(p.value);
    const [error, setError] = createSignal(p.rejected ? "This code has expired." : "");
    const [complete, setComplete] = createSignal("");
    return (
      <Field label={p.label} hint={complete() ? `Checking ${complete()}…` : "Type or paste the whole code."} error={error()}>
        <CodeInput
          value={code()}
          onInput={(next) => {
            setCode(next);
            setError("");
            setComplete("");
          }}
          onComplete={setComplete}
          length={p.length}
          characters={p.characters}
          autocomplete={p.autocomplete}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
