import { afterEach, expect, mock, spyOn, test } from "bun:test";
import * as cloudAccess from "@k2b/cloud/server";
import { err, fail } from "@k2b/stdlib";
import { useUnitClients } from "../../../../../../scripts/fixtures/unit-clients";
import { createBookContext } from "../permissions.test-fixture";
import type { BookCaller } from ".";
import { contactsService } from ".";

useUnitClients();

import * as books from "./books";
import * as tags from "./tags";

afterEach(() => mock.restore());

const signIn: BookCaller = {
  actor: {
    kind: "service_account",
    serviceAccount: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Import",
      owner: { kind: "organization" },
      access: "own",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    delegatedUser: null,
    scopes: ["read"],
  },
  accessSubject: { type: "service_account", serviceAccountId: "11111111-1111-4111-8111-111111111111" },
};

test("collections refuse a sign-in that may not read", async () => {
  if (signIn.actor.kind !== "service_account") throw new Error("Expected service account");
  const caller: BookCaller = { ...signIn, actor: { ...signIn.actor, scopes: ["openid"] } };
  const denied = fail(err.forbidden("Access denied"));
  expect(await contactsService.book.list(caller)).toEqual(denied);
  expect(await contactsService.book.listPage({ ...caller, pagination: { page: 2, perPage: 10 } })).toEqual(denied);
  expect(await contactsService.book.readableIds(caller)).toEqual(denied);
  expect(await contactsService.tag.listForBooks({ ...caller, bookIds: ["22222222-2222-4222-8222-222222222222"] })).toEqual(denied);
  expect(await contactsService.book.listPage({ ...caller, filter: { minimumPermission: "write" } })).toEqual(denied);
  expect(await contactsService.book.findReadableByName({ ...caller, name: "Customers", limit: 5 })).toEqual(denied);
  expect(await contactsService.contact.search({ ...caller, pagination: { page: 3, perPage: 20 } })).toEqual(denied);
  expect(
    await contactsService.contact.searchPreview({ ...caller, query: "Ada", limit: 5, requireEmail: false, requirePhone: false }),
  ).toEqual(denied);
  expect(await contactsService.lookup.resolveContactsByEmail({ ...caller, input: { emails: ["ada@example.test"], limit: 5 } })).toEqual(
    denied,
  );
});

test("tag collection uses one readable-book lookup and never checks requested books individually", async () => {
  const bookId = "22222222-2222-4222-8222-222222222222";
  const otherBookId = "33333333-3333-4333-8333-333333333333";
  const list = spyOn(books, "list").mockResolvedValue([
    { id: bookId, name: "Readable", description: null, createdAt: null, updatedAt: null, permission: "read", member: true },
  ]);
  const permission = spyOn(cloudAccess, "getEffectivePermissions");
  const listTags = spyOn(tags, "listForBooks").mockResolvedValue([]);
  expect(await contactsService.tag.listForBooks({ ...signIn, bookIds: [otherBookId, bookId] })).toEqual({ ok: true, data: [] });
  expect(list).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledWith({ subject: signIn.accessSubject });
  expect(listTags).toHaveBeenCalledWith({ bookIds: [bookId] });
  expect(permission).not.toHaveBeenCalled();
});

test("settings context authorizes once before loading access and tags", async () => {
  const bookId = "22222222-2222-4222-8222-222222222222";
  if (signIn.actor.kind !== "service_account") throw new Error("Expected fixture");
  const manager = { ...signIn, actor: { ...signIn.actor, scopes: ["admin"] } };
  const book = { id: bookId, name: "Settings", description: null, createdAt: null, updatedAt: null };
  const get = spyOn(books, "get").mockResolvedValue(book);
  const permission = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
  const entries = spyOn(books.access, "list").mockResolvedValue({ items: [], page: 1, perPage: 100, total: 0, hasNext: false });
  const listTags = spyOn(tags, "list").mockResolvedValue([]);
  expect(
    await contactsService.book.settingsContext({
      permissions: createBookContext(manager),
      ...signIn,
      id: bookId,
    }),
  ).toEqual(fail(err.forbidden("Access denied")));
  for (const load of [entries, listTags]) expect(load).not.toHaveBeenCalled();
  get.mockClear();
  permission.mockClear();
  permission.mockResolvedValue(["admin"]);
  expect(
    await contactsService.book.settingsContext({
      permissions: createBookContext(manager),
      ...signIn,
      id: bookId,
    }),
  ).toEqual({
    ok: true,
    data: { book, accessEntries: [], tags: [] },
  });
  expect(get).toHaveBeenCalledTimes(1);
  expect(permission).toHaveBeenCalledTimes(1);
  expect(entries).toHaveBeenCalledWith({ bookId, permission: "admin", withoutOwnAccounts: true });
  expect(listTags).toHaveBeenCalledWith({ bookId });
});
