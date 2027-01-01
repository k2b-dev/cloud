import { decimalFormat, decimalFromScaled } from "@k2b/stdlib";
import type { Accessor } from "solid-js";
import { formatDateInput } from "../inputs/date-input";
import { isCalendarDay } from "../inputs/date-picker";
import type { TableColumn } from "./cell-actions";
import type { Column } from "./content";
import { type TableEditor, validTableNumber } from "./table-draft";

export type Field<T> = Column<T> & { id: string; editor: TableEditor<T> };
export type Cell = { rowId: string; columnId: string };
export type Editing<T> = {
  keyed: Accessor<boolean>;
  columns: Accessor<readonly TableColumn<T>[]>;
  schema: Accessor<readonly TableColumn<T>[]>;
  row: (id: string) => T | undefined;
  readOnlyReason: (row: T) => string | undefined;
  rowIds: () => string[];
  phone: () => boolean;
  element: (id: string, phone: boolean) => HTMLElement | undefined;
  reveal: (id: string, phone: boolean) => void;
};

export const hasEditor = <T>(column: TableColumn<T>): column is Field<T> => "editor" in column && !!column.editor;
export const dateText = (value: string, locale: string) => (isCalendarDay(value) ? formatDateInput(value, locale) : value);

export function described<T>(field: TableEditor<T>, row: T, locale: string, words: { empty: string; invalidStoredNumber: string }) {
  if (field.input === "number") {
    const value = field.value(row);
    if (!validTableNumber(value, field.scale, field.nullable)) return words.invalidStoredNumber;
    if (value === null) return words.empty;
    if (field.scale !== undefined) return decimalFormat(decimalFromScaled(value, field.scale), { scale: field.scale, locale });
    return value.toLocaleString(locale, { maximumSignificantDigits: 21 });
  }
  const value = field.value(row);
  if (field.input === "date") return field.clearable && !value ? words.empty : dateText(value, locale);
  if (field.input === "select") {
    const option = field.options.find((item) => (typeof item === "string" ? item : item.value) === value);
    return typeof option === "string" ? option : (option?.label ?? value);
  }
  return value;
}
