import type { AttachmentsScreenProps } from "../../attachments/AttachmentsScreen";
import type { NotesListScreenProps } from "../../notes/NotesListScreen";
import type { NotebookContext } from "./types";

/** The two listings share the sidebar's full tag catalog. A map keeps the server's order without
 * serializing an object and its field names for every tag in the island's initial props. */
export type ListingContext = Omit<NotebookContext, "tags"> & { tagCounts: ReadonlyMap<string, number> };

export const listingContext = ({ tags, ...ctx }: NotebookContext): ListingContext => ({
  ...ctx,
  tagCounts: new Map(tags.map(({ tag, count }) => [tag, count])),
});

export const notebookContext = ({ tagCounts, ...ctx }: ListingContext): NotebookContext => ({
  ...ctx,
  tags: Array.from(tagCounts, ([tag, count]) => ({ tag, count })),
});

export type Listing = NotesListScreenProps | AttachmentsScreenProps;

/** The same page URL can supply just the pane to an already open notebook. */
export const LISTING_HEADER = "X-Notebook-Listing";
export type ListingResponse = Pick<NotebookContext, "userId" | "permission" | "dateConfig" | "presentationMode"> & {
  notebookId: string;
  listing: Listing;
  title: string;
};
