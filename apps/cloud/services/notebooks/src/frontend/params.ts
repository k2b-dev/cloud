/**
 * URL builders for the Notebooks app.
 *
 * Path shape: `/app/notebooks/{notebookShortId}/notes/{noteShortId}` —
 * all user-visible IDs are 6-character readable IDs (see
 * `lib/short-id.ts`). Page handlers resolve these public IDs to internal
 * UUIDs; UUIDs are not accepted in user-visible routes.
 *
 * Mode toggles (`mode=versions`, `mode=graph`) stay as
 * query params: they're modes on the same
 * resource, not different resources, and forcing them into the path
 * would multiply the route registrations without UX gain.
 */

import type { PresentationMode } from "../lib/presentation-mode";
import { withPresentationMode } from "../lib/presentation-url";

// ============ Query Parameter Names ============

export const QueryParams = {
  MODE: "mode",
} as const;

// ============ URL Builders ============

/** Build URL for a note in edit mode. */
export const buildNoteUrl = (notebookShortId: string, noteShortId: string, mode?: PresentationMode): string => {
  const href = `/app/notebooks/${notebookShortId}/notes/${noteShortId}`;
  return mode ? withPresentationMode(href, mode) : href;
};

/** Build URL for version history. */
export const buildVersionsUrl = (notebookShortId: string, noteShortId: string, versionId?: string): string =>
  `/app/notebooks/${notebookShortId}/notes/${noteShortId}?${QueryParams.MODE}=versions${versionId ? `&version=${encodeURIComponent(versionId)}` : ""}`;

/**
 * Build URL for the link graph. `note` is the note it starts from; `from` preserves the
 * origin presentation for navigation. Book origins also open the graph in the Book shell.
 */
export const buildGraphUrl = (notebookShortId: string, noteShortId: string | null, from?: PresentationMode, back?: string): string => {
  const query = new URLSearchParams({ [QueryParams.MODE]: "graph" });
  if (noteShortId) query.set("note", noteShortId);
  if (from) query.set("from", from);
  if (back) query.set("back", back);
  return `/app/notebooks/${notebookShortId}?${query}`;
};

/** Build URL for the attachments overview (path-based, NOT a query mode). */
export const buildAttachmentsUrl = (notebookShortId: string, mode?: PresentationMode): string => {
  const href = `/app/notebooks/${notebookShortId}/attachments`;
  return mode ? withPresentationMode(href, mode) : href;
};

/** Build URL for the notebook's trash. */
export const buildTrashUrl = (notebookShortId: string, mode?: PresentationMode): string => {
  const href = `/app/notebooks/${notebookShortId}/trash`;
  return mode ? withPresentationMode(href, mode) : href;
};

/** Build URL for the notebook's notes list. */
export const buildNotesUrl = (notebookShortId: string, mode?: PresentationMode): string => {
  const href = `/app/notebooks/${notebookShortId}/notes`;
  return mode ? withPresentationMode(href, mode) : href;
};

/** Build URL for the notes with one tag: the notes list with the tag filter (it replaced the tag page). */
export const buildTagPageUrl = (notebookShortId: string, tag: string, mode?: PresentationMode): string => {
  const href = `/app/notebooks/${notebookShortId}/notes?${new URLSearchParams({ tag: tag.toLowerCase() })}`;
  return mode ? withPresentationMode(href, mode) : href;
};
