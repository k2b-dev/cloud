import { type AccessSubject, hasPermission, type PermissionContext, type PermissionLevel, type RequestActor } from "@k2b/cloud/server";
import { type Contact, type ContactBook, contactsService } from "../service";
import { resolveBookPublicIds } from "../service/public-resources";

export { parseContactsQueryOptions } from "./contacts-query";

export const CONTACTS_PER_PAGE = 100;

export const parseContactsPage = (value: string | undefined): number => {
  const parsed = Number(value ?? "1");
  if (!Number.isInteger(parsed) || parsed < 1) return 1;
  return parsed;
};

export const loadFavoriteKeysForContacts = (accessSubject: AccessSubject, contacts: Contact[]): Promise<string[]> =>
  contactsService.favorite.listKeysForContacts({ accessSubject, contacts });

export const loadContactBookPermissions = (config: { books: (ContactBook & { permission: PermissionLevel; member: boolean })[] }) => {
  const entries = config.books.map((book) => ({ book, permission: book.permission }));
  return {
    entries,
    memberBookIds: config.books.filter((book) => book.member).map((book) => book.id),
    adminBookIds: entries.filter((entry) => entry.permission === "admin").map((entry) => entry.book.id),
    writableBooks: entries
      .filter((entry) => hasPermission(entry.permission, "write"))
      .map((entry) => ({ id: entry.book.id, name: entry.book.name })),
  };
};

export const permissionForBook = (entries: Array<{ book: ContactBook; permission: PermissionLevel }>, bookId: string): PermissionLevel =>
  entries.find((entry) => entry.book.id === bookId)?.permission ?? "read";

export const resolveSelectedContact = async (config: {
  contacts: Contact[];
  contactId: string | null;
  resource: { bookId: string; permissions: PermissionContext } | null;
  actor: RequestActor;
  accessSubject: AccessSubject;
}): Promise<Contact | null> => {
  if (!config.contactId || !config.resource) return null;
  const internalBookId = config.resource.bookId;
  const [internalContactId] = (await resolveBookPublicIds("contacts", internalBookId, [config.contactId])) ?? [];
  if (!internalContactId) return null;

  const selectedFromPage = config.contacts.find((contact) => contact.id === internalContactId && contact.bookId === internalBookId) ?? null;
  if (selectedFromPage) return selectedFromPage;

  const result = await contactsService.contact.get({
    bookId: internalBookId,
    id: internalContactId,
    actor: config.actor,
    accessSubject: config.accessSubject,
    permissions: config.resource.permissions,
  });
  return result.ok ? result.data : null;
};
