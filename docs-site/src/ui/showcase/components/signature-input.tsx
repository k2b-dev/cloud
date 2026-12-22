import { Field, SignatureInput, type SignatureValue } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const drawn: SignatureValue = {
  kind: "drawn",
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 90" width="260" height="90"><g fill="currentColor"><path d="M14.5 59Q41.1 45 50.3 27.6Q59.5 10.1 51.1 6.6Q42.8 3.1 38.5 21.4Q34.2 39.6 30.3 57.3Q26.4 75 19.9 77.8Q13.4 80.5 21.8 76Q30.1 71.5 48.3 74.4Q66.5 77.4 75.3 64.4Q84 51.5 83 64.6Q82 77.7 91 64.6Q100 51.5 100.1 64.6Q100.2 77.7 110.1 63.6Q120 49.5 120.8 63.6Q121.6 77.7 133.9 66.6Q146.2 55.5 153.1 64.5Q160 73.5 185.1 65.5Q210.2 57.5 230.1 59.2L249.9 61A1 1 0 0 0 250.1 59Q209.8 54.5 184.9 62.5Q160 70.5 152.9 61.5Q145.8 52.5 134.1 63.4Q122.4 74.3 121.2 60.4Q120 46.5 109.9 60.4Q99.8 74.3 99.9 61.4Q100 48.5 91 61.4Q82 74.3 83 61.4Q84 48.5 74.7 61.6Q65.5 74.6 47.7 71.6Q29.9 68.5 20.2 74Q10.6 79.5 20.1 78.2Q29.6 77 33.7 58.7Q37.8 40.4 41.5 22.6Q45.2 4.9 50.9 7.4Q56.5 9.9 47.7 26.4Q38.9 43 26.2 50L13.5 57A1.1 1.1 0 0 0 14.5 59Z"/></g></svg>`,
};

export default showcase(SignatureInput, {
  lead: "Takes a signature, drawn with a finger, a pen or the mouse, or typed as a name.",
  start: { label: "Signature", signed: false, allowTyped: true, hint: false, error: false, disabled: false, readOnly: false },
  options: ["label", { name: "signed", label: "Signed" }, "allowTyped", "hint", "error", "disabled", "readOnly"],
  variants: {
    Empty: {},
    Signed: { signed: true },
    "Drawing only": { allowTyped: false },
    "With hint": { hint: true },
    Error: { error: true },
    Disabled: { disabled: true },
    "Read only": { signed: true, readOnly: true },
  },
  defaults: { allowTyped: true },
  place: "field",
  height: 240,
  example: (p) => {
    const [signature, setSignature] = createSignal<SignatureValue | null>(p.signed ? drawn : null);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "You confirm that you received both items." : undefined}
        error={p.error ? "Sign before you confirm the receipt." : undefined}
      >
        <SignatureInput value={signature()} onChange={setSignature} allowTyped={p.allowTyped} disabled={p.disabled} readOnly={p.readOnly} />
      </Field>
    );
  },
});
