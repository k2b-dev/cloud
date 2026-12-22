import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Field, Input, Pane, SignatureInput, type SignatureValue, Workspace } from "../src/v2";

const options = new URLSearchParams(location.search);
render(() => {
  const [value, setValue] = createSignal<SignatureValue | null>(null);
  const [disabled, disable] = createSignal(options.has("disabled"));
  const [count, changes] = createSignal(0);
  window.addEventListener("reset-signer", () => {
    setValue(null);
    disable(true);
  });
  return (
    <Workspace touch={!options.has("web")}>
      <Pane label="Handover">
        <Field label="Name" required>
          <Input value="Sample" />
        </Field>
        <Field label="Signature" name="signature" required error={options.get("error") ?? undefined}>
          <SignatureInput
            value={value()}
            onChange={(next) => {
              changes((n) => n + 1);
              setValue(next);
            }}
            disabled={disabled()}
            allowTyped={!options.has("draw")}
          />
        </Field>
        <output>{count()}</output>
      </Pane>
    </Workspace>
  );
}, document.getElementById("root")!);
