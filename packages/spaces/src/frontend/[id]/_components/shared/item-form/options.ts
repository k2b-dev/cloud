import type { SelectOption } from "@k2b/ui/v2";
import type { SpaceColumn, SpaceTag } from "@/contracts";
import { spaceMessages } from "../../../messages";
import { itemFormMessages } from "./messages";
import type { Priority } from "./types";

export const priorityOptions = (locale?: string): { id: Priority | ""; label: string; icon: string }[] => {
  const { t } = spaceMessages.resolve(locale ? [locale] : []);
  return [
    { id: "urgent", label: t.urgent, icon: "ti ti-alert-circle" },
    { id: "high", label: t.high, icon: "ti ti-arrows-up" },
    { id: "medium", label: t.medium, icon: "ti ti-arrow-up" },
    { id: "low", label: t.low, icon: "ti ti-arrow-down" },
    { id: "", label: t.none, icon: "ti ti-minus" },
  ];
};

/** The priorities as the options of a field, each with its icon; the last one is none. */
export const priorityChoices = (locale?: string): SelectOption[] =>
  priorityOptions(locale).map(({ id, label, icon }) => ({ value: id, label, icon: icon.replace("ti ti-", "") }));

const PRIORITY_COLORS: Record<Priority, string> = { low: "#3b82f6", medium: "#ca8a04", high: "#ea580c", urgent: "#dc2626" };

/** The priorities of the item form from none to the most urgent, each with its icon in its colour. */
export const formPriorities = (locale: string): SelectOption[] =>
  priorityOptions(locale)
    .map(({ id, label, icon }) => ({
      value: id,
      label: id ? label : itemFormMessages.resolve([locale]).t.noPriority,
      icon: icon.replace("ti ti-", ""),
      ...(id ? { color: PRIORITY_COLORS[id] } : {}),
    }))
    .reverse();

export const statusChoices = (columns: readonly SpaceColumn[]): SelectOption[] =>
  columns.map(({ id, name, color }) => ({ value: id, label: name, color: color ?? undefined }));

export const tagChoices = (tags: readonly SpaceTag[]): SelectOption[] =>
  tags.map(({ id, name, color }) => ({ value: id, label: name, color }));
