import type { PropertyPerson } from "../../../../lib/note-properties";

type Found = {
  items: ({ kind: string } & { user?: { id: string; displayName: string; uid: string; avatarHash?: string | null } })[];
  pagination: { has_next: boolean };
};

/** People that one search brings at most. */
export const PEOPLE_FOUND = 20;

/**
 * Asks the directory of Cloud, which answers with the people this person can find elsewhere, and with nobody else. An
 * answer that fails throws, so that whoever asked can say so.
 */
export const findPeople = async (query: { search: string } | { user_ids: string }, signal?: AbortSignal): Promise<PropertyPerson[]> => {
  const params = new URLSearchParams({ kinds: "user", page: "1", per_page: "search" in query ? String(PEOPLE_FOUND) : "100", ...query });
  const response = await fetch(`/api/accounts/entities?${params}`, { signal });
  if (!response.ok) throw new Error(`The directory answered with ${response.status}.`);
  const { items }: Found = await response.json();
  return items.flatMap(({ user }) =>
    user ? [{ id: user.id, name: user.displayName || user.uid, account: user.uid, avatarHash: user.avatarHash ?? null }] : [],
  );
};
