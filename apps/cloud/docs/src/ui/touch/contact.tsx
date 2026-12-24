import { isComposingKey } from "@k2b/stdlib/browser";
import { Field, Input, Notice, Section } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";

export function contactFields() {
  const fields = [
    { label: "First name", type: "text", placeholder: "Lina" },
    { label: "Last name", type: "text", placeholder: "Vogt" },
    { label: "Email address", type: "email", placeholder: "lina@example.org" },
    { label: "Phone", type: "tel", placeholder: "", optional: true },
  ] as const;
  const [errors, setErrors] = createSignal<string[]>([]);
  const inputs: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  function valid() {
    const issues = fields.map(({ label, type }, i) => {
      const el = inputs[i];
      if (type === "tel") return "";
      if (!el.value.trim()) return "Enter your " + label.toLowerCase() + ".";
      return el.validity.typeMismatch ? "Enter a valid email address, such as lina@example.org." : "";
    });
    setErrors(issues);
    const first = issues.findIndex(Boolean);
    if (first < 0) return true;
    inputs[first].focus();
    return false;
  }
  function FieldAt(props: { index: number; submit: () => void }): JSX.Element {
    const i = props.index;
    const { label, type, placeholder } = fields[i];
    return (
      <Field label={label} required={type !== "tel"} optional={type === "tel" ? "Optional" : undefined} error={errors()[i] || undefined}>
        <Input
          type={type}
          autocomplete="off"
          placeholder={placeholder}
          ref={(element) => {
            inputs[i] = element;
          }}
          onInput={() => {
            if (errors()[i]) setErrors((all) => all.map((msg, id) => (id === i ? "" : msg)));
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKey(event)) return;
            event.preventDefault();
            const next = inputs[i + 1];
            if (next) next.focus();
            else props.submit();
          }}
        />
      </Field>
    );
  }
  return {
    valid,
    Fields: (props: { submit: () => void }) => (
      <>
        <Section title="How can we reach you?">
          <Field.Row>
            <FieldAt index={0} submit={props.submit} />
            <FieldAt index={1} submit={props.submit} />
          </Field.Row>
          <FieldAt index={2} submit={props.submit} />
          <FieldAt index={3} submit={props.submit} />
        </Section>
        <Notice tone="note">Please use sample data only. This example does not send your details.</Notice>
      </>
    ),
  };
}
