import type { CapabilityInvocationResult, DashboardWidgetSize } from "@k2b/cloud/contracts";
import { dates } from "@k2b/stdlib";
import { notebookCapabilityMessages } from "./capability-messages";
import type { RecentNote } from "./service/notes";

/** Notes the answer lists: two fit the medium tile, five the large one and every other caller. */
export const RECENT_NOTES_LIMIT: Readonly<Record<DashboardWidgetSize, number>> = { small: 2, medium: 2, large: 5 };

export const recentNoteHref = (note: RecentNote): string => `/app/notebooks/${note.notebookShortId}/notes/${note.shortId}`;

type View = NonNullable<Extract<CapabilityInvocationResult<unknown>, { ok: true }>["data"]["view"]>;

/** A block names its sign as a Tabler class; a notebook stores the bare name (`ti-notebook`) or none. */
const sign = (icon: string | null): string => (icon && /^ti-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(icon) ? `ti ${icon}` : "ti ti-file-text");

/** A person's last changed notes as rows: the notebook's sign, the note, its notebook and how long ago it changed. */
export const recentNotesView = (notes: readonly RecentNote[], options: { locale: string; timeZone: string }): View => {
  const { t } = notebookCapabilityMessages.resolve([options.locale]);
  return {
    version: 1,
    blocks: [
      {
        kind: "List",
        items: notes.map((note) => ({
          id: note.shortId,
          title: (note.title || t.recentUntitled).slice(0, 200),
          notebook: note.notebookName.slice(0, 200),
          changed: dates.formatDateRelative(new Date(note.updatedAt), options),
          sign: sign(note.notebookIcon),
          href: recentNoteHref(note),
        })),
        row: { id: ["id"], title: ["title"], subtitle: ["notebook"], meta: ["changed"], icon: ["sign"], href: ["href"] },
        empty: t.recentEmpty,
      },
    ],
  };
};
