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

/** Where the page's own text starts: after the note's symbol and cover (`bookLookHtml`, service/book.ts), nested divs. */
const textStart = (html: string): number => {
  if (!html.startsWith('<div class="nb-look"')) return 0;
  let depth = 0;
  for (const tag of html.matchAll(/<(\/?)div\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return tag.index + tag[0].length;
  }
  return 0;
};

/**
 * Book's article with the quiet line under its title: after the first heading when the page starts with it. A page
 * whose first line is no title has the line above its text, below the note's symbol and cover.
 */
export const withTitleMeta = (html: string, meta: string | null): string => {
  if (!meta) return html;
  const start = textStart(html);
  const at = start + (/^\s*<h1\b[^>]*>[\s\S]*?<\/h1>/.exec(html.slice(start))?.[0].length ?? 0);
  return `${html.slice(0, at)}${meta}${html.slice(at)}`;
};
