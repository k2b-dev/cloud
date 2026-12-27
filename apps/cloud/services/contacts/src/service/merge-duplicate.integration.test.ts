import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import type { Result } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { createBookContext } from "../permissions.test-fixture";
import { type BookCaller, contactsService } from ".";
import type { Contact, CreateContactInput } from "./types";

// What a merge keeps, field by field. The dialog that asks which entry stays says exactly this in its words
// (`whatMergingDoesText`), so a change here has to change them too.
const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);
const marker = `merge-duplicate-${crypto.randomUUID()}`;
const bookId = crypto.randomUUID();
let accessId = "";
let userId = "";
let caller: BookCaller;
const unwrap = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

/** Every single value of a contact, once as the entry that stays has it and once as the other one has it. */
const ones = {
  label: ["Malin (Studio)", "M. Adler"],
  firstName: ["Malin", "M."],
  lastName: ["Adler", "Adler-Berg"],
  companyName: ["Fjord Studio", "Fjord"],
  department: ["Design", "Studio"],
  jobTitle: ["Art Director", "Designer"],
  vatId: ["DE000000001", "DE000000002"],
  birthday: ["1991-04-16", "1991-04-17"],
  salutation: ["Frau", "Dr."],
  pronouns: ["sie", "sie/ihr"],
  preferredLanguage: ["de", "en"],
  source: ["Messe", "Import"],
  memo: ["Vormittags erreichbar", "Muster schicken"],
} as const satisfies Partial<Record<keyof CreateContactInput, readonly [string, string]>>;
const names = Object.keys(ones) as (keyof typeof ones)[];
const singles = (index: 0 | 1): Partial<Record<keyof typeof ones, string>> =>
  Object.fromEntries(names.map((name) => [name, ones[name][index]]));
const singlesOf = (contact: Contact) => Object.fromEntries(names.map((name) => [name, contact[name]]));

suite("Merging two contacts", () => {
  beforeAll(async () => {
    userId = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, admin)
      VALUES (${userId}::uuid, ${marker}, 'local', 'user', 'Writer', false)`;
    const user = await accounts.users.get({ id: userId });
    if (!user) throw new Error("Missing fixture user");
    caller = { actor: { kind: "user", user }, accessSubject: { type: "user", userId } };
    await sql`INSERT INTO contacts.books (id, short_id, name) VALUES (${bookId}::uuid, ${newShortId()}, ${marker})`;
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access (user_id, permission)
      VALUES (${userId}::uuid, 'write'::auth.permission_level) RETURNING id`;
    accessId = row!.id;
    await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${accessId}::uuid)`;
  });
  afterAll(async () => {
    await sql`DELETE FROM events.outbox WHERE app_id = 'contacts' AND ordering_key = ${bookId}`;
    await sql`DELETE FROM contacts.contact_favorites WHERE book_id = ${bookId}`;
    await sql`DELETE FROM contacts.books WHERE id = ${bookId}::uuid`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    await sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
  });

  const access = async () => ({ permissions: await createBookContext({ ...caller, bookId }), ...caller, bookId });
  const create = async (data: CreateContactInput) => unwrap(await contactsService.contact.create({ ...(await access()), data }));
  const get = async (id: string) => unwrap(await contactsService.contact.get({ ...(await access()), id }));
  const merge = async (keep: Contact, remove: Contact) =>
    contactsService.contact.duplicates.merge({
      ...(await access()),
      keepId: keep.id,
      removeId: remove.id,
      keepUpdatedAt: keep.updatedAt,
      removeUpdatedAt: remove.updatedAt,
    });

  test("where both say something the entry that stays keeps its own, whichever of the two it is", async () => {
    for (const [stays, goes] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const keep = await create(singles(stays));
      const remove = await create(singles(goes));
      const merged = unwrap(await merge(keep, remove));
      expect(merged.id).toBe(keep.id);
      expect(singlesOf(merged)).toEqual(singles(stays));
      expect(await get(remove.id)).toBeNull();
    }
  });

  test("what the entry that stays lacks comes from the other one, in every field", async () => {
    const keep = await create({ firstName: "Malin" });
    const remove = await create({ ...singles(1), firstName: "M." });
    const merged = unwrap(await merge(keep, remove));
    // every entry has a source from the start, so it is never missing
    expect(singlesOf(merged)).toEqual({ ...singles(1), firstName: "Malin", source: "manual" });
  });

  test("addresses, numbers, tags, comments, members and favorites of both are there afterwards, and nothing twice", async () => {
    const tag = async (name: string) =>
      unwrap(await contactsService.tag.create({ ...(await access()), data: { name, color: "#2f9980" } })).id;
    const [customer, press] = [await tag("Kunden"), await tag("Presse")];
    const address = { line1: "Fleetstraße 18", postalCode: "20457", city: "Hamburg", countryCode: "DE" };
    const bank = { iban: "DE02120300000000202051", accountHolderName: "Fjord Studio" };
    const keep = await create({
      firstName: "Malin",
      emails: [{ email: "malin@fjordstudio.example" }],
      phones: [{ phone: "+49 30 23125 000" }],
      websites: [{ url: "https://fjordstudio.example" }],
      addresses: [address],
      bankAccounts: [bank],
      tagIds: [customer],
    });
    const remove = await create({
      firstName: "M.",
      emails: [{ email: "Malin@fjordstudio.example" }, { email: "adler@fjordstudio.example" }],
      phones: [{ phone: "+49 (30) 23125-000" }, { phone: "+49 170 5550142" }],
      websites: [{ url: "https://fjordstudio.example" }, { url: "https://malin.example" }],
      addresses: [address, { ...address, line1: "Speicherweg 4" }],
      bankAccounts: [bank, { ...bank, iban: "DE89370400440532013000" }],
      tagIds: [customer, press],
    });
    const member = await create({ firstName: "Jonas", parentContactId: remove.id });
    for (const [contact, content] of [
      [keep, "Ruft zurück"],
      [remove, "Will Muster"],
    ] as const)
      unwrap(await contactsService.contact.notes.create({ ...(await access()), contactId: contact.id, data: { content } }));
    unwrap(await contactsService.favorite.set({ ...(await access()), contactId: remove.id, favorite: true }));
    const [before, other] = [(await get(keep.id))!, (await get(remove.id))!];

    const merged = unwrap(await merge(before, other));
    expect(merged.emails.map((entry) => entry.email)).toEqual(["malin@fjordstudio.example", "adler@fjordstudio.example"]);
    expect(merged.phones.map((entry) => entry.phone)).toEqual(["+49 30 23125 000", "+49 170 5550142"]);
    expect(merged.websites.map((entry) => entry.url)).toEqual(["https://fjordstudio.example", "https://malin.example"]);
    expect(merged.addresses.map((entry) => entry.line1)).toEqual(["Fleetstraße 18", "Speicherweg 4"]);
    expect(merged.bankAccounts.map((entry) => entry.iban)).toEqual(["DE02120300000000202051", "DE89370400440532013000"]);
    expect(merged.tags.map((entry) => entry.id).sort()).toEqual([customer, press].sort());
    const comments = unwrap(await contactsService.contact.notes.list({ ...(await access()), contactId: keep.id }));
    expect(comments.map((entry) => entry.content).sort()).toEqual(["Ruft zurück", "Will Muster"]);
    expect((await get(member.id))?.parentContactId).toBe(keep.id);
    expect<unknown>(unwrap(await contactsService.favorite.has({ ...(await access()), contactId: keep.id }))).toBe(true);
  });

  test("an entry that changed since the person looked is not merged", async () => {
    const keep = await create({ firstName: "Malin" });
    const remove = await create({ firstName: "M." });
    unwrap(await contactsService.contact.update({ ...(await access()), id: remove.id, data: { jobTitle: "Designer" } }));
    const changed = (await get(remove.id))!;
    expect(await merge(keep, { ...remove, updatedAt: "2026-01-01T00:00:00.000Z" })).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
    expect((await get(remove.id))?.jobTitle).toBe("Designer");
    expect(unwrap(await merge(keep, changed)).jobTitle).toBe("Designer");
  });
});
