import type { DateContext } from "@k2b/stdlib";
import { formatCell } from "../table/format-cell";
import type { FrontendField, InlineCreateState, UserInputEntry } from "./form-fields";
import type { PublicReceiptAnswer } from "./public-form-parts";

/** Only the submitted user-input snapshot becomes a receipt; response data and server-applied fields never do. */
export function publicFormReceipt(input: {
  entries: readonly UserInputEntry[];
  fields: readonly FrontendField[];
  data: Record<string, unknown>;
  relationLabels: Record<string, string>;
  /** What a linked record is called whose title this visitor may not see. */
  unnamedRecord: string;
  inlineCreates: InlineCreateState;
  inlineTargetFields?: Record<string, FrontendField[]>;
  dateConfig: DateContext;
}): PublicReceiptAnswer[] {
  return input.entries.flatMap((entry) => {
    const field = input.fields.find((field) => field.id === entry.fieldId && !field.deletedAt);
    const value = input.data[entry.fieldId];
    // a required box is always ticked: its sentence is no answer to read back
    if (field?.type === "boolean" && (entry.required || field.required)) return [];
    if (!field || value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return [];
    let display: string;
    if (field.type === "relation") {
      const target = input.inlineTargetFields?.[String(field.config.targetTableId)] ?? [];
      const titleField = target.find((field) => "presentable" in field && field.presentable) ?? target[0];
      display = (Array.isArray(value) ? value : [value])
        .flatMap((id) => {
          if (typeof id !== "string") return [];
          const label = input.relationLabels[id];
          if (label) return [label];
          const draft = input.inlineCreates[field.id]?.find((draft) => draft.tempId === id);
          return draft && titleField
            ? [formatCell(draft.data[titleField.id], titleField.type, titleField.config, undefined, input.dateConfig)]
            : [input.unnamedRecord];
        })
        .filter(Boolean)
        .join(", ");
    } else if ((field.type === "date" || field.type === "datetime") && typeof value === "string") {
      const withTime = field.type === "datetime" || field.config.includeTime === true;
      const instant = new Date(withTime ? value : `${value.slice(0, 10)}T00:00:00.000Z`);
      display = Number.isNaN(instant.getTime())
        ? value
        : new Intl.DateTimeFormat(input.dateConfig.locale ?? "en", {
            timeZone: withTime ? (input.dateConfig.timeZone ?? "UTC") : "UTC",
            weekday: "short",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
          }).format(instant);
    } else {
      display = formatCell(value, field.type, field.config, undefined, input.dateConfig);
    }
    return display ? [{ label: entry.label || field.name, value: display }] : [];
  });
}
