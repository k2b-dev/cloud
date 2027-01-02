import { createSignal, type JSX, Show } from "solid-js";
import { MarkdownEditor } from "../inputs/markdown/MarkdownEditor";
import { NumberInput } from "../inputs/NumberInput";
import { Combobox } from "../v2/combobox";
import { Field, Select } from "../v2/controls";
import { DateInput, DateTimeInput } from "../v2/date-controls";
import { FileDrop } from "../v2/file-drop";
import { elementHost, emit, german, locale } from "./host";
import { fieldInternals } from "./internals";

type Value = string | string[] | File[];
const stringOf = (value: Value) => (typeof value === "string" ? value : "");
const strings = (value: Value) => (typeof value === "string" ? [value] : value.filter((v): v is string => typeof v === "string"));
export const fieldNames = [
  "k2-select",
  "k2-date-input",
  "k2-date-time-input",
  "k2-combobox",
  "k2-markdown-editor",
  "k2-money",
  "k2-file-drop",
] as const;

/** Form-associated custom elements own serialization. Nested UI controls never get a duplicate name. */
export function fieldElement() {
  return class extends elementHost() {
    static formAssociated = true;
    internals = fieldInternals(this);
    current?: Value;
    defaultValue: Value = "";
    update?: (value: Value) => void;
    disabledByForm = false;
    get value(): Value {
      return this.current ?? this.getAttribute("value") ?? "";
    }
    set value(value: Value) {
      this.commit(value, false);
    }
    get files() {
      return Array.isArray(this.value) ? this.value.filter((v): v is File => v instanceof File) : [];
    }
    get name() {
      return this.getAttribute("name") ?? "";
    }
    set name(name: string) {
      this.setAttribute("name", name);
    }
    get disabled() {
      return this.hasAttribute("disabled");
    }
    set disabled(value: boolean) {
      this.toggleAttribute("disabled", value);
    }
    get required() {
      return this.hasAttribute("required");
    }
    set required(value: boolean) {
      this.toggleAttribute("required", value);
    }
    get validity() {
      return this.internals.validity;
    }
    checkValidity() {
      return this.internals.checkValidity();
    }
    reportValidity() {
      return this.internals.reportValidity();
    }
    override focus(options?: FocusOptions) {
      this.querySelector<HTMLElement>("input:not([type=hidden]),textarea,button")?.focus(options);
    }
    override connectedCallback() {
      if (Object.hasOwn(this, "value")) {
        const value = this.value;
        Reflect.deleteProperty(this, "value");
        this.current = value;
      }
      super.connectedCallback();
    }
    override attributeChangedCallback(name?: string) {
      if (name === "value" || name === "multiple") this.current = undefined;
      super.attributeChangedCallback();
    }
    formDisabledCallback(disabled: boolean) {
      this.disabledByForm = disabled;
      this.schedule();
    }
    formResetCallback() {
      this.commit(this.defaultValue, false);
      this.schedule();
    }
    override unmount() {
      this.update = undefined;
      super.unmount();
    }
    commit(value: Value, notify = true) {
      this.current = value;
      this.update?.(value);
      if (Array.isArray(value)) {
        const entries = new FormData();
        if (this.name) for (const item of value) entries.append(this.name, item);
        this.internals.setFormValue(entries);
      } else this.internals.setFormValue(value);
      const missing = this.required && !value.length;
      this.internals.setValidity(
        missing ? { valueMissing: true } : {},
        missing ? (german(this) ? "Bitte ausfüllen." : "Please fill out this field.") : "",
      );
      if (notify) {
        emit(this, "input", value);
        emit(this, "change", value);
      }
    }
    override view() {
      const options = this.items
        .filter((node): node is HTMLOptionElement => node instanceof HTMLOptionElement)
        .map((o) => ({ value: o.value, label: o.label, disabled: o.disabled, selected: o.defaultSelected }));
      const multiple = this.hasAttribute("multiple");
      const initial = this.getAttribute("value");
      const defaults = options.filter((o) => o.selected && !o.disabled).map((o) => o.value);
      this.defaultValue =
        this.localName === "k2-file-drop"
          ? []
          : multiple
            ? initial === null
              ? defaults
              : [initial]
            : (initial ?? (this.localName === "k2-markdown-editor" ? this.text : (defaults[0] ?? "")));
      const start = this.current ?? this.defaultValue;
      const [value, setValue] = createSignal<Value>(start);
      this.update = setValue;
      this.commit(start, false);
      const text = () => stringOf(value());
      const change = (v: Value) => this.commit(v);
      const disabled = this.disabledByForm || this.disabled;
      const label = this.label || this.name;
      const placeholder = this.getAttribute("placeholder") ?? undefined;
      const timeZone = this.getAttribute("time-zone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const [rejected, reject] = createSignal("");
      const control = (): JSX.Element => {
        switch (this.localName) {
          case "k2-select":
            return multiple ? (
              <Select
                multiple
                label={label}
                options={options}
                disabled={disabled}
                placeholder={placeholder}
                value={strings(value())}
                onChange={change}
              />
            ) : (
              <Select label={label} options={options} disabled={disabled} placeholder={placeholder} value={text()} onChange={change} />
            );
          case "k2-date-input":
            return <DateInput label={label} value={text()} placeholder={placeholder} timeZone={timeZone} onInput={change} />;
          case "k2-date-time-input":
            return <DateTimeInput label={label} value={text()} timeZone={timeZone} onInput={change} />;
          case "k2-combobox":
            return (
              <Combobox
                label={label}
                value={text()}
                placeholder={placeholder}
                disabled={disabled}
                onChange={change}
                minChars={0}
                load={async (q, { limit }) => ({
                  items: options
                    .filter((o) => !o.disabled && o.label.toLocaleLowerCase(locale(this)).includes(q.toLocaleLowerCase(locale(this))))
                    .slice(0, limit),
                })}
              />
            );
          case "k2-file-drop":
            return (
              <>
                <FileDrop
                  accept={this.getAttribute("accept") ?? undefined}
                  single={this.hasAttribute("single")}
                  disabled={disabled}
                  maxSize={Number(this.getAttribute("max-size")) || undefined}
                  hint={this.getAttribute("hint") ?? undefined}
                  onFiles={(files) => {
                    reject("");
                    change(files);
                  }}
                  onReject={(files) => {
                    reject(files.map((f) => f.name).join(", "));
                    emit(this, "reject", files);
                  }}
                />
                <output>{value().length ? this.files.map((file) => file.name).join(", ") : ""}</output>
                <Show when={rejected()}>
                  <span role="alert">
                    {german(this) ? "Abgelehnt" : "Rejected"} · {rejected()}
                  </span>
                </Show>
              </>
            );
          case "k2-markdown-editor":
            return (
              <div class="k2b-ui">
                <MarkdownEditor
                  label={label}
                  placeholder={placeholder}
                  value={text()}
                  disabled={disabled}
                  onValueChange={change}
                  lines={7}
                  showStats
                />
              </div>
            );
          case "k2-money": {
            const currency = this.getAttribute("currency") ?? "EUR";
            const format = new Intl.NumberFormat(locale(this), { style: "currency", currency });
            const places = format.resolvedOptions().maximumFractionDigits ?? 2;
            return (
              <div class="k2b-ui">
                <NumberInput
                  label={label}
                  value={text() ? Number(text()) : null}
                  disabled={disabled}
                  decimalPlaces={places}
                  step={10 ** -places}
                  suffix={format.formatToParts(0).find((p) => p.type === "currency")?.value}
                  showSteppers={false}
                  onValueChange={(n) => change(n === null ? "" : n.toFixed(places))}
                />
              </div>
            );
          }
        }
      };
      return (
        <fieldset class="k2-element-field" disabled={disabled} inert={disabled}>
          {this.localName === "k2-markdown-editor" || this.localName === "k2-money" ? control() : <Field label={label}>{control()}</Field>}
        </fieldset>
      );
    }
  };
}
