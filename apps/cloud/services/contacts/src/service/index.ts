import type { AccessEntry } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  authorizedId,
  hasPermission,
  type PermissionContext,
  type PermissionLevel,
  paginate,
  paginateItems,
  type RequestActor,
  type RequestCaller,
} from "@k2b/cloud/server";
import { err, fail, ok, type PageParams, type Paginated, type Result } from "@k2b/stdlib";
import { bookMembership, type ContactPermissions, contactBook } from "../permissions";
import {
  administrationAuthority,
  capByCredential,
  credentialPermission,
  isContactsAdministrator,
  mayReadBooks,
  personIdOf,
} from "./access";
import * as addressLocation from "./address-location";
import { authorizedDomain } from "./authorized-domain";
import * as books from "./books";
import * as contactLookup from "./contact-lookup";
import * as contacts from "./contacts";
import { counts, navigation, page } from "./directory";
import * as favorites from "./favorites";
import * as imports from "./imports";
import { contactsLive } from "./live";
import * as notes from "./notes";
import { readPhoto } from "./photos";
import { resolveBookPublicIds } from "./public-resources";
import { isUuid } from "./shared";
import * as tags from "./tags";
import type {
  ContactBook,
  ContactBookAdminListItem,
  CreateBookInput,
  CreateContactInput,
  UpdateBookInput,
  UpdateContactInput,
} from "./types";

export type BookCaller = { actor: RequestActor; accessSubject: AccessSubject };

type BookAccess = BookCaller & { permissions: PermissionContext };
type BookManager = BookCaller & { permissions: ContactPermissions };
/** Who asks in the administration of Contacts, and through which sign-in. */
type Administrator = BookCaller & { caller: RequestCaller };
/** Somebody who writes or changes a note: the person behind it, and the account that acts. */
type NoteWriter = BookAccess & { caller: RequestCaller };

const readableIds = async (caller: BookCaller): Promise<Result<string[]>> => {
  const allowed = mayReadBooks(caller.actor);
  if (!allowed.ok) return allowed;
  return ok((await books.list({ subject: caller.accessSubject })).map((book) => book.id));
};

/** Domain writes publish their live update in their own transaction; this only skips the dispatcher's next poll. */
const wake = async <T>(operation: Promise<T>): Promise<T> => {
  const result = await operation;
  contactsLive.wake();
  return result;
};

/**
 * Main Contacts app service facade.
 *
 * The service is stateless and grouped by domain (`book`, `contact`).
 */
export const contactsService = {
  directory: { counts, navigation, page },
  lookup: {
    resolveContactsByEmail: async (config: BookCaller & { input: Parameters<typeof contactLookup.resolveContactsByEmail>[0]["input"] }) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      return contactLookup.resolveContactsByEmail({ input: config.input, subject: config.accessSubject });
    },
  },
  favorite: {
    list: async (caller: BookCaller) => {
      const userId = personIdOf(caller.accessSubject);
      if (!userId) return fail(err.forbidden("This endpoint requires a user-backed actor"));
      const ids = await readableIds(caller);
      if (!ids.ok) return ids;
      const readable = new Set(ids.data);
      return ok((await favorites.list(userId)).filter((favorite) => readable.has(favorite.bookId)));
    },
    listKeysForContacts: (config: {
      accessSubject: AccessSubject;
      contacts: Parameters<typeof favorites.listKeysForContacts>[0]["contacts"];
    }): Promise<string[]> => {
      const userId = personIdOf(config.accessSubject);
      return userId ? favorites.listKeysForContacts({ userId, contacts: config.contacts }) : Promise.resolve([]);
    },
    has: async (config: BookAccess & { bookId: string; contactId: string }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const userId = personIdOf(config.accessSubject);
      if (!userId) return fail(err.forbidden("This endpoint requires a user-backed actor"));
      return ok(await authorizedDomain.favoritesHas(access.data, { ...config, userId }));
    },
    set: async (config: BookAccess & { bookId: string; contactId: string; favorite: boolean }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const userId = personIdOf(config.accessSubject);
      if (!userId) return fail(err.forbidden("This endpoint requires a user-backed actor"));
      if (config.favorite && !(await authorizedDomain.contactsGet(access.data, { id: config.contactId })))
        return fail(err.notFound("Contact"));
      await authorizedDomain.favoritesSet(access.data, { ...config, userId });
      return ok(undefined);
    },
  },
  book: {
    readableIds,
    list: async (
      config: BookCaller & {
        pagination?: PageParams;
        filter?: { query?: string };
      },
    ) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      const allBooks = await books.list({ subject: config.accessSubject });
      const query = config.filter?.query?.trim().toLowerCase();
      const filtered =
        query && query.length > 0
          ? allBooks.filter((book) => {
              const name = book.name.toLowerCase();
              const description = (book.description ?? "").toLowerCase();
              return name.includes(query) || description.includes(query);
            })
          : allBooks;
      return ok(
        paginateItems(
          filtered.map((book) => ({ ...book, permission: capByCredential(config.actor, book.permission) })),
          config.pagination,
        ),
      );
    },
    listPage: async (config: BookCaller & Omit<Parameters<typeof books.listPage>[0], "subject">) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      const ceiling = credentialPermission(config.actor);
      const minimumPermission = config.filter?.minimumPermission;
      if (minimumPermission && !hasPermission(ceiling, minimumPermission)) {
        return fail(err.forbidden(`The Contacts credential does not grant ${minimumPermission} access`));
      }
      const page = await books.listPage({ ...config, subject: config.accessSubject });
      return ok({ ...page, items: page.items.map((book) => ({ ...book, permission: capByCredential(config.actor, book.permission) })) });
    },
    findReadableByName: async (config: BookCaller & { name: string; limit: number }) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      return ok(await books.findReadableByName({ ...config, subject: config.accessSubject }));
    },
    get: async (config: BookAccess & { id: string }) => {
      const permission = await config.permissions.require(contactBook, config.id, "read", err.forbidden("Access denied"));
      if (!permission.ok) return permission;
      const book = await authorizedDomain.booksGet(permission.data, {});
      return book
        ? ok({ book, permission: await config.permissions.level(contactBook, authorizedId(permission.data, contactBook, "read")) })
        : fail(err.notFound("Book"));
    },
    settingsContext: async (config: BookAccess & { id: string }) => {
      const access = await config.permissions.require(contactBook, config.id, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const [accessEntries, bookTags] = await Promise.all([
        authorizedDomain.booksAccessList(access.data, {
          permission: await config.permissions.level(contactBook, authorizedId(access.data, contactBook, "admin")),
          withoutOwnAccounts: true,
        }),
        authorizedDomain.tagsList(access.data, {}),
      ]);
      const book = await authorizedDomain.booksGet(access.data, {});
      if (!book) return fail(err.notFound("Book"));
      return ok({ book, accessEntries: accessEntries.items, tags: bookTags });
    },
    create: (config: { data: CreateBookInput; creatorId: string }) => wake(books.create(config)),
    update: async (config: BookAccess & { id: string; data: UpdateBookInput }) => {
      const access = await config.permissions.require(contactBook, config.id, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.booksUpdate(access.data, config));
    },
    remove: async (config: BookManager & { id: string }) => {
      const access = await config.permissions.require(contactBook, config.id, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.booksRemove(access.data, { canManage: config.permissions.canManageBook }));
    },
    admin: {
      get: async (config: { id: string; caller: RequestCaller }): Promise<Result<ContactBook>> => {
        if (!isContactsAdministrator(config.caller)) return fail(err.forbidden("Access denied"));
        const book = await books.get({ id: config.id });
        return book ? ok(book) : fail(err.notFound("Book"));
      },
      list: async (config: {
        caller: RequestCaller;
        pagination?: PageParams;
        filter?: { query?: string };
      }): Promise<Result<Paginated<ContactBookAdminListItem>>> => {
        if (!isContactsAdministrator(config.caller)) return fail(err.forbidden("Access denied"));
        const { page, perPage, offset } = paginate(config.pagination);
        const result = await books.listAdmin({
          search: config.filter?.query,
          pagination: { limit: perPage, offset },
        });
        return ok({
          items: result.items,
          page,
          perPage,
          total: result.total,
          hasNext: page * perPage < result.total,
        });
      },
      summary: async (config: { caller: RequestCaller; filter?: { query?: string } }) => {
        if (!isContactsAdministrator(config.caller)) return fail(err.forbidden("Access denied"));
        return ok(await books.adminSummary({ search: config.filter?.query }));
      },
      access: {
        list: async (config: Parameters<typeof books.access.list>[0] & Administrator & { permissions: PermissionContext }) => {
          if (!isContactsAdministrator(config.caller)) return fail(err.forbidden("Access denied"));
          const permission = await config.permissions.level(contactBook, config.bookId);
          return ok(await books.access.list({ ...config, permission }));
        },
        grant: async (
          config: Omit<Parameters<typeof books.access.grant>[0], "caller"> & Administrator & { permissions: PermissionContext },
        ) => {
          if (!isContactsAdministrator(config.caller)) return fail(err.forbidden("Access denied"));
          const permissionLevel = await config.permissions.level(contactBook, config.bookId);
          const caller = { accessSubject: config.accessSubject, authority: administrationAuthority(config.caller, config.actor) };
          return wake(books.access.grant({ ...config, permissionLevel, caller }));
        },
        update: (config: Omit<Parameters<typeof books.access.update>[0], "authority"> & Administrator) =>
          wake(books.access.update({ ...config, authority: administrationAuthority(config.caller, config.actor) })),
        remove: (config: Omit<Parameters<typeof books.access.remove>[0], "authority"> & Administrator) =>
          wake(books.access.remove({ ...config, authority: administrationAuthority(config.caller, config.actor) })),
      },
    },
    access: {
      list: async (
        config: BookAccess & {
          bookId: string;
          pagination?: PageParams;
          filter?: {
            query?: string;
            principalType?: AccessEntry["principal"]["type"];
          };
        },
      ) => {
        const access = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return ok(
          await authorizedDomain.booksAccessList(access.data, {
            ...config,
            permission: await config.permissions.level(contactBook, authorizedId(access.data, contactBook, "admin")),
          }),
        );
      },
      /** Who has access, read-only, for everyone with access of their own; public access alone is refused. */
      members: async (config: BookCaller & { permissions: PermissionContext } & { bookId: string }) => {
        const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
        if (!access.ok) return access;
        const member = await config.permissions.require(bookMembership, config.bookId, "read", err.forbidden("Access denied"));
        if (!member.ok) return member;
        return ok(await authorizedDomain.members(member.data));
      },
      grant: async (config: BookManager & { bookId: string; principal: AccessEntry["principal"]; permission: PermissionLevel }) => {
        const access = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return wake(
          authorizedDomain.booksAccessGrant(access.data, {
            ...config,
            permissionLevel: await config.permissions.level(contactBook, authorizedId(access.data, contactBook, "admin")),
            caller: { accessSubject: config.accessSubject, authority: config.permissions.canManageBook },
          }),
        );
      },
      update: async (config: BookManager & { bookId: string; accessId: string; permission: PermissionLevel; locale?: string }) => {
        const allowed = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
        return allowed.ok
          ? wake(authorizedDomain.booksAccessUpdate(allowed.data, { ...config, authority: config.permissions.canManageBook }))
          : Promise.resolve(allowed);
      },
      remove: async (config: BookManager & { bookId: string; accessId: string; locale?: string }) => {
        const allowed = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
        return allowed.ok
          ? wake(authorizedDomain.booksAccessRemove(allowed.data, { ...config, authority: config.permissions.canManageBook }))
          : Promise.resolve(allowed);
      },
    },
  },
  tag: {
    list: async (config: BookAccess & Parameters<typeof tags.list>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await authorizedDomain.tagsList(access.data, config));
    },
    listPage: async (config: BookAccess & Parameters<typeof tags.listPage>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await authorizedDomain.tagsListPage(access.data, config));
    },
    create: async (config: BookAccess & Parameters<typeof tags.create>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.tagsCreate(access.data, config));
    },
    update: async (config: BookAccess & Parameters<typeof tags.update>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.tagsUpdate(access.data, config));
    },
    remove: async (config: BookAccess & Parameters<typeof tags.remove>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.tagsRemove(access.data, config));
    },
    changeAssignments: async (config: BookAccess & Parameters<typeof tags.changeAssignments>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.tagsChangeAssignments(access.data, config));
    },
    get: async (config: BookAccess & { id: string; bookId: string }) => {
      const allowed = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!allowed.ok) return allowed;
      const tag = await authorizedDomain.tagsGet(allowed.data, { id: config.id });
      return tag ? ok(tag) : fail(err.notFound("Tag"));
    },
    listForBooks: async (config: BookCaller & { bookIds: string[] }) => {
      const ids = await readableIds(config);
      if (!ids.ok) return ids;
      const readable = new Set(ids.data);
      return ok(await tags.listForBooks({ bookIds: config.bookIds.filter((id) => readable.has(id)) }));
    },
  },
  contact: {
    photo: async (config: BookAccess & { bookId: string; contactId: string }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return readPhoto(access.data, config.contactId);
    },
    duplicate: async (config: BookAccess & { bookId: string; contactId: string }) => {
      // A duplicate always stays in the same book. The original, its links and its activity remain untouched.
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const ids = await resolveBookPublicIds("contacts", config.bookId, [config.contactId]);
      const source = ids?.[0] && (await authorizedDomain.contactsGet(access.data, { id: ids[0] }));
      if (!source) return fail(err.notFound("Contact"));
      let photo: string | undefined;
      if (source.hasPhoto) {
        const image = await readPhoto(access.data, config.contactId);
        if (!image.ok) return image;
        photo = "data:image/webp;base64," + Buffer.from(image.data).toString("base64");
      }
      return wake(
        authorizedDomain.contactsCreate(access.data, {
          data: {
            label: source.label,
            firstName: source.firstName,
            lastName: source.lastName,
            companyName: source.companyName,
            department: source.department,
            jobTitle: source.jobTitle,
            vatId: source.vatId,
            birthday: source.birthday,
            salutation: source.salutation,
            pronouns: source.pronouns,
            preferredLanguage: source.preferredLanguage,
            parentContactId: source.parentContactId,
            memo: source.memo,
            tagIds: source.tags.map((tag) => tag.id),
            emails: source.emails,
            phones: source.phones,
            websites: source.websites,
            bankAccounts: source.bankAccounts,
            addresses: source.addresses.map(({ location, ...address }) => ({
              ...address,
              location: location?.status === "found" ? location : null,
            })),
            photo,
          },
        }),
      );
    },
    MAX_BULK_CONTACTS: contacts.MAX_BULK_CONTACTS,
    moveContext: async (config: BookCaller & { permissions: PermissionContext; bookId: string; targetBookId: string; id: string }) => {
      const pair = await config.permissions.requireMany(
        contactBook,
        [config.bookId, config.targetBookId],
        "write",
        err.forbidden("Access denied"),
      );
      if (!pair.ok) return pair;
      const [source, target] = pair.data;
      const contact = await authorizedDomain.contactsGet(source, { id: config.id });
      if (!contact) return fail(err.notFound("Contact"));
      const book = await authorizedDomain.booksGet(target, {});
      return book ? ok({ contact, targetBook: book }) : fail(err.notFound("Book"));
    },
    /**
     * Whose access to a contact changes when it moves from one book to the other. `who` is there only for somebody who may
     * see the members of both books. Everybody else learns that access changes, but not for whom.
     */
    moveReaders: async (config: BookCaller & { permissions: PermissionContext; bookId: string; targetBookId: string }) => {
      const ids = [config.bookId, config.targetBookId] as const;
      const pair = await config.permissions.requireMany(contactBook, ids, "write", err.forbidden("Access denied"));
      if (!pair.ok) return pair;
      const { differs, ...who } = await authorizedDomain.compareReaders(...pair.data);
      const member = await config.permissions.requireMany(bookMembership, ids, "read");
      return ok({ differs, who: member.ok ? who : null });
    },
    exportPages: async (config: BookAccess & { bookId: string }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const book = await authorizedDomain.booksGet(access.data, {});
      if (!book) return fail(err.notFound("Book"));
      return ok({ book, pages: (signal: AbortSignal) => authorizedDomain.contactsExportPages(access.data, { signal }) });
    },
    list: async (config: BookAccess & Parameters<typeof contacts.list>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await authorizedDomain.contactsList(access.data, config));
    },
    get: async (config: BookAccess & Parameters<typeof contacts.get>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await authorizedDomain.contactsGet(access.data, { id: config.id }));
    },
    /**
     * Resolves a pending address location once, for anyone who may read the contact. The geocoder runs as
     * the requesting person through Core, so it spends that person's budget; it never runs without a caller.
     */
    locateAddress: async (
      config: BookAccess & { bookId: string; contactId: string; addressId: string } & Pick<
          Parameters<typeof addressLocation.locateAddress>[0],
          "geocode" | "signal"
        >,
    ) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      if (!isUuid(config.addressId)) return fail(err.notFound("Address"));
      const contact = await authorizedDomain.contactsGet(access.data, { id: config.contactId });
      if (!contact) return fail(err.notFound("Contact"));
      return addressLocation.locateAddress({
        contactId: contact.id,
        addressId: config.addressId,
        geocode: config.geocode,
        signal: config.signal,
      });
    },
    getMany: async (config: BookAccess & Parameters<typeof contacts.getMany>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return authorizedDomain.contactsGetMany(access.data, config);
    },
    tree: async (config: BookAccess & Parameters<typeof contacts.tree>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await authorizedDomain.contactsTree(access.data, config));
    },
    create: async (config: BookAccess & { bookId: string; data: CreateContactInput }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.contactsCreate(access.data, config));
    },
    createIdempotent: async (config: BookAccess & Parameters<typeof contacts.createIdempotent>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.contactsCreateIdempotent(access.data, config));
    },
    update: async (config: BookAccess & { bookId: string; id: string; data: UpdateContactInput; expectedUpdatedAt?: string }) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.contactsUpdate(access.data, config));
    },
    move: async (config: BookCaller & { permissions: PermissionContext } & Parameters<typeof contacts.move>[0]) => {
      const pair = await config.permissions.requireMany(
        contactBook,
        [config.sourceBookId, config.targetBookId],
        "write",
        err.forbidden("Access denied"),
      );
      if (!pair.ok) return pair;
      const [source, target] = pair.data;
      return wake(authorizedDomain.contactsMove(source, target, config));
    },
    remove: async (config: BookAccess & Parameters<typeof contacts.remove>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return wake(authorizedDomain.contactsRemove(access.data, config));
    },
    findBookId: (config: Parameters<typeof contacts.findBookId>[0]) => contacts.findBookId(config),
    findByDisplayName: async (config: BookAccess & Parameters<typeof contacts.findByDisplayName>[0]): Promise<Result<string[]>> => {
      const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
      if (!access.ok) return access;
      const { name, limit } = config;
      return ok(await authorizedDomain.contactsFindByDisplayName(access.data, { name, limit }));
    },
    bulk: {
      addTags: async (config: BookAccess & Parameters<typeof contacts.addTags>[0]) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return wake(authorizedDomain.contactsAddTags(access.data, config));
      },
      remove: async (config: BookAccess & Parameters<typeof contacts.removeMany>[0]) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return wake(authorizedDomain.contactsRemoveMany(access.data, config));
      },
      move: async (config: BookCaller & { permissions: PermissionContext } & Parameters<typeof contacts.moveMany>[0]) => {
        const pair = await config.permissions.requireMany(
          contactBook,
          [config.sourceBookId, config.targetBookId],
          "write",
          err.forbidden("Access denied"),
        );
        if (!pair.ok) return pair;
        const [source, target] = pair.data;
        return wake(authorizedDomain.contactsMoveMany(source, target, config));
      },
    },
    duplicates: {
      list: async (config: BookAccess & Parameters<typeof contacts.findDuplicates>[0]) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return ok(await authorizedDomain.contactsFindDuplicates(access.data, config));
      },
      merge: async (config: BookAccess & Parameters<typeof contacts.mergeDuplicate>[0]) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return wake(authorizedDomain.contactsMergeDuplicate(access.data, config));
      },
    },
    searchPreview: async (config: BookCaller & Omit<Parameters<typeof contacts.searchPreview>[0], "subject">) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      return ok(await contacts.searchPreview({ ...config, subject: config.accessSubject }));
    },
    search: async (config: BookCaller & Omit<Parameters<typeof contacts.search>[0], "subject">) => {
      const allowed = mayReadBooks(config.actor);
      if (!allowed.ok) return allowed;
      return ok(await contacts.search({ ...config, subject: config.accessSubject }));
    },
    notes: {
      list: async (config: BookAccess & Omit<Parameters<typeof notes.list>[0], "viewerUserId">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return ok(await authorizedDomain.notesList(access.data, { ...config, viewerUserId: personIdOf(config.accessSubject) }));
      },
      listPage: async (config: BookAccess & Omit<Parameters<typeof notes.listPage>[0], "viewerUserId">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
        if (!access.ok) return access;
        return ok(await authorizedDomain.notesListPage(access.data, { ...config, viewerUserId: personIdOf(config.accessSubject) }));
      },
      get: async (config: BookAccess & { id: string; bookId: string; contactId: string; locale?: string }) => {
        const allowed = await config.permissions.require(contactBook, config.bookId, "read", err.forbidden("Access denied"));
        if (!allowed.ok) return allowed;
        const note = await authorizedDomain.notesGet(allowed.data, {
          id: config.id,
          viewerUserId: personIdOf(config.accessSubject),
          locale: config.locale,
        });
        return note && note.contactId === config.contactId ? ok(note) : fail(err.notFound("Note"));
      },
      create: async (config: NoteWriter & Omit<Parameters<typeof notes.create>[0], "author">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        const author = notes.authorOf(config.caller);
        if (!author) return fail(err.forbidden("A user identity is required to create notes"));
        return wake(authorizedDomain.notesCreate(access.data, { ...config, author }));
      },
      createIdempotent: async (config: NoteWriter & Omit<Parameters<typeof notes.createIdempotent>[0], "author">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        const author = notes.authorOf(config.caller);
        if (!author) return fail(err.forbidden("A user identity is required to create notes"));
        return wake(authorizedDomain.notesCreateIdempotent(access.data, { ...config, author }));
      },
      update: async (config: BookAccess & Omit<Parameters<typeof notes.update>[0], "authorUserId">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        const authorUserId = personIdOf(config.accessSubject);
        if (!authorUserId) return fail(err.forbidden("Only the author may edit this note"));
        return wake(authorizedDomain.notesUpdate(access.data, { ...config, authorUserId }));
      },
      remove: async (config: BookAccess & Omit<Parameters<typeof notes.remove>[0], "authorUserId">) => {
        const access = await config.permissions.require(contactBook, config.bookId, "write", err.forbidden("Access denied"));
        if (!access.ok) return access;
        const authorUserId = personIdOf(config.accessSubject);
        if (!authorUserId) return fail(err.forbidden("Only the author may delete this note"));
        return wake(authorizedDomain.notesRemove(access.data, { ...config, authorUserId }));
      },
    },
  },
  import: {
    MAX_IMPORT_CONTACTS: imports.MAX_IMPORT_CONTACTS,
    MAX_IMPORT_CONTENT_CHARS: imports.MAX_IMPORT_CONTENT_CHARS,
    MAX_IMPORT_BODY_BYTES: imports.MAX_IMPORT_BODY_BYTES,
    preview: async (config: BookAccess & Parameters<typeof imports.preview>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return authorizedDomain.importsPreview(access.data, config);
    },
    commit: async (config: BookAccess & Parameters<typeof imports.commit>[0]) => {
      const access = await config.permissions.require(contactBook, config.bookId, "admin", err.forbidden("Access denied"));
      if (!access.ok) return access;
      return ok(await wake(authorizedDomain.importsCommit(access.data, config)));
    },
  },
};

export type { ContactAddressLocateResult } from "./address-location";
export type {
  Contact,
  ContactAddress,
  ContactAddressLocation,
  ContactBankAccount,
  ContactBankAccountInput,
  ContactBook,
  ContactBookAdminListItem,
  ContactDuplicateMatch,
  ContactDuplicateReason,
  ContactFavorite,
  ContactListFilter,
  ContactNote,
  ContactPresenceFilter,
  ContactRef,
  ContactSort,
  ContactTag,
  ContactTree,
  ContactTreeNode,
  ContactWebsite,
  CreateBookInput,
  CreateContactInput,
  CreateContactNoteInput,
  CreateContactTagInput,
  UpdateBookInput,
  UpdateContactInput,
  UpdateContactNoteInput,
  UpdateContactTagInput,
} from "./types";
