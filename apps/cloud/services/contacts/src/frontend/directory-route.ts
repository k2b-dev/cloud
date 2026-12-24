import type { DirectoryOptions } from "../directory";
import { parseContactCreateSeed } from "../integration";
import { contactsResultHref } from "./_components/contacts-search";
import { parseContactsQueryOptions } from "./contacts-query";

export const root = "/app/contacts";
export function directoryContext(bookId?: string, contactId?: string) {
  return {
    scope: bookId ? { type: "contacts.book", id: bookId } : undefined,
    open: contactId ? [{ type: "contacts.contact", id: contactId }] : [],
  };
}

export function directoryRoute(href: string) {
  const url = new URL(href, "http://contacts.local");
  const q = url.searchParams;
  const book = url.pathname.slice(root.length + 1).split("/")[0] || undefined;
  const seed = parseContactCreateSeed(q);
  const contact = q.get("contact") || undefined;
  // A global hit may belong to a different book than the list underneath it.
  const selectedBook = q.get("contactBook") || book;
  const selected = contact && selectedBook ? { contactId: contact, bookId: selectedBook } : null;
  const create = seed !== null || q.has("new");
  const editor = create || !!(selected && q.has("edit"));
  const options = parseContactsQueryOptions((key) => q.get(key));
  const page = q.get("page");
  const filters: DirectoryOptions = {
    book,
    sort: options.sort,
    email: options.email,
    phone: options.phone,
    search: seed ? undefined : q.get("search")?.slice(0, 500) || undefined,
    favorites: options.favorites ? "true" : undefined,
    companies: q.get("companies") === "true" ? "true" : undefined,
    tag: q.get("tag_id") || undefined,
    page: page && /^[1-9]\d{0,8}$/.test(page) ? page : undefined,
  };
  const address = q.get("address");
  if (seed) {
    q.delete("email");
    q.delete("name");
    q.delete("createContact");
  }
  const target = q.get("target") || book;
  q.delete("target");
  q.delete("new");
  q.delete("edit");
  q.delete("address");
  const reader = url.pathname + url.search;
  return { filters, selected, editor, create, seed, reader, address, list: contactsResultHref(reader), target };
}
export function editHref(href: string, key: "target" | "edit" | "new" | "address", value = "1") {
  const url = new URL(href, "http://contacts.local");
  url.searchParams.set(key, value);
  return url.pathname + url.search;
}
