import { highlight } from "@k2b/stdlib";
import { personColor } from "@k2b/ui";
import type { NotebookActivityActor } from "../../../lib/activity-actions";
import { dayAndTime } from "../../lib/short-when";
import { notebookWorkspaceMessages } from "../messages";

/** A first line that is a level-one heading is the note's title: the editor, its preview and Book read it the same way. */
export const TITLE_LINE = /^#[ \t]/;

/** Who changed the note last and when, as far as it is known. */
export type LastChange = { by: NotebookActivityActor | null; at: string | null };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("");

/**
 * The quiet line under a note's title (cloud-dev/notebooks-lesen v3, C, F3): the face and name of who changed it last
 * and when, "Lena Hartwig · zuletzt 20. Nov., 12:00". One string for the server's preview, the editor's line and Book,
 * so the three draw the same thing in the reader's time zone; `now` only decides whether the year is told. Without a
 * time there is no line.
 */
export const titleMetaHtml = (
  change: LastChange | null | undefined,
  options: { now: string; timeZone: string; locale: string },
): string | null => {
  if (!change?.at) return null;
  const t = notebookWorkspaceMessages.resolve([options.locale]).t;
  const when = dayAndTime(change.at, { base: options.now, timeZone: options.timeZone, locale: options.locale });
  const by = change.by;
  const name = by && by.kind !== "system" ? by.displayName : null;
  const text = name ? t.titleMeta({ name, when }) : t.titleMetaAt({ when });
  const face = !name
    ? ""
    : by?.kind === "user" && by.id && by.avatarHash
      ? `<img class="nb-title-face" alt="" aria-hidden="true" src="/api/accounts/users/${encodeURIComponent(by.id)}/avatar?rev=${encodeURIComponent(by.avatarHash)}">`
      : `<span class="nb-title-face" aria-hidden="true" style="background:${personColor(name)}">${highlight.escape(initials(name))}</span>`;
  return `<div class="nb-title-meta" data-nb-title-meta="">${face}<span>${highlight.escape(text)}</span></div>`;
};

/**
 * Book's article with the quiet line under its title: after the first heading when the page starts with it (the
 * note's symbol and cover may stand before it). A page whose first line is no heading has no title line to follow.
 */
export const withTitleMeta = (html: string, meta: string | null): string => {
  if (!meta) return html;
  const start = html.indexOf("<h1");
  if (start < 0) return html;
  const before = html.slice(0, start);
  if (before.trim() && (!before.startsWith('<div class="nb-look"') || /<(p|h[2-6]|ul|ol|table|pre|blockquote|hr)\b/.test(before)))
    return html;
  const end = html.indexOf("</h1>", start);
  if (end < 0) return html;
  return `${html.slice(0, end + 5)}${meta}${html.slice(end + 5)}`;
};
