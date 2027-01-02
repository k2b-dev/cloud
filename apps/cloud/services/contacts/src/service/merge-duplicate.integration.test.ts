import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts } from "@k2b/cloud/services";
import type { Result } from "@k2b/stdlib";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { callerOf, createBookContext } from "../permissions.test-fixture";
import { type BookCaller, contactsService } from ".";
import type {
  Contact,
  ContactAddressInput,
  ContactBankAccountInput,
  ContactEmailInput,
  ContactPhoneInput,
  ContactWebsiteInput,
  CreateContactInput,
} from "./types";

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
} as const satisfies Record<Exclude<keyof CreateContactInput, NotSingle>, readonly [string, string]>;
const names = Object.keys(ones) as (keyof typeof ones)[];
const singles = (index: 0 | 1): Partial<Record<keyof typeof ones, string>> =>
  Object.fromEntries(names.map((name) => [name, ones[name][index]]));
const singlesOf = (contact: Contact) => Object.fromEntries(names.map((name) => [name, contact[name]]));

/** Every value of a contact that is no single one of its own: lists, tags, the parent and the photo have tests of their own. */
type NotSingle = "emails" | "phones" | "addresses" | "websites" | "bankAccounts" | "tagIds" | "parentContactId" | "photo";

const found = (lat: number): NonNullable<ContactAddressInput["location"]> => ({
  point: { lat, lon: 9.99 },
  provenance: {
    provider: "geoapify",
    attribution: { text: "Geoapify · OpenStreetMap", links: ["https://www.geoapify.com/", "https://www.openstreetmap.org/copyright"] },
    computedAt: "2026-10-01T10:00:00.000Z",
  },
});

type Entry<T, What extends keyof T> = {
  what: Required<Pick<T, What>>;
  details: readonly [Required<Omit<T, What>>, Required<Omit<T, What>>];
};

/**
 * One entry of every list with everything it can hold, once as the contact that stays has it and once as the other one.
 * `what` says which entry it is and is the same in both. `Required` makes the type check fail for a new detail that is
 * missing here, and with it here the tests below fail until the merge knows it.
 */
const entries = {
  emails: {
    what: { email: "malin@fjordstudio.example" },
    details: [{ label: "Büro" }, { label: "Privat" }],
  },
  phones: {
    what: { phone: "+49 30 23125 000" },
    details: [{ label: "Zentrale" }, { label: "Durchwahl" }],
  },
  websites: {
    what: { url: "https://fjordstudio.example" },
    details: [{ label: "Studio" }, { label: "Portfolio" }],
  },
  addresses: {
    what: { line1: "Fleetstraße 18", line2: "Hof 2", postalCode: "20457", city: "Hamburg", countryCode: "DE" },
    details: [
      { label: "Studio", recipientName: "Malin Adler", companyName: "Fjord Studio", stateRegion: "Hamburg", location: found(53.55) },
      { label: "Lieferung", recipientName: "M. Adler", companyName: "Fjord", stateRegion: "HH", location: found(53.56) },
    ],
  },
  bankAccounts: {
    // every account names its holder, so neither ever lacks it
    what: { iban: "DE02120300000000202051", accountHolderName: "Fjord Studio" },
    details: [
      { label: "Geschäft", bic: "BYLADEM1001", bankName: "Musterbank", note: "Rechnungen" },
      { label: "Privat", bic: "BYLADEM1002", bankName: "Beispielbank", note: "Nur Spesen" },
    ],
  },
} as const satisfies {
  emails: Entry<ContactEmailInput, "email">;
  phones: Entry<ContactPhoneInput, "phone">;
  websites: Entry<ContactWebsiteInput, "url">;
  addresses: Entry<ContactAddressInput, "line1" | "line2" | "postalCode" | "city" | "countryCode">;
  bankAccounts: Entry<ContactBankAccountInput, "iban" | "accountHolderName">;
};
const lists = Object.keys(entries) as (keyof typeof entries)[];
/** The lists of a contact, each with its one entry: with the details of one of the two, or without any. */
const listsWith = (details: 0 | 1 | undefined): CreateContactInput =>
  Object.fromEntries(
    lists.map((list) => [list, [{ ...entries[list].what, ...(details === undefined ? {} : entries[list].details[details]) }]]),
  );
/** What the tests compare of a contact's lists: every value named above; a found point stands as it was given. */
const listsOf = (contact: Contact) =>
  Object.fromEntries(
    lists.map((list) => [
      list,
      contact[list].map((entry) =>
        Object.fromEntries(
          [...Object.keys(entries[list].what), ...Object.keys(entries[list].details[0])].map((name) => {
            const value: unknown = Reflect.get(entry, name);
            if (name !== "location" || !value) return [name, value];
            const { point, provenance } = value as Extract<NonNullable<Contact["addresses"][number]["location"]>, { status: "found" }>;
            return [name, { point, provenance }];
          }),
        ),
      ),
    ]),
  );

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
      unwrap(
        await contactsService.contact.notes.create({
          ...(await access()),
          caller: callerOf(caller),
          contactId: contact.id,
          data: { content },
        }),
      );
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

  test("where both have the same address, number, website or account, the entry that stays gets the details it lacks", async () => {
    const [bare, first, second] = [listsWith(undefined), listsWith(0), listsWith(1)];
    for (const [stays, goes, result] of [
      // what the other one knows is not lost, and what the entry that stays knows is not either
      [bare, second, second],
      [first, bare, first],
      // both have it: its own stays, whichever of the two it is
      [first, second, first],
      [second, first, second],
    ] as const) {
      const keep = await create({ firstName: "Malin", ...stays });
      const remove = await create({ firstName: "M.", ...goes });
      expect<unknown>(listsOf(unwrap(await merge(keep, remove)))).toEqual(result);
    }
  });

  test("a part of the details on each side makes one whole entry", async () => {
    const { what, details } = entries.bankAccounts;
    const keep = await create({ firstName: "Malin", bankAccounts: [{ ...what, bic: details[0].bic, note: "" }] });
    const remove = await create({ firstName: "M.", bankAccounts: [{ ...what, ...details[1], accountHolderName: "M. Adler" }] });
    expect(unwrap(await merge(keep, remove)).bankAccounts).toMatchObject([{ ...what, ...details[1], bic: details[0].bic }]);
  });

  /** Every detail of every entry as "list what detail=value": what a merge must still have afterwards. */
  const detailsOf = (contact: Contact) =>
    lists.flatMap((list) =>
      contact[list].flatMap((entry) =>
        Object.keys(entries[list].details[0])
          .filter((name) => name !== "location")
          .concat(list === "bankAccounts" ? ["accountHolderName"] : [])
          .flatMap((name) => {
            const value: unknown = Reflect.get(entry, name);
            return value ? [`${list} ${Reflect.get(entry, identity[list])} ${name}=${value}`] : [];
          }),
      ),
    );
  const identity = { emails: "email", phones: "phone", websites: "url", addresses: "line1", bankAccounts: "iban" } as const;

  test("two equal entries of one contact with different details stay two, whichever contact has them", async () => {
    const twice: CreateContactInput = {
      emails: [
        { ...entries.emails.what, label: "Büro" },
        { ...entries.emails.what, label: "Rechnungen" },
      ],
      phones: [
        { ...entries.phones.what, label: "Büro" },
        { ...entries.phones.what, label: "Fax" },
      ],
      websites: [
        { ...entries.websites.what, label: "Studio" },
        { ...entries.websites.what, label: "Portfolio" },
      ],
      addresses: [
        { ...entries.addresses.what, recipientName: "Buchhaltung" },
        { ...entries.addresses.what, recipientName: "Lager" },
      ],
      bankAccounts: [
        { ...entries.bankAccounts.what, note: "Miete" },
        { ...entries.bankAccounts.what, accountHolderName: "Malin Adler", note: "Spesen" },
      ],
    };
    const other: CreateContactInput = { firstName: "M.", jobTitle: "Designer" };
    for (const [stays, goes] of [
      [twice, other],
      [other, twice],
      // both have the same two
      [twice, twice],
    ] as const) {
      const [keep, remove] = [await create({ firstName: "Malin", ...stays }), await create({ firstName: "M.", ...goes })];
      const merged = unwrap(await merge(keep, remove));
      for (const list of lists) expect<unknown>(merged[list]).toMatchObject(twice[list]!);
      for (const list of lists) expect(merged[list]).toHaveLength(2);
    }
  });

  test("of several equal entries the one that says nothing different gets the details", async () => {
    const { what } = entries.bankAccounts;
    const keep = await create({
      firstName: "Malin",
      bankAccounts: [
        { ...what, note: "Miete" },
        { ...what, note: "Spesen" },
      ],
    });
    const remove = await create({ firstName: "M.", bankAccounts: [{ ...what, note: "Spesen", bic: "BYLADEM1001" }] });
    expect(unwrap(await merge(keep, remove)).bankAccounts).toMatchObject([
      { note: "Miete", bic: null },
      { note: "Spesen", bic: "BYLADEM1001" },
    ]);
  });

  test("two entries of the contact that goes do not lose a detail to each other in an entry that has neither", async () => {
    const { what } = entries.addresses;
    const keep = await create({ firstName: "Malin", addresses: [what] });
    const remove = await create({
      firstName: "M.",
      addresses: [
        { ...what, recipientName: "Buchhaltung" },
        { ...what, recipientName: "Lager" },
      ],
    });
    const { addresses } = unwrap(await merge(keep, remove));
    expect(addresses.map((address) => address.recipientName)).toEqual(["Buchhaltung", "Lager"]);
  });

  test("two entries are the same only where their writing says nothing different, whichever contact stays", async () => {
    const written = {
      phones: (phone: string) => ({ phone }),
      websites: (url: string) => ({ url }),
      emails: (email: string) => ({ email }),
      addresses: (line1: string) => ({ ...entries.addresses.what, line1 }),
    };
    const cases: [keyof typeof written, string, string, "both" | "one"][] = [
      ["phones", "0800 FLOWERS", "0800 TAXI", "both"],
      ["phones", "Durchwahl im Büro", "Intern: Pforte", "both"],
      ["phones", "+49 30 123456", "+49 30 123456 (nur morgens)", "both"],
      ["phones", "+49 30 123456#12", "+49 30 123456*12", "both"],
      ["phones", "+49 30 123456", "+49 (30) 12-34/56", "one"],
      ["phones", "+49 30 123.456", "+49 [30] 123–456", "one"],
      ["phones", "0800 FLOWERS", "0800-Flowers", "one"],
      ["websites", "https://fjord.example/s/aB3", "https://fjord.example/s/Ab3", "both"],
      ["websites", "https://fjord.example?id=aB", "https://fjord.example?id=Ab", "both"],
      ["websites", "https://Fjord.example/s/aB3", "HTTPS://fjord.example/s/aB3", "one"],
      ["websites", "Fjord.example", "fjord.example", "one"],
      ["emails", "malin+messe@fjord.example", "malin@fjord.example", "both"],
      ["emails", "Malin@Fjord.example", "malin@fjord.example", "one"],
      ["addresses", "Fleetstraße 18", "Fleetstraße 18 (Rückseite)", "both"],
      ["addresses", "Fleetstraße 18", "FLEETSTRASSE 18", "both"],
      ["addresses", "Fleetstraße 18", " fleetstraße 18", "one"],
    ];
    for (const [list, one, other, result] of cases)
      for (const [stays, goes] of [
        [one, other],
        [other, one],
      ] as const) {
        const keep = await create({ firstName: "Malin", [list]: [{ ...written[list](stays), label: "Büro" }] });
        const remove = await create({ firstName: "M.", [list]: [{ ...written[list](goes), label: "Zentrale" }] });
        const merged = unwrap(await merge(keep, remove));
        const after = merged[list].map((entry) => [Reflect.get(entry, identity[list]), entry.label]);
        const before = [...keep[list], ...remove[list]].map((entry) => [Reflect.get(entry, identity[list]), entry.label]);
        expect(after).toEqual(result === "both" ? before : before.slice(0, 1));
      }
  });

  test("in random merges the only details that go are those where the entry that stays has its own", async () => {
    // the same numbers on every run
    let seed = 7005;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    // each says something different from the entry above and from the others
    const variants: Record<(typeof lists)[number], string[]> = {
      emails: ["adler@fjordstudio.example"],
      phones: ["+49 30 23125 000 (nur morgens)", "0800 FLOWERS", "0800 TAXI", "Durchwahl im Büro", "Intern: Pforte"],
      websites: ["https://fjordstudio.example/s/aB", "https://fjordstudio.example/s/Ab"],
      addresses: ["Fleetstraße 180"],
      bankAccounts: [entries.bankAccounts.what.iban],
    };
    const some = (list: (typeof lists)[number]) =>
      Array.from({ length: random(4) }, () => ({
        ...entries[list].what,
        ...(random(3) === 0 ? { [identity[list]]: variants[list][random(variants[list].length)]! } : {}),
        ...Object.fromEntries(
          Object.keys(entries[list].details[0])
            .filter((name) => name !== "location" && random(2) === 0)
            .map((name) => [name, `${name} ${random(3)}`]),
        ),
      }));
    // a bank account takes only a real number, so its entries are all of one
    const contact = (): CreateContactInput =>
      Object.fromEntries(
        lists.map((list) => [list, some(list).map((entry) => (list === "bankAccounts" ? { ...entry, iban: IBAN } : entry))]),
      );
    const IBAN = entries.bankAccounts.what.iban;
    let compared = 0;
    for (let round = 0; round < 60; round += 1) {
      const [keep, remove] = [await create({ firstName: "Malin", ...contact() }), await create({ firstName: "M.", ...contact() })];
      const merged = unwrap(await merge(keep, remove));
      const [own, others, after] = [detailsOf(keep), detailsOf(remove), detailsOf(merged)];
      // nothing of the entry that stays goes, not even once of twice
      for (const detail of new Set(own))
        expect(after.filter((entry) => entry === detail).length).toBeGreaterThanOrEqual(own.filter((entry) => entry === detail).length);
      // and what goes of the other one was said differently by the entry that stays
      const subject = (detail: string) => detail.slice(0, detail.indexOf("="));
      const gone = others.filter((detail) => !after.includes(detail));
      for (const detail of gone) expect(own.map(subject)).toContain(subject(detail));
      // no number, website or address itself goes
      for (const list of lists) {
        const named = (contact: Contact) => contact[list].map((entry): unknown => Reflect.get(entry, identity[list]));
        expect(named(merged)).toEqual(expect.arrayContaining([...named(keep), ...named(remove)]));
      }
      compared += own.length + others.length;
    }
    expect(compared).toBeGreaterThan(1000);
  });

  test("the point of an address in another state is not taken over", async () => {
    const { what, details } = entries.addresses;
    const keep = await create({ firstName: "Malin", addresses: [{ ...what, stateRegion: "Hamburg" }] });
    const remove = await create({ firstName: "M.", addresses: [{ ...what, ...details[1] }] });
    const [address] = unwrap(await merge(keep, remove)).addresses;
    expect(address).toMatchObject({ label: "Lieferung", stateRegion: "Hamburg" });
    expect(address!.location?.status).not.toBe("found");
  });

  // The dialog tells a merge whose answer got lost from an entry that somebody else deleted by these two dates.
  test("the entry that stays has the date of the list until a merge changes it, also when the other one is deleted", async () => {
    const email = { email: `${crypto.randomUUID()}@fjordstudio.example` };
    const listed = async (id: string) => {
      const list = unwrap(await contactsService.contact.duplicates.list({ ...(await access()), limit: 100 }));
      const pair = list.find((match) => match.first.id === id || match.second.id === id)!;
      return pair.first.id === id ? pair.first : pair.second;
    };
    const keep = await create({ firstName: "Malin", emails: [email] });
    const removed = await create({ firstName: "M.", emails: [email] });
    const before = (await listed(keep.id)).updatedAt;
    unwrap(await contactsService.contact.remove({ ...(await access()), id: removed.id }));
    expect((await get(keep.id))?.updatedAt).toBe(before);
    const other = await create({ firstName: "M.", emails: [email] });
    expect((await listed(keep.id)).updatedAt).toBe(before);
    unwrap(await merge(keep, other));
    expect(Date.parse((await get(keep.id))!.updatedAt)).toBeGreaterThan(Date.parse(before));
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
