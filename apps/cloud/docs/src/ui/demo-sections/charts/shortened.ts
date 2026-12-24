export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** A description with long lists of data cut to their first entries, as a page prints it. */
export const shortened = (value: Json): Json =>
  Array.isArray(value)
    ? value.length > 4
      ? [...value.slice(0, 3).map(shortened), `… ${value.length - 3} more`]
      : value.map(shortened)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shortened(entry)]))
      : value;
