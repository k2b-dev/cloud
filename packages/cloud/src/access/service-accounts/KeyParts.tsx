import { copyToClipboard } from "@k2b/stdlib/browser";
import { Button, Facts, Field, Notice, Select } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { KEY_VALIDITIES, type KeyValidity } from "./key-time";
import type { ServiceAccountWords } from "./messages";

// The choice of how long a key works, and a new key while it is shown. Both know a key and nothing of the account's owner.

/** `keep` stands for the end that the key had before it was replaced. */
export type ValidityChoice = KeyValidity | "keep";

export function KeyValidityField(props: {
  t: ServiceAccountWords;
  value: ValidityChoice;
  onChange: (value: ValidityChoice) => void;
  /** Offers to keep this end of the old key, in the words of the person. */
  keep?: string;
  disabled?: boolean;
}) {
  const words = (): Record<KeyValidity, string> => ({
    "30": props.t.days30,
    "90": props.t.days90,
    "365": props.t.year1,
    never: props.t.forever,
  });
  return (
    <Field name="service-account-key-validity" label={props.t.validity}>
      <Select
        value={props.value}
        disabled={props.disabled}
        onChange={(value) => props.onChange(KEY_VALIDITIES.find((known) => known === value) ?? "keep")}
        options={[
          ...(props.keep ? [{ value: "keep", label: props.keep }] : []),
          ...KEY_VALIDITIES.map((value) => ({ value, label: words()[value] })),
        ]}
      />
    </Field>
  );
}

/** The key itself, for the only time. `onCopied` also hears a person who selects the key and copies it. */
export function KeyOnce(props: { t: ServiceAccountWords; token: string; hint: string; copied: boolean; onCopied: () => void }) {
  const [failed, setFailed] = createSignal(false);
  const copy = async () => {
    try {
      await copyToClipboard(props.token);
      setFailed(false);
      props.onCopied();
    } catch {
      setFailed(true);
    }
  };
  onMount(() => {
    const heard = () => {
      if (document.getSelection()?.toString().includes(props.token)) props.onCopied();
    };
    document.addEventListener("copy", heard);
    onCleanup(() => document.removeEventListener("copy", heard));
  });
  // Made once: new facts would draw the button again, and it would lose the focus with the press that copies.
  const facts = [
    {
      label: props.t.apiKey,
      value: props.token,
      mono: true,
      hint: props.hint,
      end: (
        <Button variant="primary" icon={props.copied ? "check" : "copy"} onClick={() => void copy()}>
          {props.copied ? props.t.copied : props.t.copy}
        </Button>
      ),
    },
  ];
  return (
    <>
      <Facts items={facts} />
      <Show when={failed()}>
        <Notice tone="bad">{props.t.copyFailed}</Notice>
      </Show>
    </>
  );
}
