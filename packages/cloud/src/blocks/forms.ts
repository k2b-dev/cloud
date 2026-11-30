import { compileFormPattern } from "./form-pattern";
import type { ViewForm, ViewFormField } from "./schema";

export type FormFieldError =
  | "required"
  | "type"
  | "pattern"
  | "too_short"
  | "too_long"
  | "too_small"
  | "too_large"
  | "step"
  | "option"
  | "unknown_field";
export type FormValues = Record<string, string | number | string[] | null>;
export type FormValuesCheck = { ok: true; values: FormValues } | { ok: false; errors: Record<string, FormFieldError> };

/** Shared by schema initial-value checks and submissions. The field's schema has already been checked. */
export function formFieldError(field: ViewFormField, value: unknown): FormFieldError | undefined {
  if (value === undefined || value === null) return field.required ? "required" : undefined;
  if (field.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "type";
    if (field.min !== undefined && value < field.min) return "too_small";
    if (field.max !== undefined && value > field.max) return "too_large";
    if (field.step !== undefined) {
      const steps = (value - (field.min ?? 0)) / field.step;
      if (!Number.isFinite(steps) || Math.abs(steps - Math.round(steps)) > Number.EPSILON * Math.max(1, Math.abs(steps))) return "step";
    }
    return;
  }
  if (field.kind === "choice") {
    if (field.mode === "many") {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return "type";
      if (field.required && value.length === 0) return "required";
      if (value.length > field.options.length || new Set(value).size !== value.length) return "option";
      if (value.some((item) => !field.options.some((option) => option.value === item))) return "option";
    } else {
      if (typeof value !== "string") return "type";
      if (field.required && !value.trim()) return "required";
      if (!field.options.some((option) => option.value === value)) return "option";
    }
    return;
  }
  if (typeof value !== "string") return "type";
  if (field.required && !value.trim()) return "required";
  if (value.length > (field.maxLength ?? (field.kind === "text" ? 200 : 10_000))) return "too_long";
  if (field.kind === "text") {
    if (field.minLength !== undefined && value.length < field.minLength) return "too_short";
    if (field.pattern !== undefined) {
      try {
        if (!compileFormPattern(field.pattern).test(value)) return "pattern";
      } catch {
        return "pattern";
      }
    }
  }
}

/** Check a submission against an issued, validated form. Missing optional values become null; strings stay unchanged. */
export function checkFormValues(form: ViewForm, values: unknown): FormValuesCheck {
  if (
    values === null ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    (Object.getPrototypeOf(values) !== Object.prototype && Object.getPrototypeOf(values) !== null)
  )
    return { ok: false, errors: { [form.id]: "type" } };
  const errors: Record<string, FormFieldError> = {};
  const checked: FormValues = {};
  const names = new Set(form.fields.map((field) => field.name));
  for (const key of Object.keys(values))
    if (!names.has(key)) Object.defineProperty(errors, key, { value: "unknown_field", enumerable: true });
  for (const field of form.fields) {
    const property = Object.getOwnPropertyDescriptor(values, field.name);
    const value: unknown = property?.value;
    const error = property && !Object.hasOwn(property, "value") ? "type" : formFieldError(field, value);
    if (error) errors[field.name] = error;
    else if (typeof value === "string" || typeof value === "number") checked[field.name] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) checked[field.name] = value.slice();
    else checked[field.name] = null;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values: checked };
}

/** Fixed input cannot overlap field names in a valid form. */
export function formInput(form: ViewForm, checkedValues: FormValues): Record<string, unknown> {
  return { ...form.input, ...checkedValues };
}
