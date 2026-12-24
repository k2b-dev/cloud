import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { bindView, validateBlocks } from "@k2b/cloud/blocks";
import { capabilityCallFromTool, normalizeCapabilityCall } from "@k2b/cloud/capabilities/server";
import {
  assertCapabilityReview,
  assertDiscussionContainersPage,
  assertResourceOpenLink,
  assertResourceView,
  compileCapabilityManifest,
} from "@k2b/cloud/capabilities/testing";
import {
  CapabilityActionCallReviewSchema,
  CapabilityActionReviewDataSchema,
  type CapabilityActionReviewResult,
  type CapabilityExecutionContext,
  type CapabilityInvocationResult,
  capabilityContractIssues,
  capabilityResultSchema,
  contactDirectory,
  discussionsIssues,
  typeViewIssues,
  type User,
} from "@k2b/cloud/contracts";
import * as cloudAccess from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { useUnitClients } from "../../../../../scripts/fixtures/unit-clients";
import { contactsCapabilities, decodeContactCapabilityCursor } from "./capabilities";
import {
  CONTACT_COLLECTION_LIMIT,
  CONTACT_TAG_LIMIT,
  ContactCreateInputSchema,
  ContactListInputSchema,
  ContactReaderDataSchema,
  ContactResolveDataSchema,
  ContactSuggestDataSchema,
  ContactTagChangeInputSchema,
  ContactUpdateInputSchema,
} from "./capability-contracts";
import { type Contact, contactsService } from "./service";
import * as books from "./service/books";
import * as contacts from "./service/contacts";
import * as favorites from "./service/favorites";
import * as notes from "./service/notes";
import * as publicResources from "./service/public-resources";
import * as domainTags from "./service/tags";

const userId = "11111111-1111-4111-8111-111111111111";
const bookId = "22222222-2222-4222-8222-222222222222";
const contactId = "33333333-3333-4333-8333-333333333333";
const publicBookId = "Book01";
const publicContactId = "Cont01";
const publicTagId = "Tag001";
const timestamp = "2026-08-02T08:00:00.000Z";

test("only exposes remembered approval for bounded contact changes", () => {
  const rememberable = compileCapabilityManifest("contacts", contactsCapabilities)
    .actions.filter((action) => action.approval === "rememberable")
    .map((action) => action.localId)
    .sort();
  expect(rememberable).toEqual(["contact.create", "contact.update", "favorite.set", "note.create", "tag.change"]);
});

const user = {
  id: userId,
  uid: "contacts-admin",
  roles: ["admin"],
  provider: "local",
  profile: "user",
  givenname: "Contacts",
  sn: "Admin",
  displayName: "Contacts Admin",
  mail: "contacts@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const context = {
  authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId }, credentialKind: "session", scopes: [] },
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId },
  user,
  locale: "en",
  requestId: "req-test",
  origin: "app",
  target: { type: "contacts.book", id: publicBookId },
  signal: new AbortController().signal,
} satisfies CapabilityExecutionContext;

const contact: Contact = {
  id: contactId,
  bookId,
  label: null,
  firstName: "Ada",
  lastName: "Example",
  companyName: null,
  department: null,
  jobTitle: null,
  vatId: null,
  birthday: null,
  salutation: null,
  pronouns: null,
  preferredLanguage: null,
  source: "manual",
  createdAt: timestamp,
  updatedAt: timestamp,
  emails: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      contactId,
      label: "work",
      email: "ada@example.test",
      position: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ],
  phones: [],
  addresses: [],
  websites: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      contactId,
      label: "legacy import",
      url: "Example GmbH",
      position: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ],
  bankAccounts: [],
  parentContactId: null,
  parent: null,
  members: [],
  tags: [],
};

const book = { id: bookId, name: "Test", description: null, createdAt: timestamp, updatedAt: timestamp };

const publicContact = <T extends Contact>(value: T): T => ({
  ...value,
  id: publicContactId,
  bookId: publicBookId,
  parentContactId: value.parentContactId ? publicContactId : null,
  emails: value.emails.map((item) => ({ ...item, contactId: publicContactId })),
  phones: value.phones.map((item) => ({ ...item, contactId: publicContactId })),
  addresses: value.addresses.map((item) => ({ ...item, contactId: publicContactId })),
  websites: value.websites.map((item) => ({ ...item, contactId: publicContactId })),
  bankAccounts: value.bankAccounts.map((item) => ({ ...item, contactId: publicContactId })),
  tags: value.tags.map((item) => ({ ...item, id: publicTagId, bookId: publicBookId })),
});

useUnitClients();

beforeEach(() => {
  spyOn(publicResources, "resolveContactTarget").mockImplementation(async (id) =>
    id === publicContactId ? { contactId, bookId, bookShortId: publicBookId } : null,
  );
  spyOn(publicResources, "resolveTagTarget").mockImplementation(async (id) =>
    id === publicTagId ? { tagId: "66666666-6666-4666-8666-666666666666", bookId } : null,
  );
  spyOn(publicResources, "resolveNoteTarget").mockImplementation(async (id) =>
    id === "Note01" ? { noteId: "66666666-6666-4666-8666-666666666666", contactId, bookId } : null,
  );
  spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["admin"]);
  spyOn(publicResources, "resolvePublicId").mockImplementation(async (table, value) => {
    if (table === "books" && value === publicBookId) return bookId;
    if (table === "contacts" && value === publicContactId) return contactId;
    return null;
  });
  spyOn(publicResources, "resolvePublicIds").mockImplementation(async (table, values) =>
    table === "contacts" && values.every((value) => value === publicContactId) ? values.map(() => contactId) : null,
  );
  spyOn(publicResources, "resolveBookPublicIds").mockImplementation(async (table, internalBookId, values) => {
    if (internalBookId !== bookId) return null;
    if (table === "contacts" && values.every((value) => value === publicContactId)) return values.map(() => contactId);
    if (table === "tags" && values.every((value) => value === publicTagId)) return values.map(() => "66666666-6666-4666-8666-666666666666");
    return null;
  });
  spyOn(publicResources, "projectBooks").mockImplementation(async (items) => items.map((item) => ({ ...item, id: publicBookId })));
  spyOn(publicResources, "projectContacts").mockImplementation(async (items) => items.map((item) => publicContact(item)));
  spyOn(publicResources, "projectTags").mockImplementation(async (items) =>
    items.map((item) => ({ ...item, id: publicTagId, bookId: publicBookId })),
  );
  spyOn(publicResources, "projectContactReferences").mockImplementation(async (items) =>
    items.map((item) => ({ ...item, contactId: publicContactId, bookId: publicBookId })),
  );
});

afterEach(() => mock.restore());

describe("contacts capabilities", () => {
  test("declares the complete local v1 surface", () => {
    expect(Object.keys(contactsCapabilities.types).sort()).toEqual(["book", "contact", "note", "tag"]);
    expect(Object.keys(contactsCapabilities.queries).sort()).toEqual([
      "book.containers",
      "book.list",
      "book.read",
      "contact.list",
      "contact.read",
      "contact.resolve",
      "contact.search",
      "contact.suggest",
      "note.list",
      "note.read",
      "tag.list",
      "tag.read",
    ]);
    expect(Object.keys(contactsCapabilities.actions).sort()).toEqual([
      "contact.create",
      "contact.delete",
      "contact.move",
      "contact.update",
      "favorite.set",
      "note.create",
      "tag.change",
    ]);
    expect(
      Object.entries(contactsCapabilities.actions)
        .filter(([, action]) => "review" in action && action.review)
        .map(([id]) => id)
        .sort(),
    ).toEqual(["contact.create", "contact.delete", "contact.move", "contact.update", "favorite.set", "note.create", "tag.change"]);
  });

  test("separates general contact discovery from mail-specific lookup", () => {
    expect(contactsCapabilities.queries["contact.search"].description).toContain("Normal cross-book discovery entry");
    expect(contactsCapabilities.queries["contact.search"].description).toContain("contact.read");
    expect(contactsCapabilities.queries["contact.suggest"].description).toContain("composing mail");
    expect(contactsCapabilities.queries["contact.resolve"].description).toContain("known exact email addresses");
    expect(contactsCapabilities.queries["contact.list"].description).toContain("Get bookId from book.list");
    expect(contactsCapabilities.queries["book.list"].description).toContain("Normal entry for book-scoped Contacts work");
    expect(contactsCapabilities.queries["book.list"].title).toBe("List address books");
  });

  test("reviews a destructive contact action without mutating it", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    const remove = spyOn(contactsService.contact, "remove");
    const review = contactsCapabilities.actions["contact.delete"].review;
    if (!review) throw new Error("Contact delete review missing");

    const result = await review({ contactId: publicContactId, expectedUpdatedAt: timestamp }, context);

    expect(result).toMatchObject({ ok: true, data: { message: "Permanently delete Ada Example." } });
    expect(remove).not.toHaveBeenCalled();
  });

  test("returns one semantic Cloud link with each listed contact", async () => {
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "list").mockResolvedValue({
      items: [contact],
      page: 1,
      perPage: 25,
      total: 1,
      hasNext: false,
    });

    const result = await contactsCapabilities.queries["contact.list"].run(
      { bookId: publicBookId, sort: "name", email: "all", phone: "all", favoritesOnly: false, limit: 25 },
      context,
    );

    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.data).toEqual([
      {
        ref: { type: "contacts.contact", id: publicContactId },
        title: "Ada Example",
        preview: "ada@example.test",
        icon: "ti ti-address-book",
        priority: 7,
        metadata: [
          { label: "Type", value: "Contact" },
          { label: "Address book", value: publicBookId },
        ],
        links: [{ rel: "open", href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}` }],
      },
    ]);
    const german = await contactsCapabilities.queries["contact.list"].run(
      { bookId: publicBookId, sort: "name", email: "all", phone: "all", favoritesOnly: false, limit: 25 },
      { ...context, locale: "de" },
    );
    expect(german.ok && german.data.data[0]?.metadata).toEqual([
      { label: "Typ", value: "Kontakt" },
      { label: "Adressbuch", value: publicBookId },
    ]);
  });

  test("keeps legacy website text from invalidating an otherwise readable contact", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);

    const definition = contactsCapabilities.queries["contact.read"];
    const result = await definition.run({ id: publicContactId }, context);

    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(definition.data.safeParse(result.data.data).success).toBeTrue();
    expect(result.data.data.websites).toEqual([]);
    expect(result.data.data.truncatedFields).toEqual([]);
    expect(result.data.links).toEqual([
      { rel: "open", href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}` },
    ]);
    expect(result.data.summary).toBe("Read contact “Ada Example”.");
    expect(result.data.refs).toEqual([
      {
        type: "contacts.contact",
        id: publicContactId,
        title: "Ada Example",
        preview: "ada@example.test",
        icon: "ti ti-address-book",
      },
    ]);
  });

  test("rejects ambiguous or empty contact writes", () => {
    expect(ContactCreateInputSchema.safeParse({ bookId: "553cd2c2-6dd8-47c7-bd2d-f731e78bc7ef" }).success).toBeFalse();
    expect(
      ContactUpdateInputSchema.safeParse({
        contactId: "553cd2c2-6dd8-47c7-bd2d-f731e78bc7ef",
        expectedUpdatedAt: "2026-08-01T10:00:00.000Z",
      }).success,
    ).toBeFalse();
  });

  test("keeps advertised contact writes below the capability transport envelope", () => {
    const text = (length: number) => "x".repeat(length);
    const input = {
      label: "A",
      emails: Array.from({ length: CONTACT_COLLECTION_LIMIT }, () => ({ label: text(100), email: `${text(50)}@example.com` })),
      phones: Array.from({ length: CONTACT_COLLECTION_LIMIT }, () => ({ label: text(100), phone: text(100) })),
      addresses: Array.from({ length: CONTACT_COLLECTION_LIMIT }, () => ({
        label: text(100),
        recipientName: text(200),
        companyName: text(200),
        line1: text(300),
        line2: text(300),
        postalCode: text(50),
        city: text(200),
        stateRegion: text(200),
        countryCode: "DE",
      })),
      websites: Array.from({ length: CONTACT_COLLECTION_LIMIT }, (_, index) => ({
        label: text(100),
        url: `https://example.com/${text(1900)}${index}`,
      })),
      bankAccounts: Array.from({ length: CONTACT_COLLECTION_LIMIT }, () => ({
        label: text(100),
        accountHolderName: text(200),
        iban: text(80),
        bic: text(40),
        bankName: text(200),
        note: text(1000),
      })),
    };
    expect(ContactCreateInputSchema.safeParse(input).success).toBeTrue();
    expect(Buffer.byteLength(JSON.stringify({ input }))).toBeLessThan(200_000);
    expect(
      ContactCreateInputSchema.safeParse({
        firstName: "Ada",
        emails: Array(CONTACT_COLLECTION_LIMIT + 1).fill({ email: "a@b.co" }),
      }).success,
    ).toBeFalse();
  });

  test("bounds legacy contact collections and reports every truncated field", async () => {
    const tag = {
      id: "66666666-6666-4666-8666-666666666666",
      bookId,
      name: "Test",
      color: "#112233",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const oversized = {
      ...contact,
      tags: Array(CONTACT_TAG_LIMIT + 1).fill(tag),
      emails: Array(CONTACT_COLLECTION_LIMIT + 1).fill(contact.emails[0]!),
      phones: Array(CONTACT_COLLECTION_LIMIT + 1).fill({
        id: "77777777-7777-4777-8777-777777777777",
        contactId,
        label: "work",
        phone: "+49 123",
        position: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
      addresses: [],
      websites: [],
      bankAccounts: [],
    } satisfies Contact;
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(oversized);

    const result = await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, context);
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(ContactReaderDataSchema.safeParse(result.data.data).success).toBeTrue();
    expect(result.data.data.tags).toHaveLength(CONTACT_TAG_LIMIT);
    expect(result.data.data.emails).toHaveLength(CONTACT_COLLECTION_LIMIT);
    expect(result.data.data.phones).toHaveLength(CONTACT_COLLECTION_LIMIT);
    expect(result.data.data.truncatedFields).toEqual(["tags", "emails", "phones"]);
  });

  test("shows bounded before and after values when reviewing contact updates", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    const review = contactsCapabilities.actions["contact.update"].review;
    if (!review) throw new Error("Contact update review missing");

    const result = await review(
      {
        contactId: publicContactId,
        expectedUpdatedAt: timestamp,
        firstName: "Grace",
        birthday: "1990-05-12",
        emails: [{ label: "work", email: "grace@example.test" }],
      },
      context,
    );
    expect(result.ok).toBeTrue();
    if (!result.ok) return;
    expect(result.data.details).toContainEqual({ label: "First name", value: "Ada → Grace" });
    expect(result.data.details).toContainEqual({ label: "Current birthday", value: "None" });
    expect(result.data.details).toContainEqual({ label: "New birthday", value: "1990-05-12", format: "date" });
    expect(result.data.details).toContainEqual({
      label: "Email addresses",
      value: "Current\n1. work — ada@example.test\n\nProposed\n1. work — grace@example.test",
      display: "block",
    });
    expect(result.data.approvalScope).toBe(`book:${publicBookId}`);
  });

  test("summarizes contact changes as user-visible outcomes", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    const recordAudit = spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);

    spyOn(contactsService.contact, "update").mockResolvedValue({
      ok: true,
      data: { ...contact, emails: [{ ...contact.emails[0]!, email: "grace@example.test" }] },
    });
    const update = await contactsCapabilities.actions["contact.update"].run(
      {
        contactId: publicContactId,
        expectedUpdatedAt: timestamp,
        emails: [{ label: "work", email: "grace@example.test" }],
      },
      context,
    );
    expect(update).toMatchObject({ ok: true, data: { summary: "Changed the email address of Ada Example." } });
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contacts.capability.contact.update",
        requestId: context.requestId,
        metadata: { capability: "contacts.contact.update", origin: context.origin },
      }),
    );
    if (update.ok)
      expect(capabilityResultSchema(contactsCapabilities.actions["contact.update"].data).safeParse(update.data).success).toBeTrue();

    const customerTag = {
      id: "66666666-6666-4666-8666-666666666666",
      bookId,
      name: "customer",
      color: "#112233",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    spyOn(domainTags, "changeAssignments").mockResolvedValue({ ok: true, data: [customerTag] });
    const tags = await contactsCapabilities.actions["tag.change"].run(
      { contactId: publicContactId, addTagIds: [publicTagId], removeTagIds: [] },
      context,
    );
    expect(tags).toMatchObject({ ok: true, data: { summary: "Added #customer to Ada Example." } });
    if (tags.ok) expect(capabilityResultSchema(contactsCapabilities.actions["tag.change"].data).safeParse(tags.data).success).toBeTrue();

    spyOn(favorites, "set").mockResolvedValue();
    const favorite = await contactsCapabilities.actions["favorite.set"].run({ contactId: publicContactId, favorite: true }, context);
    expect(favorite).toMatchObject({ ok: true, data: { summary: "Ada Example is in favorites." } });
  });

  test("returns a valid app-owned scope from every rememberable action review", async () => {
    const tag = {
      id: "66666666-6666-4666-8666-666666666666",
      bookId,
      name: "Customer",
      color: "#2563eb",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    spyOn(domainTags, "list").mockResolvedValue([tag]);

    const tagReview = await contactsCapabilities.actions["tag.change"].review!(
      { contactId: publicContactId, addTagIds: [publicTagId], removeTagIds: [] },
      context,
    );
    const results: CapabilityActionReviewResult[] = [
      await contactsCapabilities.actions["contact.create"].review!({ label: "New contact" }, context),
      await contactsCapabilities.actions["contact.update"].review!(
        { contactId: publicContactId, expectedUpdatedAt: timestamp, firstName: "Grace" },
        context,
      ),
      await contactsCapabilities.actions["favorite.set"].review!({ contactId: publicContactId, favorite: true }, context),
      tagReview,
      await contactsCapabilities.actions["note.create"].review!({ contactId: publicContactId, content: "Follow up next week." }, context),
    ];

    expect(results).toHaveLength(
      compileCapabilityManifest("contacts", contactsCapabilities).actions.filter((action) => action.approval === "rememberable").length,
    );
    expect(
      results.map((result) => {
        if (!result.ok) return null;
        const review = CapabilityActionReviewDataSchema.parse(result.data);
        return "sentence" in review ? review.scope : review.approvalScope;
      }),
    ).toEqual([`book:${publicBookId}`, `book:${publicBookId}`, "favorites", `book:${publicBookId}`, `contact:${publicContactId}`]);
    expect(tagReview.ok).toBe(true);
    if (tagReview.ok) {
      const review = CapabilityActionCallReviewSchema.parse(tagReview.data);
      expect(review.view?.blocks[0]?.kind).toBe("Text");
      if (review.view?.blocks[0]?.kind === "Text") {
        expect(review.view.blocks[0].text).toContain("Contact: Ada Example");
        expect(review.view.blocks[0].text).toContain("Add: Customer");
        expect(review.view.blocks[0].text).toContain("Remove: None");
      }
      expect(review.links).toEqual([
        { rel: "open", href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}` },
      ]);
    }
    const localizedReview = await contactsCapabilities.actions["tag.change"].review!(
      { contactId: publicContactId, addTagIds: [publicTagId], removeTagIds: [] },
      { ...context, locale: "de-CH" },
    );
    expect(localizedReview.ok).toBe(true);
    if (localizedReview.ok) {
      assertCapabilityReview(localizedReview.data, {
        policy: { silent: "shared" },
        approval: "rememberable",
        locales: ["en", "de"],
        queries: [],
        validateQueryInput: () => false,
      });
      const review = CapabilityActionCallReviewSchema.parse(localizedReview.data);
      expect(review.locale).toBe("de");
      if (review.view?.blocks[0]?.kind === "Text") {
        expect(review.view.blocks[0].text).toContain("Kontakt: Ada Example");
        expect(review.view.blocks[0].text).toContain("Hinzufügen: Customer");
      }
    }
    for (const [index, result] of results.entries()) {
      expect(result.ok).toBeTrue();
      if (!result.ok) continue;
      const review = CapabilityActionReviewDataSchema.parse(result.data);
      expect(("sentence" in review ? review.scope : review.approvalScope)?.length).toBeGreaterThan(0);
      if ("sentence" in review)
        assertCapabilityReview(review, {
          policy: { silent: "shared" },
          approval: "rememberable",
          locales: ["en", "de"],
          queries: [],
          validateQueryInput: () => false,
        });
      const parsed = CapabilityActionReviewDataSchema.safeParse(result.data);
      if (!parsed.success) throw new Error(`Review ${index} is invalid: ${JSON.stringify(parsed.error.issues)}`);
    }
  });

  test("shared note reviews retain complete proposed text beyond the compact preview in both locales", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    const content = `${"Follow up. ".repeat(100)}Final detail.`;
    for (const locale of ["en", "de-CH"]) {
      const result = await contactsCapabilities.actions["note.create"].review!(
        { contactId: publicContactId, content },
        { ...context, locale },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      assertCapabilityReview(result.data, {
        policy: { silent: "shared" },
        approval: "rememberable",
        locales: ["en", "de"],
        queries: [],
        validateQueryInput: () => false,
      });
      const review = CapabilityActionCallReviewSchema.parse(result.data);
      expect(review.locale).toBe(locale === "en" ? "en" : "de");
      expect(review.scope).toBe(`contact:${publicContactId}`);
      expect(review.view?.blocks[0]?.kind).toBe("Text");
      if (review.view?.blocks[0]?.kind === "Text") expect(review.view.blocks[0].text).toContain(content);
    }
  });

  test("keeps tag changes explicit and closed", () => {
    expect(
      ContactTagChangeInputSchema.safeParse({
        contactId: "553cd2c2-6dd8-47c7-bd2d-f731e78bc7ef",
        unexpected: true,
      }).success,
    ).toBeFalse();
    expect(
      ContactTagChangeInputSchema.safeParse({
        contactId: "553cd2c2-6dd8-47c7-bd2d-f731e78bc7ef",
        addTagIds: [],
        removeTagIds: [],
      }).success,
    ).toBeFalse();
  });

  test("accepts only opaque v1 page cursors", () => {
    const cursor = Buffer.from(JSON.stringify({ v: 1, page: 4 }), "utf8").toString("base64url");
    expect(decodeContactCapabilityCursor(cursor)).toEqual({ ok: true, data: 4 });
    expect(decodeContactCapabilityCursor("not-a-cursor").ok).toBeFalse();
    const unsafe = Buffer.from(JSON.stringify({ v: 1, page: 1e308 }), "utf8").toString("base64url");
    expect(decodeContactCapabilityCursor(unsafe).ok).toBeFalse();
  });

  test("rejects legacy UUID selectors and does not resolve the former virtual book", async () => {
    expect(ContactListInputSchema.safeParse({ bookId }).success).toBeFalse();
    const result = await contactsCapabilities.queries["contact.list"].run(
      { bookId: "system", sort: "name", email: "all", phone: "all", favoritesOnly: false, limit: 25 },
      context,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  test("keeps contact suggestions useful for phone searches without exposing full records", () => {
    expect(
      ContactSuggestDataSchema.safeParse([
        {
          ref: { type: "contacts.contact", id: publicContactId },
          contactId: publicContactId,
          bookId: publicBookId,
          displayName: "Ada Example",
          companyName: "Example GmbH",
          jobTitle: null,
          emails: [{ label: "work", email: "ada@example.com" }],
          phones: [{ label: "mobile", phone: "+49 170 1234567" }],
          contactPointsTruncated: false,
          openHref: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}`,
          links: [
            {
              rel: "open",
              href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}`,
            },
          ],
          updatedAt: "2026-08-01T10:00:00.000Z",
        },
      ]).success,
    ).toBeTrue();
  });

  test("emits semantic contact links while preserving the v1 openHref contract", async () => {
    spyOn(contacts, "search").mockResolvedValue({
      items: [contact],
      page: 1,
      perPage: 8,
      total: 1,
      hasNext: false,
    });
    const suggested = await contactsCapabilities.queries["contact.suggest"].run({ query: "Ada", limit: 8 }, context);
    expect(suggested.ok).toBeTrue();
    if (!suggested.ok) return;
    expect(suggested.data.data[0]).toMatchObject({
      ref: { type: "contacts.contact", id: publicContactId },
      openHref: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}`,
      links: [{ rel: "open", href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}` }],
    });

    spyOn(contactsService.lookup, "resolveContactsByEmail").mockResolvedValue({
      ok: true,
      data: {
        items: [
          {
            contactId,
            bookId,
            bookName: "Contacts",
            displayName: "Ada Example",
            companyName: null,
            jobTitle: null,
            matchedEmails: ["ada@example.test"],
            emails: [{ label: "work", email: "ada@example.test" }],
            phones: [],
            contactPointsTruncated: false,
            updatedAt: timestamp,
          },
        ],
        matchedEmails: ["ada@example.test"],
        nextCursor: null,
      },
    });
    const resolved = await contactsCapabilities.queries["contact.resolve"].run({ emails: ["ada@example.test"], limit: 25 }, context);
    expect(resolved.ok).toBeTrue();
    if (!resolved.ok) return;
    expect(resolved.data.data.items[0]).toMatchObject({
      ref: { type: "contacts.contact", id: publicContactId },
      openHref: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}`,
      links: [{ rel: "open", href: `/app/contacts/${publicBookId}?contact=${publicContactId}&contactBook=${publicBookId}` }],
    });
  });

  test("tag, note, and favorite capabilities preserve access messages and stop before domain lists or writes", async () => {
    spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "get").mockResolvedValue(contact);
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(publicResources, "resolvePublicId").mockImplementation(async (table) => {
      if (table === "books") return bookId;
      if (table === "contacts") return contactId;
      return "66666666-6666-4666-8666-666666666666";
    });
    spyOn(domainTags, "get").mockResolvedValue({
      id: "66666666-6666-4666-8666-666666666666",
      bookId,
      name: "Customer",
      color: "#112233",
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    spyOn(notes, "get").mockResolvedValue({
      id: "66666666-6666-4666-8666-666666666666",
      contactId,
      authorUserId: userId,
      authorDisplayName: user.displayName,
      authorAvatarHash: null,
      content: "Note",
      createdAt: timestamp,
      updatedAt: timestamp,
      canEdit: false,
      canDelete: false,
    });
    const list = spyOn(domainTags, "listPage");
    const change = spyOn(domainTags, "changeAssignments");
    const favorite = spyOn(favorites, "set");
    spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
    const results = [
      await contactsCapabilities.queries["tag.read"].run({ id: publicTagId }, context),
      await contactsCapabilities.queries["note.read"].run({ id: "Note01" }, context),
      await contactsCapabilities.queries["tag.list"].run({ bookId: publicBookId, limit: 25 }, context),
      await contactsCapabilities.actions["favorite.set"].run({ contactId: publicContactId, favorite: true }, context),
    ];
    for (const result of results)
      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: "Read access to this address book is required" } });
    expect(
      await contactsCapabilities.actions["tag.change"].run(
        { contactId: publicContactId, addTagIds: [publicTagId], removeTagIds: [] },
        context,
      ),
    ).toMatchObject({ ok: false, error: { code: "FORBIDDEN", message: "Write access to this address book is required" } });
    expect(list).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(favorite).not.toHaveBeenCalled();
  });

  test("Cloud administrators use their grants for detail, list, suggestions, and search", async () => {
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    const permission = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
    const contactRead = await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, context);
    const bookRead = await contactsCapabilities.queries["book.read"].run({ id: publicBookId }, context);
    expect(contactRead.ok).toBeFalse();
    expect(bookRead.ok).toBeFalse();
    if (!contactRead.ok) expect(contactRead.error.code).toBe("FORBIDDEN");
    if (!bookRead.ok) expect(bookRead.error.code).toBe("FORBIDDEN");
    expect(permission).toHaveBeenCalledTimes(2);
    expect(permission).toHaveBeenLastCalledWith(
      { resources: [0, 1].map(() => ({ accessIds: expect.anything(), subject: context.accessSubject })) },
      expect.anything(),
    );

    const adminList = spyOn(books, "listAdmin");
    const listPage = spyOn(books, "listPage").mockResolvedValue({
      items: [],
      page: 1,
      perPage: 25,
      total: 0,
      hasNext: false,
    });
    const bookList = contactsCapabilities.queries["book.list"];
    expect((await bookList.run(bookList.input.parse({}), context)).ok).toBeTrue();
    expect(adminList).not.toHaveBeenCalled();
    expect(listPage).toHaveBeenCalledWith(expect.objectContaining({ subject: context.accessSubject, boundBookId: null }));

    const search = spyOn(contacts, "search").mockResolvedValue({
      items: [],
      page: 1,
      perPage: 20,
      total: 0,
      hasNext: false,
    });
    const preview = spyOn(contacts, "searchPreview").mockResolvedValue([]);
    expect((await contactsCapabilities.queries["contact.suggest"].run({ query: "Ada", limit: 20 }, context)).ok).toBeTrue();
    const result = await contactsCapabilities.queries["contact.search"].run({ query: "Ada", tags: [], limit: 20 }, context);
    expect(result).toEqual({ ok: true, data: { data: [] } });
    expect(search).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledTimes(1);
    for (const [options] of [...search.mock.calls, ...preview.mock.calls]) {
      expect(options.subject).toEqual(context.accessSubject);
      expect(options).not.toHaveProperty("bypassAccess");
    }
  });

  test("service-account detail checks delegate actor and subject; collections keep scope limits", async () => {
    const agentId = "77777777-7777-4777-8777-777777777777";
    const serviceAccountContext = (
      account: { id: string; kind: "agent" | "resource_bound"; resourceId: string | null },
      scopes: string[],
    ) => {
      const result = {
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: account.id,
            name: "Contacts service account",
            kind: account.kind,
            status: "active",
            delegatedUserId: null,
            appId: account.resourceId ? "contacts" : null,
            resourceType: account.resourceId ? "contact_book" : null,
            resourceId: account.resourceId,
            createdBy: null,
            createdAt: timestamp,
          },
          delegatedUser: null,
          scopes,
        },
        accessSubject: { type: "service_account", serviceAccountId: account.id },
        user: null,
        locale: "en",
        requestId: "req-test",
        origin: "app",
        signal: new AbortController().signal,
      } satisfies CapabilityExecutionContext;
      return {
        ...result,
        authority: { actor: result.actor, accessSubject: result.accessSubject, credentialKind: "api_key" as const, scopes },
      };
    };
    const agent = (scopes: string[]) => serviceAccountContext({ id: agentId, kind: "agent", resourceId: null }, scopes);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(contacts, "get").mockResolvedValue(contact);
    const permission = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["write"]);
    const listPage = spyOn(books, "listPage").mockResolvedValue({
      items: [{ ...book, permission: "write" }],
      page: 1,
      perPage: 25,
      total: 1,
      hasNext: false,
    });
    const search = spyOn(contacts, "searchPreview").mockResolvedValue([{ ...contact, id: publicContactId, bookId: publicBookId }]);
    const bookList = contactsCapabilities.queries["book.list"];
    const contactRead = contactsCapabilities.queries["contact.read"];

    const listed = await bookList.run(bookList.input.parse({}), agent(["read"]));
    expect(listed.ok).toBeTrue();
    expect(listPage).toHaveBeenLastCalledWith(
      expect.objectContaining({ subject: { type: "service_account", serviceAccountId: agentId }, boundBookId: null }),
    );
    // Scopes cap the grant: a read-only token reports read access on a write grant.
    if (listed.ok) expect(listed.data.data.map((item) => item.permission)).toEqual(["read"]);
    const reader = agent(["read"]);
    expect((await contactRead.run({ id: publicContactId }, reader)).ok).toBeTrue();
    expect(permission).toHaveBeenLastCalledWith(
      { resources: [0, 1].map(() => ({ accessIds: expect.anything(), subject: reader.accessSubject })) },
      expect.anything(),
    );
    const found = await contactsCapabilities.queries["contact.search"].run({ query: "Ada", tags: [], limit: 20 }, agent(["read"]));
    expect(found.ok && found.data.data.length).toBe(1);
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ boundBookId: null }));

    // Without a read scope nothing is reachable; without a grant the book is denied.
    expect((await bookList.run(bookList.input.parse({}), agent(["openid"]))).ok).toBeFalse();
    permission.mockResolvedValue(["none"]);
    expect((await contactRead.run({ id: publicContactId }, agent(["read"]))).ok).toBeFalse();

    const containers = contactsCapabilities.queries["book.containers"];
    listPage.mockClear();
    expect((await containers.run(containers.input.parse({}), agent(["openid"]))).ok).toBeFalse();
    expect(listPage).not.toHaveBeenCalled();
    const boundReader = serviceAccountContext({ id: agentId, kind: "resource_bound", resourceId: bookId }, ["read"]);
    expect((await containers.run(containers.input.parse({}), boundReader)).ok).toBeTrue();
    expect(listPage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        subject: boundReader.accessSubject,
        boundBookId: bookId,
        offset: 0,
        filter: { minimumPermission: "read" },
      }),
    );

    // Exact binding and detail scope caps are covered by api/book-permission.integration.test.ts.
    permission.mockResolvedValue(["admin"]);
    const bound = serviceAccountContext(
      { id: "88888888-8888-4888-8888-888888888888", kind: "resource_bound", resourceId: "99999999-9999-4999-8999-999999999999" },
      ["read"],
    );
    expect((await contactRead.run({ id: publicContactId }, bound)).ok).toBeFalse();
    expect(permission).toHaveBeenLastCalledWith({ resources: [] }, expect.anything());
  });

  test("keeps exact resolution bounded and rejects unrelated contact fields", () => {
    const value = { items: [], matchedEmails: ["ada@example.com"] };
    expect(ContactResolveDataSchema.safeParse(value).success).toBeTrue();
    expect(ContactResolveDataSchema.safeParse({ ...value, bankAccounts: [] }).success).toBeFalse();
  });

  test("compiles the declared capability manifest", () => {
    expect(() => compileCapabilityManifest("contacts", contactsCapabilities)).not.toThrow();
  });
});

test("implements every contact-directory function with the IDs consumers use by default", () => {
  const manifest = compileCapabilityManifest("contacts", contactsCapabilities);
  const issues = (name: keyof typeof contactDirectory, localId: string) => {
    const contract = contactDirectory[name];
    if (contract.kind === "query") {
      const operation = manifest.queries.find((entry) => entry.localId === localId);
      if (!operation) throw new Error(`Missing ${localId}`);
      return capabilityContractIssues(contract, { kind: "query", operation });
    }
    const operation = manifest.actions.find((entry) => entry.localId === localId);
    if (!operation) throw new Error(`Missing ${localId}`);
    return capabilityContractIssues(contract, { kind: "action", operation });
  };
  expect(issues("suggest", "contact.suggest")).toEqual([]);
  expect(issues("resolve", "contact.resolve")).toEqual([]);
  expect(issues("read", "contact.read")).toEqual([]);
  expect(issues("listWritableBooks", "book.list")).toEqual([]);
  expect(issues("create", "contact.create")).toEqual([]);
});

test("every declared Type has a reader open-link case or an explicit reason", async () => {
  const noteId = "77777777-7777-4777-8777-777777777777";
  const note = {
    id: noteId,
    contactId,
    content: "Context",
    authorUserId: userId,
    authorDisplayName: user.displayName,
    authorAvatarHash: null,
    canEdit: true,
    canDelete: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const tag = {
    id: "66666666-6666-4666-8666-666666666666",
    bookId,
    name: "Customer",
    color: "#112233",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  spyOn(publicResources, "resolvePublicId").mockImplementation(async (table, value) => {
    if (table === "books" && value === publicBookId) return bookId;
    if (table === "contacts" && value === publicContactId) return contactId;
    if (table === "tags" && value === publicTagId) return tag.id;
    if (table === "notes" && value === "Note01") return noteId;
    return null;
  });
  spyOn(publicResources, "projectNotes").mockImplementation(async (items) =>
    items.map((item) => ({ ...item, id: "Note01", contactId: publicContactId })),
  );
  spyOn(books, "get").mockResolvedValue(book);
  spyOn(contacts, "findBookId").mockResolvedValue(bookId);
  spyOn(contacts, "get").mockResolvedValue(contact);
  spyOn(domainTags, "get").mockResolvedValue(tag);
  spyOn(notes, "get").mockResolvedValue(note);
  const cases: Record<string, { reader: string; read: () => Promise<CapabilityInvocationResult<unknown>> }> = {
    book: { reader: "book.read", read: async () => contactsCapabilities.queries["book.read"].run({ id: publicBookId }, context) },
    contact: {
      reader: "contact.read",
      read: async () => contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, context),
    },
    tag: { reader: "tag.read", read: async () => contactsCapabilities.queries["tag.read"].run({ id: publicTagId }, context) },
    note: { reader: "note.read", read: async () => contactsCapabilities.queries["note.read"].run({ id: "Note01" }, context) },
  };
  expect(Object.keys(cases).sort()).toEqual(Object.keys(contactsCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(contactsCapabilities.types)) {
    const fixture = cases[typeId];
    if (!fixture) throw new Error(`Missing reader fixture for ${typeId}`);
    expect(fixture.reader).toBe(type.reader);
    const result = await fixture.read();
    if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
    assertResourceOpenLink(result.data);
  }
});

test("contact Actions bind their book and moving requires both explicit coordinates", () => {
  const manifest = compileCapabilityManifest("contacts", contactsCapabilities);
  for (const action of manifest.actions) {
    expect(action.target).toBe("book");
    expect(action.inputSchema.properties).not.toHaveProperty("bookId");
    expect(action.inputSchema.properties).not.toHaveProperty("targetBookId");
  }
  const move = manifest.actions.find((action) => action.localId === "contact.move")!;
  expect(move.refs).toEqual({ targetBookId: "book" });
  const input = { contactId: publicContactId, expectedUpdatedAt: timestamp };
  const target = { type: "contacts.book", id: publicBookId };
  const refs = { targetBookId: { type: "contacts.book", id: "Book02" } };
  expect(() => normalizeCapabilityCall("contacts", move, { input, target })).toThrow();
  expect(() => normalizeCapabilityCall("contacts", move, { input, refs })).toThrow();
  expect(capabilityCallFromTool("contacts", move, { ...input, book: publicBookId, targetBookId: "Book02" })).toEqual({
    capability: "contacts.contact.move",
    target,
    refs,
    input,
  });
  expect(ContactCreateInputSchema.safeParse({ bookId: publicBookId, label: "New" }).success).toBe(false);
});

test("contact mutations and reviews reject a contact outside the selected book", async () => {
  spyOn(publicResources, "resolveContactTarget").mockResolvedValue({
    contactId,
    bookId: "99999999-9999-4999-8999-999999999999",
    bookShortId: "Book02",
  });
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  const update = spyOn(contactsService.contact, "update");
  const input = { contactId: publicContactId, expectedUpdatedAt: timestamp, label: "Changed" };
  expect(await contactsCapabilities.actions["contact.update"].run(input, context)).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(await contactsCapabilities.actions["contact.update"].review!(input, context)).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND" },
  });
  expect(update).not.toHaveBeenCalled();
});

test("moving a contact needs write access to both the source and destination book", async () => {
  const destinationId = "99999999-9999-4999-8999-999999999999";
  const destination = { ...book, id: destinationId, name: "Destination" };
  spyOn(publicResources, "resolvePublicId").mockImplementation(async (table, value) => {
    if (table === "books") return value === publicBookId ? bookId : value === "Book02" ? destinationId : null;
    return table === "contacts" && value === publicContactId ? contactId : null;
  });
  spyOn(contacts, "findBookId").mockResolvedValue(bookId);
  spyOn(contacts, "get").mockResolvedValue(contact);
  spyOn(books, "get").mockImplementation(async ({ id }) => (id === bookId ? book : destination));
  const permission = spyOn(cloudAccess, "getEffectivePermissions");
  const move = spyOn(contacts, "move").mockResolvedValue({ ok: true, data: { ...contact, bookId: destinationId } });
  spyOn(audit, "recordResult").mockImplementation(async ({ result }) => result);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  const moveContext = { ...context, refs: { targetBookId: { type: "contacts.book", id: "Book02" } } };
  const input = { contactId: publicContactId, expectedUpdatedAt: timestamp };
  for (const deniedId of [bookId, destinationId]) {
    permission.mockResolvedValue(deniedId === bookId ? ["read", "read", "write", "write"] : ["write", "write", "read", "read"]);
    expect((await contactsCapabilities.actions["contact.move"].run(input, moveContext)).ok).toBe(false);
    expect((await contactsCapabilities.actions["contact.move"].review!(input, moveContext)).ok).toBe(false);
    expect(move).not.toHaveBeenCalled();
  }
  permission.mockResolvedValue(["write", "write", "write", "write"]);
  expect((await contactsCapabilities.actions["contact.move"].run(input, moveContext)).ok).toBe(true);
  expect(move).toHaveBeenCalledWith(expect.objectContaining({ sourceBookId: bookId, targetBookId: destinationId }));
});

test("contact creation's domain replay hash includes the selected book", async () => {
  const otherBookId = "99999999-9999-4999-8999-999999999999";
  spyOn(publicResources, "resolvePublicId").mockImplementation(async (table, value) =>
    table === "books" ? (value === publicBookId ? bookId : otherBookId) : null,
  );
  spyOn(contacts, "get").mockResolvedValue(contact);
  spyOn(books, "get").mockResolvedValue(book);
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async ({ result }) => result);
  const create = spyOn(contactsService.contact, "createIdempotent").mockResolvedValue({
    ok: true,
    data: { id: contactId, bookId, label: "Ada", replayed: false },
  });
  const input = { firstName: "Ada" };
  for (const id of [publicBookId, "Book02"]) {
    expect(
      (
        await contactsCapabilities.actions["contact.create"].run(input, {
          ...context,
          target: { type: "contacts.book", id },
          idempotencyKey: "same-key",
        })
      ).ok,
    ).toBe(true);
  }
  expect(create.mock.calls[0]?.[0].idempotencyKeyHash).toBe(create.mock.calls[1]?.[0].idempotencyKeyHash);
  expect(create.mock.calls[0]?.[0].requestHash).not.toBe(create.mock.calls[1]?.[0].requestHash);
});

for (const permission of ["admin", "write", "read", "none"] as const) {
  test(`book reader exposes checked ${permission} authority for target lookup`, async () => {
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue([permission]);
    const result = await contactsCapabilities.queries["book.read"].run({ id: publicBookId }, context);
    if (permission === "none") expect(result.ok).toBeFalse();
    else expect(result).toMatchObject({ ok: true, data: { data: { view: { title: book.name, permission } } } });
  });
}

for (const [locale, reachable, address, email, phone] of [
  ["en", "Reachable", "Address", "Email", "Phone"],
  ["de", "Erreichbar", "Adresse", "E-Mail", "Telefon"],
] as const) {
  test(`contact reader supplies a preview in ${locale} from the authorized contact only`, async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    const point = { id: "point", contactId, label: null, position: 0, createdAt: timestamp, updatedAt: timestamp };
    spyOn(contacts, "get").mockResolvedValue({
      ...contact,
      phones: [{ ...point, phone: "+49 123 456" }],
      addresses: [
        {
          ...point,
          recipientName: null,
          companyName: null,
          line1: "Hauptstraße 1",
          line2: null,
          postalCode: "12345",
          city: "Berlin",
          stateRegion: null,
          countryCode: "DE",
          location: null,
        },
      ],
    });
    const result = await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, { ...context, locale });
    if (!result.ok) throw new Error("Expected readable contact");
    const view = bindView(result.data.view, result.data.data);
    validateBlocks(view.blocks, "preview", { appId: "contacts", appPrefixes: ["/app/contacts"], envelope: result.data });
    expect(view.blocks).toEqual([
      {
        kind: "Detail",
        title: reachable,
        items: [
          { label: email, value: "ada@example.test" },
          { label: phone, value: "+49 123 456" },
        ],
      },
      { kind: "Detail", title: address, items: [{ label: address, value: "Hauptstraße 1\n12345 Berlin\nDE" }] },
    ]);
  });
}

describe("Contacts discussion provider", () => {
  test("compiles a compatible role and standard views without changing other Types", () => {
    const manifest = compileCapabilityManifest("contacts", contactsCapabilities);
    expect(manifest.discussions).toEqual({ item: "contact", containers: "book.containers" });
    expect(manifest.resourceTypes).toContainEqual({ type: "contact", container: "book", view: true });
    expect(typeViewIssues(manifest, "contact")).toEqual([]);
    expect(typeViewIssues(manifest, "book")).toEqual([]);
    expect(discussionsIssues(manifest)).toEqual([]);
  });

  for (const permission of ["read", "write", "admin"] as const) {
    for (const locale of ["en", "de"]) {
      test(`readers expose current book and ${permission} permission in ${locale}`, async () => {
        spyOn(contacts, "findBookId").mockResolvedValue(bookId);
        spyOn(books, "get").mockResolvedValue(book);
        spyOn(contacts, "get").mockResolvedValue(contact);
        const check = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue([permission]);
        const caller = { ...context, locale };
        const item = await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, caller);
        const container = await contactsCapabilities.queries["book.read"].run({ id: publicBookId }, caller);
        if (!item.ok || !container.ok) throw new Error("Reader failed");
        assertResourceView(item.data, { type: "contacts.book", id: publicBookId });
        assertResourceView(container.data);
        assertResourceOpenLink(item.data);
        assertResourceOpenLink(container.data);
        expect(item.data.data.view).toEqual({
          title: "Ada Example",
          permission,
          container: { ref: { type: "contacts.book", id: publicBookId }, title: book.name },
        });
        expect(container.data.data.view).toEqual({ title: book.name, permission });
        expect(
          check.mock.calls.every(
            ([config]) =>
              "resources" in config &&
              config.resources.every((resource) => JSON.stringify(resource.subject) === JSON.stringify(caller.accessSubject)),
          ),
        ).toBeTrue();
      });
    }
  }

  test("denied refs expose no contact, title or projected book", async () => {
    spyOn(contacts, "findBookId").mockResolvedValue(bookId);
    spyOn(books, "get").mockResolvedValue(book);
    spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
    const load = spyOn(contacts, "get");
    const project = spyOn(publicResources, "projectBooks");
    for (const result of [
      await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, context),
      await contactsCapabilities.queries["book.read"].run({ id: publicBookId }, context),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      expect(result).not.toHaveProperty("data");
    }
    expect(load).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
  });

  test("a moved contact authorizes its current book and never falls back to the old book", async () => {
    const targetBookId = "99999999-9999-4999-8999-999999999999";
    spyOn(publicResources, "resolveContactTarget").mockResolvedValue({ contactId, bookId: targetBookId, bookShortId: "Book02" });
    spyOn(books, "get").mockResolvedValue({ ...book, id: targetBookId });
    const check = spyOn(cloudAccess, "getEffectivePermissions").mockResolvedValue(["none"]);
    // A reader call by ref names no book; a target naming the old book is refused before any permission check.
    const { target: _oldBook, ...byRef } = context;
    const result = await contactsCapabilities.queries["contact.read"].run({ id: publicContactId }, byRef);
    expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(check).toHaveBeenCalledTimes(1);
    expect(
      check.mock.calls.every(
        ([config]) =>
          "resources" in config &&
          config.resources.every((resource) => JSON.stringify(resource.subject) === JSON.stringify(context.accessSubject)),
      ),
    ).toBeTrue();
  });

  test("container cursors continue by offset when page size changes and preserve caller authority", async () => {
    const list = spyOn(books, "listPage").mockImplementation(async (config) => ({
      items: [{ ...book, permission: "read" }],
      page: 1,
      perPage: config.pagination?.perPage ?? 50,
      total: 2,
      hasNext: config.offset === 0,
    }));
    const query = contactsCapabilities.queries["book.containers"];
    const first = await query.run(query.input.parse({ query: "Test", limit: 1 }), context);
    if (!first.ok) throw new Error("Container list failed");
    expect(query.data.safeParse(first.data.data).success).toBeTrue();
    expect(first.data.data.items).toEqual([{ ref: { type: "contacts.book", id: publicBookId }, title: book.name }]);
    const next = first.data.data.next;
    if (!next) throw new Error("Expected a continuation cursor");
    // A paginated Query's page mirrors its continuation cursor.
    expect(first.data.page).toEqual({ hasMore: true, nextCursor: next });
    assertDiscussionContainersPage(first.data);
    const last = await query.run(query.input.parse({ query: "Test", limit: 3, cursor: first.data.data.next }), context);
    expect(last).toMatchObject({ ok: true, data: { data: { next: null }, page: { hasMore: false } } });
    if (last.ok) assertDiscussionContainersPage(last.data);
    expect(list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        subject: context.accessSubject,
        actor: context.actor,
        accessSubject: context.accessSubject,
        boundBookId: null,
        offset: 1,
        pagination: { perPage: 3 },
        filter: { query: "Test", minimumPermission: "read" },
      }),
    );
  });

  test("rejects malformed cursors before any container lookup", async () => {
    const list = spyOn(books, "listPage");
    const query = contactsCapabilities.queries["book.containers"];
    for (const cursor of [
      "invalid",
      ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((offset) => Buffer.from(JSON.stringify({ v: 1, offset })).toString("base64url")),
    ]) {
      expect(await query.run(query.input.parse({ cursor }), context)).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
    }
    expect(list).not.toHaveBeenCalled();
  });
});
