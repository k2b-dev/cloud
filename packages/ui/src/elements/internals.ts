type FieldInternals = Pick<ElementInternals, "validity" | "checkValidity" | "reportValidity" | "setValidity" | "setFormValue">;
type FormValue = Parameters<ElementInternals["setFormValue"]>[0];

const values = new WeakMap<Element, FormValue>();
let listening = false;

/** Adds the values of the fields inside a form as it collects its data. */
const addValues = ({ target, formData }: FormDataEvent): void => {
  if (!(target instanceof HTMLFormElement)) return;
  for (const field of target.querySelectorAll("*")) {
    const value = values.get(field);
    const name = field.getAttribute("name");
    if (value === undefined || value === null || field.closest("[disabled]")) continue;
    if (value instanceof FormData) for (const [key, entry] of value) formData.append(key, entry);
    else if (name) formData.append(name, value);
  }
};

/**
 * What makes a custom element a field of its form. Safari has `attachInternals` since 16.4. Before, the field adds its
 * value when the form is sent, and an input that nobody sees answers whether a required value is missing. The browser
 * itself neither holds the form back for it nor tells the field of a reset.
 */
export const fieldInternals = (field: HTMLElement): FieldInternals => {
  if (typeof field.attachInternals === "function") return field.attachInternals();
  if (!listening) document.addEventListener("formdata", addValues);
  listening = true;
  const input = document.createElement("input");
  return {
    get validity() {
      return input.validity;
    },
    checkValidity: () => input.checkValidity(),
    reportValidity: () => input.reportValidity(),
    setValidity: (flags) => {
      input.required = flags?.valueMissing ?? false;
    },
    setFormValue: (value) => {
      values.set(field, value);
    },
  };
};
