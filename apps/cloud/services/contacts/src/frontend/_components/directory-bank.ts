import { query } from "@k2b/stdlib/solid";
import { apiClient } from "@/api/client";
import type { DirectoryContact } from "../../service/directory";

// The workspace receives account endings. Resolve full values only inside an open bank section.
export function bankDetails(contact: DirectoryContact | undefined, open: () => boolean, message: () => string) {
  return query.create({
    source: () => contact?.id,
    enabled: () => !!contact?.bankEndings.length && open(),
    load: async (_, { abortSignal }) => {
      const { bookId, id: contactId, updatedAt } = contact!;
      const response = await apiClient.books[":bookId"].contacts[":contactId"].$get(
        { param: { bookId, contactId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(message());
      const full = await response.json();
      if (full.updatedAt !== updatedAt) throw new Error(message());
      return full.bankAccounts;
    },
  });
}
