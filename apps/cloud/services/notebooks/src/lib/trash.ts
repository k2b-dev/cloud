/** How long a deleted note stays in the trash of its notebook. */
export const TRASH_DAYS = 30;

/** One deletion in the trash: the note a person deleted, with the notes below it that went with it. */
export type TrashEntry = {
  id: string;
  title: string;
  icon: string | null;
  /** Notes below it that were deleted with it. */
  subnotes: number;
  deletedAt: string;
  /** Null when the person or agent is not known any more. */
  deletedBy: string | null;
  /** From then on the note is deleted for good. */
  expiresAt: string;
};

/** What the sidebar counts and the trash page lists. */
export type TrashPage = { items: TrashEntry[]; total: number; notes: number };

/** A note in the trash as it can still be read. */
export type TrashedNote = {
  id: string;
  title: string;
  contentMd: string;
  /** The deletion it belongs to: itself, or the note above it that was deleted. */
  entry: TrashEntry;
  /** The notes directly below it, also in the trash. */
  children: Array<{ id: string; title: string }>;
};

/** What a restore did. */
export type RestoredNote = {
  id: string;
  title: string;
  /** Restored notes, the note itself included. */
  notes: number;
  /** The note above it is gone or in the trash, so it stands on the top level now. */
  movedToTop: boolean;
};

/** Stable API error code: the note went to the trash with the note above it and comes back with it. */
export const NOTE_TRASHED_WITH_PARENT = "NOTE_TRASHED_WITH_PARENT";
