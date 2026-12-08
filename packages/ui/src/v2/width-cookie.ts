import { writeJsonCookie } from "@k2b/stdlib/browser";
import { type ColumnWidth, draggable } from "./types";

/** One cookie per stable layout key. Pass only the decoded widths to the client, never the request's Cookie header. */
export type WidthPersistence = {
  key: string;
  widths?: readonly (number | null)[];
  /** Largest retained width in CSS px; the grip also respects the room available beside its neighbours. */
  max: number;
};

// Below the browser's 4096-byte cookie limit, including its name and attributes. A layout retains at most 64 columns.
const limit = 2048;
const nameOf = (key: string) => (/^[a-zA-Z0-9_-]{1,64}$/.test(key) ? `k2_widths_${key}` : undefined);

/** Read on the server, then pass the result unchanged as `persist.widths` on the server and in the island. */
export const readWidthCookie = (header: string | null | undefined, key: string): readonly (number | null)[] | undefined => {
  const name = nameOf(key);
  const raw =
    name &&
    header
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  if (!raw || raw.length > limit) return;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(raw));
    if (
      !Array.isArray(value) ||
      value.length > 64 ||
      !value.every((each) => each === null || (typeof each === "number" && Number.isFinite(each)))
    )
      return;
    return value;
  } catch {
    return;
  }
};

/** Defaults and fixed widths stay the component's; untrusted persisted numbers are clamped before either render. */
export const retainedWidth = (persist: WidthPersistence | undefined, index: number, width: ColumnWidth | undefined): number | undefined => {
  const value = persist?.widths?.[index];
  if (
    !persist ||
    !nameOf(persist.key) ||
    !Number.isFinite(persist.max) ||
    !draggable(width) ||
    persist.max < width.min ||
    typeof value !== "number" ||
    !Number.isFinite(value)
  )
    return;
  return Math.max(width.min, Math.min(persist.max, Math.round(value)));
};

/** The same data accompanies a server-only pane/col so attachWorkspaces writes the same cookie as an island. */
export const widthCookieAttrs = (persist: WidthPersistence | undefined, index: number) => ({
  "data-k2-width-key": persist && nameOf(persist.key) ? persist.key : undefined,
  "data-k2-width-index": persist ? index : undefined,
  "data-k2-width-max": persist?.max,
});

/** `null` forgets the width of the slot: the column stands at its own again. */
export const writeWidthCookie = (key: string, index: number, value: number | null) => {
  const name = nameOf(key);
  if (!name || index < 0 || index >= 64 || !Number.isInteger(index) || (value !== null && !Number.isFinite(value))) return;
  const widths = [...(readWidthCookie(document.cookie, key) ?? [])];
  while (widths.length <= index) widths.push(null);
  widths[index] = value === null ? null : Math.round(value);
  if (encodeURIComponent(JSON.stringify(widths)).length <= limit) writeJsonCookie(name, widths);
};
