import type { IllustrationName } from "@k2b/ui";
import type { ContactPresenceFilter } from "../../service";
import type { ResultsMessages } from "./results-messages";

export type ContactsScope = "all" | "favorites" | "book" | "noBooks";

type EmptyStateInput = {
  scope: ContactsScope;
  canWrite: boolean;
  search: string;
  tagId: string | null;
  email: ContactPresenceFilter;
  phone: ContactPresenceFilter;
  favorites: boolean;
};

export function contactsEmptyState(
  input: EmptyStateInput,
  t: ResultsMessages,
): { illustration: IllustrationName; title: string; description: string; action: "createBook" | null } {
  if (input.scope === "noBooks") {
    return { title: t.emptyNoBooksTitle, illustration: "welcome", description: t.emptyNoBooksHint, action: "createBook" };
  }
  if (input.search.trim()) {
    return { title: t.noMatchingContacts, illustration: "search", description: t.noMatchingContactsHint, action: null };
  }
  if (
    input.tagId ||
    input.email !== "all" ||
    input.phone !== "all" ||
    (input.favorites && (input.scope === "book" || input.scope === "all"))
  ) {
    return { title: t.noMatchingContacts, illustration: "filter", description: t.noMatchingFiltersHint, action: null };
  }
  if (input.scope === "favorites") {
    return { title: t.emptyFavoritesTitle, illustration: "welcome", description: t.emptyFavoritesHint, action: null };
  }
  if (input.scope === "book") {
    return {
      title: t.emptyBookTitle,
      illustration: "welcome",
      description: input.canWrite ? t.emptyBookHint : t.emptyReadOnlyHint,
      action: null,
    };
  }
  return {
    title: t.emptyAllTitle,
    illustration: "welcome",
    description: input.canWrite ? t.emptyAllHint : t.emptyReadOnlyHint,
    action: null,
  };
}
