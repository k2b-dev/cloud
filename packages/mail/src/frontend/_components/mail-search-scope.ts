import { SEARCH_SCOPE_FILTERS, type SearchScopeFilter } from "@k2b/cloud/browser/search";

/**
 * The mailboxes the search offers as chips beside the open one: the sidebar's visible mailboxes in its order, and the
 * open mailbox always among them, also when it is hidden or further down than the chips reach.
 */
export const mailSearchFilters = (
  visible: readonly { id: string; name: string }[],
  open: { mailboxId: string; mailboxName: string },
): SearchScopeFilter[] => {
  const chip = (id: string, name: string): SearchScopeFilter => ({ ref: { type: "mail.mailbox", id }, label: name });
  const others = visible.filter((mailbox) => mailbox.id !== open.mailboxId);
  const index = visible.findIndex((mailbox) => mailbox.id === open.mailboxId);
  const before = index >= 0 && index < SEARCH_SCOPE_FILTERS ? index : 0;
  return [
    ...others.slice(0, before).map((mailbox) => chip(mailbox.id, mailbox.name)),
    chip(open.mailboxId, open.mailboxName),
    ...others.slice(before, SEARCH_SCOPE_FILTERS - 1).map((mailbox) => chip(mailbox.id, mailbox.name)),
  ];
};
