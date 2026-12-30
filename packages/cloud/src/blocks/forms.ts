import type { JSX } from "solid-js";
import type { ViewFormReply } from "../contracts/view-forms";
import { formMoment, isFormDay } from "./form-dates";
import { compileFormPattern, FORM_PATTERN_LIMITS } from "./form-pattern";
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

/** One submission of a form and what became of it. */
export type ViewFormSubmission = {
  values: FormValues;
  /** The person approved the Action with it. */
  approved: boolean;
  settled: Promise<ViewFormReply>;
  /** Cloud's answer; absent while the submission runs. */
  reply?: ViewFormReply;
};

/**
 * What a person entered and has not sent. `typed` holds the texts of a date field that are no value yet, such as a day
 * without its time, or that the value replaces, a time the clocks skip, by the field's name.
 */
export type ViewFormDraft = { values?: FormValues; typed?: Record<string, readonly string[]> };

/**
 * Where a view's form is answered. The place sends the values (and, after a review, its confirmation) and acts on a
 * `done` itself: the chat adds a new card, a widget or a search preview replaces its view. Without a host a form only
 * shows its fields.
 */
export type ViewFormHost = {
  submit: (values: FormValues, confirmation?: string) => Promise<ViewFormReply>;
  /** `open` by default; `answered` and `superseded` are read-only. */
  state?: "open" | "answered" | "superseded";
  /** A search preview may be unmounted and revisited within the same dialog. */
  draft?: ViewFormDraft;
  /**
   * The form's latest submission, kept by a place that takes the form off the page and shows it again, such as a search
   * preview: the form comes back to its running request, its open review or its outcome.
   */
  progress?: { sent?: ViewFormSubmission };
  /**
   * True while the form has focus, unsent changes, a running request, an open review or an unclear outcome: the place
   * keeps its view.
   */
  onEditing?: (editing: boolean) => void;
  /**
   * Loads Cloud's approval card for a `review` answer (`loadFormApproval`). The place passes it, because the card
   * itself draws blocks: the renderer never imports it.
   */
  approval?: () => Promise<ViewFormApproval | undefined>;
  /** Asks for a new form after this one expired or its outcome is unclear; without it the page reloads. */
  reload?: () => void;
};

/** Cloud's approval of the Action a form sends, in place of the form's foot. */
export type ViewFormApprovalProps = {
  review: Extract<ViewFormReply, { status: "review" }>;
  locale: string;
  timeZone: string;
  phase: "open" | "running" | "done";
  onConfirm: () => void;
  onDecline: () => void;
};
export type ViewFormApproval = (props: ViewFormApprovalProps) => JSX.Element;
/** Reserved whole-payload error key; valid field names cannot contain `$`. */
export const FORM_ERROR_KEY = "$form";
const emptyValue = (value: unknown) => value == null || (typeof value === "string" && !value.trim());

/** Shortest JS decimal strings, including exponents, scaled exactly before subtraction or remainder. */
function onStep(value: number, base: number, step: number): boolean {
  const parts = [value, base, step].map((number) => {
    const [coefficient = "0", exponent = "0"] = String(number).split("e");
    return { digits: BigInt(coefficient.replace(".", "")), scale: (coefficient.split(".")[1]?.length ?? 0) - Number(exponent) };
  });
  const scale = Math.max(...parts.map((part) => part.scale));
  const integers = parts.map((part) => part.digits * 10n ** BigInt(scale - part.scale));
  return (integers[0]! - integers[1]!) % integers[2]! === 0n;
}

/** Semantic work runs once in validateBlocks, after shape parsing and before any initial value is matched. */
export function checkFormFields(form: ViewForm): void {
  let states = 0;
  for (const field of form.fields) {
    if (field.kind !== "text" || field.pattern === undefined) continue;
    try {
      states += compileFormPattern(field.pattern).stateCount;
    } catch (cause) {
      throw new Error(`blocks_form_pattern: ${cause instanceof Error ? cause.message : "Invalid pattern"}`, { cause });
    }
    if (states > FORM_PATTERN_LIMITS.viewStates) throw new Error("blocks_limit");
  }
  for (const field of form.fields) {
    if (field.value === undefined) continue;
    const error = formFieldError(field, field.value);
    if (error) throw new Error("blocks_form_value", { cause: { field: field.name, error } });
  }
}

/** Shared by initial-value checks and submissions. The field's shape has already been checked. */
export function formFieldError(field: ViewFormField, value: unknown): FormFieldError | undefined {
  if (emptyValue(value)) return field.required ? "required" : undefined;
  if (field.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "type";
    if (field.min !== undefined && value < field.min) return "too_small";
    if (field.max !== undefined && value > field.max) return "too_large";
    if (field.step !== undefined && !onStep(value, field.min ?? 0, field.step)) return "step";
    return;
  }
  if (field.kind === "date" || field.kind === "datetime") {
    // Both forms are of one length each, so their texts are in the order of time.
    const read = field.kind === "date" ? (text: string) => (isFormDay(text) ? text : undefined) : formMoment;
    const at = typeof value === "string" ? read(value) : undefined;
    if (at === undefined) return "type";
    const [min, max] = [field.min, field.max].map((limit) => (limit === undefined ? undefined : read(limit)));
    if (min !== undefined && at < min) return "too_small";
    if (max !== undefined && at > max) return "too_large";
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
      if (!field.options.some((option) => option.value === value)) return "option";
    }
    return;
  }
  if (typeof value !== "string") return "type";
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

/**
 * Check an issued, validated form. Empty optional values become null, a moment takes its one form; other strings stay
 * unchanged. Lengths use UTF-16 code units.
 */
export function checkFormValues(form: ViewForm, values: unknown): FormValuesCheck {
  if (
    values === null ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    (Object.getPrototypeOf(values) !== Object.prototype && Object.getPrototypeOf(values) !== null)
  )
    return { ok: false, errors: { [FORM_ERROR_KEY]: "type" } };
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
    else if (emptyValue(value)) checked[field.name] = null;
    else if (field.kind === "datetime" && typeof value === "string") checked[field.name] = formMoment(value) ?? null;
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
