import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { bookMembership, contactBook } from "../permissions";
import { listBookAccessMembers } from "./access";
import * as apiKeys from "./api-keys";
import { compareBookReaders } from "./book-readers";
import * as books from "./books";
import * as contacts from "./contacts";
import * as favorites from "./favorites";
import * as imports from "./imports";
import * as notes from "./notes";
import * as tags from "./tags";

// Application-private operations derive every resource target from its authorization proof.
export const authorizedDomain = {
  members: (proof: Authorized<typeof bookMembership, "read">) => listBookAccessMembers(authorizedId(proof, bookMembership, "read")),
  compareReaders: (source: Authorized<typeof contactBook, "write">, target: Authorized<typeof contactBook, "write">) =>
    compareBookReaders(authorizedId(source, contactBook, "write"), authorizedId(target, contactBook, "write")),
  booksGet: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof books.get>[0], "id">) =>
    books.get({ ...input, id: authorizedId(proof, contactBook, "read") }),
  booksUpdate: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.update>[0], "id">) =>
    books.update({ ...input, id: authorizedId(proof, contactBook, "admin") }),
  booksRemove: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.remove>[0], "id">) =>
    books.remove({ ...input, id: authorizedId(proof, contactBook, "admin") }),
  booksAccessList: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.access.list>[0], "bookId">) =>
    books.access.list({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  booksAccessGrant: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.access.grant>[0], "bookId">) =>
    books.access.grant({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  booksAccessUpdate: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.access.update>[0], "bookId">) =>
    books.access.update({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  booksAccessRemove: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof books.access.remove>[0], "bookId">) =>
    books.access.remove({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  favoritesHas: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof favorites.has>[0], "bookId">) =>
    favorites.has({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  favoritesSet: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof favorites.set>[0], "bookId">) =>
    favorites.set({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  tagsList: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof tags.list>[0], "bookId">) =>
    tags.list({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  tagsListPage: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof tags.listPage>[0], "bookId">) =>
    tags.listPage({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  tagsGet: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof tags.get>[0], "bookId">) =>
    tags.get({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  tagsCreate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof tags.create>[0], "bookId">) =>
    tags.create({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  tagsUpdate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof tags.update>[0], "bookId">) =>
    tags.update({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  tagsRemove: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof tags.remove>[0], "bookId">) =>
    tags.remove({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  tagsChangeAssignments: (
    proof: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof tags.changeAssignments>[0], "bookId">,
  ) => tags.changeAssignments({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsGet: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof contacts.get>[0], "bookId">) =>
    contacts.get({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  contactsGetMany: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof contacts.getMany>[0], "bookId">) =>
    contacts.getMany({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  contactsTree: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof contacts.tree>[0], "bookId">) =>
    contacts.tree({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  contactsList: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof contacts.list>[0], "bookId">) =>
    contacts.list({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  contactsFindByDisplayName: (
    proof: Authorized<typeof contactBook, "read">,
    input: Omit<Parameters<typeof contacts.findByDisplayName>[0], "bookId">,
  ) => contacts.findByDisplayName({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  contactsCreate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof contacts.create>[0], "bookId">) =>
    contacts.create({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsCreateIdempotent: (
    proof: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof contacts.createIdempotent>[0], "bookId">,
  ) => contacts.createIdempotent({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsUpdate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof contacts.update>[0], "bookId">) =>
    contacts.update({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsRemove: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof contacts.remove>[0], "bookId">) =>
    contacts.remove({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsExportPages: (
    proof: Authorized<typeof contactBook, "admin">,
    input: Omit<Parameters<typeof contacts.exportPages>[0], "bookId">,
  ) => contacts.exportPages({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  contactsAddTags: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof contacts.addTags>[0], "bookId">) =>
    contacts.addTags({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsRemoveMany: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof contacts.removeMany>[0], "bookId">) =>
    contacts.removeMany({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsFindDuplicates: (
    proof: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof contacts.findDuplicates>[0], "bookId">,
  ) => contacts.findDuplicates({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsMergeDuplicate: (
    proof: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof contacts.mergeDuplicate>[0], "bookId">,
  ) => contacts.mergeDuplicate({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  contactsMove: (
    proof: Authorized<typeof contactBook, "write">,
    target: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof contacts.move>[0], "sourceBookId" | "targetBookId">,
  ) =>
    contacts.move({
      ...input,
      sourceBookId: authorizedId(proof, contactBook, "write"),
      targetBookId: authorizedId(target, contactBook, "write"),
    }),
  contactsMoveMany: (
    proof: Authorized<typeof contactBook, "write">,
    target: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof contacts.moveMany>[0], "sourceBookId" | "targetBookId">,
  ) =>
    contacts.moveMany({
      ...input,
      sourceBookId: authorizedId(proof, contactBook, "write"),
      targetBookId: authorizedId(target, contactBook, "write"),
    }),
  notesList: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof notes.list>[0], "bookId">) =>
    notes.list({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  notesListPage: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof notes.listPage>[0], "bookId">) =>
    notes.listPage({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  notesGet: (proof: Authorized<typeof contactBook, "read">, input: Omit<Parameters<typeof notes.get>[0], "bookId">) =>
    notes.get({ ...input, bookId: authorizedId(proof, contactBook, "read") }),
  notesCreate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof notes.create>[0], "bookId">) =>
    notes.create({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  notesCreateIdempotent: (
    proof: Authorized<typeof contactBook, "write">,
    input: Omit<Parameters<typeof notes.createIdempotent>[0], "bookId">,
  ) => notes.createIdempotent({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  notesUpdate: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof notes.update>[0], "bookId">) =>
    notes.update({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  notesRemove: (proof: Authorized<typeof contactBook, "write">, input: Omit<Parameters<typeof notes.remove>[0], "bookId">) =>
    notes.remove({ ...input, bookId: authorizedId(proof, contactBook, "write") }),
  apiKeysList: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof apiKeys.list>[0], "bookId">) =>
    apiKeys.list({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  apiKeysCreate: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof apiKeys.create>[0], "bookId">) =>
    apiKeys.create({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  apiKeysRevoke: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof apiKeys.revoke>[0], "bookId">) =>
    apiKeys.revoke({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  importsPreview: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof imports.preview>[0], "bookId">) =>
    imports.preview({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
  importsCommit: (proof: Authorized<typeof contactBook, "admin">, input: Omit<Parameters<typeof imports.commit>[0], "bookId">) =>
    imports.commit({ ...input, bookId: authorizedId(proof, contactBook, "admin") }),
};
