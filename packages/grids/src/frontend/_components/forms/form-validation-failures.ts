import type { FieldValidationContext } from "../../../field-types/types";
import { evaluateFormValidations } from "../../../form-validations";
import type { PublicRenderableForm } from "../../../service/forms";
import type { FrontendField, UserInputEntry } from "./form-fields";
import { formFieldError } from "./form-input-validation";
import type { InlineCreateState } from "./form-submit-payload";

/**
 * Every reason a form cannot be sent yet, one per field: the form's own validations, then each field's value (required,
 * range, format), and for a relation the first problem of a record created with it. The in-app form and the public
 * form check the same rules through this one function.
 */
export function formValidationFailures(input: {
  validations: PublicRenderableForm["config"]["validations"];
  entries: readonly UserInputEntry[];
  fieldsById: ReadonlyMap<string, FrontendField>;
  values: Record<string, unknown>;
  inlineCreates: InlineCreateState;
  inlineTargetFields?: Record<string, FrontendField[]>;
  context: FieldValidationContext;
}): Array<{ errorFieldId: string; message: string }> {
  const failures: Array<{ errorFieldId: string; message: string }> = evaluateFormValidations(
    input.validations,
    input.values,
    input.fieldsById,
  );
  for (const entry of input.entries) {
    const field = input.fieldsById.get(entry.fieldId);
    if (!field || field.deletedAt) continue;
    let message = formFieldError(field, entry, input.values[field.id], input.context);
    if (!message && entry.inlineCreate?.enabled) {
      const targetFields = input.inlineTargetFields?.[String(field.config.targetTableId)] ?? [];
      for (const draft of input.inlineCreates[field.id] ?? []) {
        for (const inlineEntry of entry.inlineCreate.fields ?? []) {
          const target = targetFields.find((field) => field.id === inlineEntry.fieldId);
          if (!target) continue;
          const value = draft.data[target.id] !== undefined ? draft.data[target.id] : (inlineEntry.defaultValue ?? target.defaultValue);
          const detail = formFieldError(target, inlineEntry, value, input.context);
          if (detail) {
            message = `${inlineEntry.label || target.name}: ${detail}`;
            break;
          }
        }
        if (message) break;
      }
    }
    if (message) failures.push({ errorFieldId: field.id, message });
  }
  return failures;
}
