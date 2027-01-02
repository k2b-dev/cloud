import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { AccessSubject, RequestActor } from "@k2b/cloud/server";
import * as cloudAccess from "@k2b/cloud/server";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { createBookContext } from "../permissions.test-fixture";
import type { ContactBook } from "../service";

useUnitClients();

import * as booksService from "../service/books";
import * as contacts from "../service/contacts";
import * as favorites from "../service/favorites";
import * as publicResources from "../service/public-resources";
import {
  loadContactBookPermissions,
  loadFavoriteKeysForContacts,
  parseContactsPage,
  parseContactsQueryOptions,
  resolveSelectedContact,
} from "./page-data";

describe("contacts page state", () => {
  test("normalizes invalid page values", () => {
    expect(parseContactsPage(undefined)).toBe(1);
    expect(parseContactsPage("0")).toBe(1);
    expect(parseContactsPage("2.5")).toBe(1);
    expect(parseContactsPage("3")).toBe(3);
  });

  test("normalizes list filters for SSR", () => {
    const values = { sort: "company", email: "no", phone: "invalid", favorites: "true" } as Record<string, string>;
    expect(parseContactsQueryOptions((name) => values[name])).toEqual({ sort: "company", email: "no", phone: "all", favorites: true });
  });
});

const actor: RequestActor = {
  kind: "service_account",
  serviceAccount: {
    id: "77777777-7777-4777-8777-777777777777",
    name: "Contacts reader",
    owner: { kind: "organization" },
    access: "own",
    managedBy: null,
    status: "active",
    appId: null,
    resourceType: null,
    resourceId: null,
    createdBy: null,
    createdAt: "2026-10-17T00:00:00.000Z",
  },
  delegatedUser: null,
  scopes: ["read"],
};
const accessSubject: AccessSubject = { type: "service_account", serviceAccountId: actor.serviceAccount.id };
const books: ContactBook[] = ["read", "write", "admin"].map((id) => ({
  id,
  name: id,
  description: null,
  createdAt: null,
  updatedAt: null,
}));

afterEach(() => mock.restore());

test("SSR groups the permissions and membership visibility returned by the list query", () => {
  const listed = books.map((book, index) => ({
    ...book,
    permission: index === 0 ? ("read" as const) : index === 1 ? ("write" as const) : ("admin" as const),
    member: index !== 0,
  }));
  const result = loadContactBookPermissions({ books: listed });
  expect(result.entries.map((entry) => entry.book.id)).toEqual(["read", "write", "admin"]);
  expect(result.adminBookIds).toEqual(["admin"]);
  expect(result.memberBookIds).toEqual(["write", "admin"]);
  expect(result.writableBooks).toEqual([
    { id: "write", name: "write" },
    { id: "admin", name: "admin" },
  ]);
});

test("SSR selection checks the shared permission before loading a contact outside the page", async () => {
  spyOn(publicResources, "resolvePublicId").mockResolvedValue("11111111-1111-4111-8111-111111111111");
  spyOn(publicResources, "resolveBookPublicIds").mockResolvedValue(["internal-contact"]);
  spyOn(booksService, "get").mockResolvedValue(books[0]!);
  const permission = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
  const get = spyOn(contacts, "get").mockResolvedValue(null);
  const selection = {
    contacts: [],
    contactId: "Cont01",
    resource: { bookId: "11111111-1111-4111-8111-111111111111", permissions: createBookContext({ actor, accessSubject }) },
    actor,
    accessSubject,
  };
  expect(await resolveSelectedContact(selection)).toBeNull();
  expect(permission).toHaveBeenCalledTimes(1);
  expect(get).not.toHaveBeenCalled();
  permission.mockResolvedValue(["read"]);
  selection.resource.permissions = createBookContext({ actor, accessSubject });
  expect(await resolveSelectedContact(selection)).toBeNull();
  expect(get).toHaveBeenCalledWith({ bookId: "11111111-1111-4111-8111-111111111111", id: "internal-contact" });
});

test("SSR favorite projection belongs to the person behind the sign-in and skips accounts with rights of their own", async () => {
  const keys = spyOn(favorites, "listKeysForContacts").mockResolvedValue([]);
  expect(await loadFavoriteKeysForContacts(accessSubject, [])).toEqual([]);
  expect(keys).not.toHaveBeenCalled();
});
