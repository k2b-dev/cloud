import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { type CapabilityActionCallReview, CapabilityActionCallReviewSchema, type CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { createAccess, createPermissionContext, type PermissionLevel, type Principal, type RequestAuthority } from "@k2b/cloud/server";
import { accounts, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { contactsCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { contactBook } from "../permissions";

const suite = suiteFor("database", "nats", "valkey");
setDefaultTimeout(30_000);

type Grants = [Principal, PermissionLevel][];
type Book = { id: string; shortId: string };

suite("who gains and who loses access when a contact moves", () => {
  const userIds: string[] = [];
  const groupIds: string[] = [];
  const accountIds: string[] = [];
  const bookIds: string[] = [];

  const person = async (name: string): Promise<Principal & { type: "user" }> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`readers-${crypto.randomUUID()}`}, 'local', 'user', ${name}) RETURNING id`;
    userIds.push(row!.id);
    return { type: "user", userId: row!.id };
  };
  const group = async (name: string, members: { people?: string[]; groups?: string[] } = {}): Promise<Principal & { type: "group" }> => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${`readers-${crypto.randomUUID()}`}, ${name}, 'local') RETURNING id`;
    groupIds.push(row!.id);
    for (const id of members.people ?? [])
      await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${id}::uuid, ${row!.id}::uuid)`;
    for (const id of members.groups ?? [])
      await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${row!.id}::uuid, ${id}::uuid)`;
    return { type: "group", groupId: row!.id };
  };
  const share = async (bookId: string, grants: Grants) => {
    for (const [principal, permission] of grants) {
      const access = await createAccess({ principal, permission });
      if (!access.ok) throw new Error(access.error.message);
      await sql`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${bookId}::uuid, ${access.data.id}::uuid)`;
    }
  };
  const book = async (grants: Grants): Promise<Book> => {
    const shortId = newShortId();
    const [row] = await sql<{ id: string }[]>`INSERT INTO contacts.books (short_id, name) VALUES (${shortId}, 'Suppliers') RETURNING id`;
    bookIds.push(row!.id);
    await share(row!.id, grants);
    return { id: row!.id, shortId };
  };

  /** An API key of a book, without an entry there, and what signs in with it. */
  const keyOf = async (bookId: string) => {
    const account = await serviceAccounts.createResourceBound({
      name: "Key without an entry",
      appId: "contacts",
      resourceType: "book",
      resourceId: bookId,
    });
    if (!account.ok) throw new Error(account.error.message);
    accountIds.push(account.data.id);
    const actor = await accounts.users.get({ id: mia.userId });
    if (!actor) throw new Error("Missing fixture user");
    const key = await serviceAccountCredentials.createResourceApiToken({
      serviceAccountId: account.data.id,
      actor,
      name: "Export",
      scopes: ["write"],
    });
    if (!key.ok) throw new Error(key.error.message);
    const principal: Principal = { type: "service_account", serviceAccountId: account.data.id };
    return {
      principal,
      revoke: () => serviceAccountCredentials.revoke({ credentialId: key.data.credential.id, actor }),
      signIn: async (): Promise<RequestAuthority | null> => {
        const signedIn = await serviceAccountCredentials.authenticateApiToken(key.data.token);
        if (!signedIn) return null;
        const { serviceAccount, delegatedUser, credential } = signedIn;
        const scopes = credential.scopes ?? [];
        return {
          actor: { kind: "service_account", serviceAccount, delegatedUser, scopes, credentialId: credential.id },
          accessSubject: principal,
          credentialKind: "api_key",
          scopes,
        };
      },
    };
  };

  let mia: Principal & { type: "user" };
  let anna: Principal & { type: "user" };
  let ben: Principal & { type: "user" };
  beforeAll(async () => {
    [mia, anna, ben] = [await person("Mia Muster"), await person("Anna Example"), await person("Ben Example")];
  });
  afterAll(async () => {
    const access = await sql<
      { access_id: string }[]
    >`DELETE FROM contacts.book_access WHERE book_id = ANY(${sql.array(bookIds, "UUID")}) RETURNING access_id`;
    await sql`DELETE FROM contacts.books WHERE id = ANY(${sql.array(bookIds, "UUID")})`;
    const accessIds = access.map(({ access_id }) => access_id);
    await sql`DELETE FROM auth.access WHERE id = ANY(${sql.array(accessIds, "UUID")})`;
    await sql`DELETE FROM auth.groups WHERE id = ANY(${sql.array(groupIds, "UUID")})`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ANY(${sql.array(accountIds, "UUID")})`;
    await sql`DELETE FROM auth.users WHERE id = ANY(${sql.array(userIds, "UUID")})`;
  });

  /** The question before a contact moves from one book to the other. */
  const question = async (from: Book, to: Book, locale = "en"): Promise<CapabilityActionCallReview> => {
    const [contact] = await sql<{ short_id: string; updated_at: Date }[]>`INSERT INTO contacts.contacts (short_id, book_id, label)
      VALUES (${newShortId()}, ${from.id}::uuid, 'Nora Beispiel') RETURNING short_id, updated_at`;
    const user = await accounts.users.get({ id: mia.userId });
    if (!user) throw new Error("Missing fixture user");
    const actor = { kind: "user" as const, user };
    const context: CapabilityExecutionContext = {
      authority: { actor, accessSubject: mia, credentialKind: "session", scopes: [] },
      actor,
      accessSubject: mia,
      user,
      locale,
      requestId: crypto.randomUUID(),
      target: { type: "contacts.book", id: from.shortId },
      refs: { targetBookId: { type: "contacts.book", id: to.shortId } },
      origin: "assistant",
      signal: new AbortController().signal,
    };
    const review = await contactsCapabilities.actions["contact.move"].review(
      { contactId: contact!.short_id, expectedUpdatedAt: contact!.updated_at.toISOString() },
      context,
    );
    if (!review.ok) throw new Error(review.error.message);
    return CapabilityActionCallReviewSchema.parse(review.data);
  };
  /** What it says about access, with the names in place. The last sentence is always about tags and links. */
  const says = ({ consequences = [] }: CapabilityActionCallReview) =>
    consequences.slice(0, -1).map(({ text, slots }) => {
      const people = slots?.people;
      if (people?.kind !== "person") return text;
      return text.replace("{people}", `${people.people.map(({ name }) => name).join(", ")} (${people.total})`);
    });

  test("names who gains and who loses access, in the language of the person", async () => {
    const from = await book([
      [mia, "admin"],
      [anna, "read"],
    ]);
    const to = await book([
      [mia, "admin"],
      [ben, "write"],
    ]);
    const english = await question(from, to);
    expect(english.ask).toBe("changes_access");
    expect(says(english)).toEqual([
      "Newly shared with: Ben Example (1).",
      "No longer shared with: Anna Example (1).",
      expect.stringMatching(/^After the move, the contact is shared with: .*Ben Example.* \(2\)\.$/),
    ]);
    const german = await question(from, to, "de-DE");
    expect(german.locale).toBe("de");
    expect(says(german)).toEqual([
      "Neu geteilt mit: Ben Example (1).",
      "Nicht mehr geteilt mit: Anna Example (1).",
      expect.stringMatching(/^Nach dem Verschieben ist der Kontakt geteilt mit: .*Ben Example.* \(2\)\.$/),
    ]);
  });

  test("says nothing about access when both books have the same readers", async () => {
    const from = await book([
      [mia, "admin"],
      [anna, "write"],
    ]);
    // Whoever manages a book does no more with a contact than whoever edits it.
    const to = await book([
      [mia, "write"],
      [anna, "admin"],
    ]);
    const review = await question(from, to);
    expect(review.ask).toBeUndefined();
    expect(says(review)).toEqual([]);
  });

  test("other rights are a change of access too", async () => {
    const from = await book([
      [mia, "admin"],
      [anna, "read"],
    ]);
    const to = await book([
      [mia, "admin"],
      [anna, "write"],
    ]);
    const review = await question(from, to);
    expect(review.ask).toBe("changes_access");
    expect(says(review)).toEqual(["Still shared, but with other rights: Anna Example (1)."]);
  });

  test("counts all of them, so that Cloud can say how many more than three there are", async () => {
    const people = [await person("Cleo Example"), await person("Dana Example"), await person("Emil Example"), ben];
    const from = await book([[mia, "admin"]]);
    const to = await book([[mia, "admin"], ...people.map((one): Grants[number] => [one, "read"])]);
    const review = await question(from, to);
    expect(review.consequences?.[0]?.slots?.people).toMatchObject({ kind: "person", total: 4 });
  });

  test("somebody who keeps access through a group is not named as losing it, but Cloud asks", async () => {
    const inner = await group("Buyers", { people: [anna.userId] });
    const outer = await group("Office", { groups: [inner.groupId] });
    const from = await book([
      [mia, "admin"],
      [anna, "read"],
      [inner, "read"],
    ]);
    const to = await book([
      [mia, "admin"],
      [outer, "read"],
    ]);
    const review = await question(from, to);
    expect(review.ask).toBe("changes_access");
    expect(says(review)).toEqual(["Newly shared with: group Office (1)."]);
  });

  describe("whoever keeps access is not told to lose it", () => {
    const everyone: Principal = { type: "public" };
    const signedIn: Principal = { type: "authenticated" };
    let buyers: Principal & { type: "group" };
    let office: Principal & { type: "group" };
    let outer: Principal & { type: "group" };
    beforeAll(async () => {
      const dana = await person("Dana Example");
      buyers = await group("Purchasing", { people: [anna.userId, ben.userId] });
      office = await group("Front desk", { people: [anna.userId, dana.userId] });
      outer = await group("Whole shop", { people: [ben.userId], groups: [office.groupId] });
    });
    const NO_LONGER = "No longer shared with:";
    const AFTERWARDS = "After the move, the contact is shared with:";
    test.each([
      [
        "public, then signed in",
        () => [everyone, signedIn],
        [`${NO_LONGER} everyone, even without signing in (1).`, `${AFTERWARDS} everyone who is signed in, Mia Muster (2).`],
      ],
      [
        "public, then one person",
        () => [everyone, ben],
        [`${NO_LONGER} everyone, even without signing in (1).`, `${AFTERWARDS} Ben Example, Mia Muster (2).`],
      ],
      [
        "signed in, then a group",
        () => [signedIn, office],
        [`${NO_LONGER} everyone who is signed in (1).`, `${AFTERWARDS} group Front desk, Mia Muster (2).`],
      ],
      [
        "a group, then one of its people",
        () => [buyers, ben],
        [`${NO_LONGER} group Purchasing (1).`, `${AFTERWARDS} Ben Example, Mia Muster (2).`],
      ],
      [
        "a group, then a group inside it",
        () => [outer, office],
        [`${NO_LONGER} group Whole shop (1).`, `${AFTERWARDS} group Front desk, Mia Muster (2).`],
      ],
      [
        "two groups with a member in common",
        () => [buyers, office],
        [
          "Newly shared with: group Front desk (1).",
          `${NO_LONGER} group Purchasing (1).`,
          `${AFTERWARDS} group Front desk, Mia Muster (2).`,
        ],
      ],
      // The other way round nobody loses access, and the group is new although Ben had access before.
      ["one person, then a group with them", () => [ben, buyers], ["Newly shared with: group Purchasing (1)."]],
    ] satisfies [string, () => [Principal, Principal], string[]][])("%s", async (_, principals, expected) => {
      const [before, after] = principals();
      const review = await question(
        await book([
          [mia, "admin"],
          [before, "read"],
        ]),
        await book([
          [mia, "admin"],
          [after, "read"],
        ]),
      );
      expect(review.ask).toBe("changes_access");
      // People stand in the order of their IDs, which differ in every run.
      const sorted = (texts: string[]) => texts.map((text) => text.replace("Mia Muster, Ben Example", "Ben Example, Mia Muster"));
      expect(sorted(says(review))).toEqual(expected);
    });
  });

  test("a key of one book also reads a public one, so a move names it only if its rights change", async () => {
    const everyone: Principal = { type: "public" };
    const [reads, writes] = [await book([[mia, "admin"]]), await book([[mia, "admin"]])];
    const open = await book([
      [mia, "admin"],
      [everyone, "write"],
    ]);
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Key of the book', 'resource_bound', 'contacts', 'book', ${reads.id}) RETURNING id`;
    accountIds.push(account!.id);
    const key: Principal = { type: "service_account", serviceAccountId: account!.id };
    await share(reads.id, [[key, "read"]]);
    await share(writes.id, [[key, "write"]]);
    // Through a public share, the key only reads, also where everybody may write.
    const everybodyIsNew = "Newly shared with: everyone, even without signing in (1).";
    expect(says(await question(reads, open))).toEqual([everybodyIsNew]);
    expect(says(await question(writes, open))).toEqual([everybodyIsNew, "Still shared, but with other rights: Key of the book (1)."]);
  });

  test("a key without an entry reads every public book, so a move between two of them changes nothing for it", async () => {
    const shared: Grants = [
      [mia, "admin"],
      [{ type: "public" }, "read"],
    ];
    const [own, other] = [await book(shared), await book(shared)];
    expect((await question(own, other)).ask).toBeUndefined();
    const signedIn = await (await keyOf(own.id)).signIn();
    if (!signedIn) throw new Error("The key does not sign in");
    const permissions = createPermissionContext(signedIn);
    for (const { id } of [own, other])
      expect([(await permissions.require(contactBook, id, "read")).ok, (await permissions.require(contactBook, id, "write")).ok]).toEqual([
        true,
        false,
      ]);
    for (const review of [await question(own, other), await question(other, own)]) {
      expect(review.ask).toBeUndefined();
      expect(says(review)).toEqual([]);
      // The members of the book do not see this key, so the question does not name it.
      expect(JSON.stringify(review)).not.toContain("Key without an entry");
    }
  });

  test("asks whenever the permission rule of Contacts gives anybody other rights in the other book", async () => {
    // The same numbers in every run.
    let state = 7428;
    const below = (limit: number): number => {
      state = (state + 0x6d2b79f5) | 0;
      const mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
    };
    const LEVELS = [null, null, "none", "read", "write"] as const;
    const entry = (principal: Principal): Grants => {
      const level = LEVELS[below(LEVELS.length)]!;
      return level ? [[principal, level]] : [];
    };

    const [inGroup, inNestedGroup] = [await person("Cleo Example"), await person("Dana Example")];
    const inner = await group("Inner", { people: [inNestedGroup.userId] });
    const outer = await group("Outer", { people: [inGroup.userId], groups: [inner.groupId] });
    const [created] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES (${`code:example.item:${crypto.randomUUID()}`}, 'code') RETURNING id`;
    accountIds.push(created!.id);
    const code = await serviceAccounts.get({ id: created!.id });
    if (!code) throw new Error("Missing Code account");
    const codeAccount: Principal & { type: "service_account" } = { type: "service_account", serviceAccountId: code.id };
    const keyOfThirdBook = await keyOf((await book([[mia, "admin"]])).id);
    const signedInAs = async (principal: Principal & { type: "user" }): Promise<RequestAuthority> => {
      const user = await accounts.users.get({ id: principal.userId });
      if (!user) throw new Error("Missing fixture user");
      return { actor: { kind: "user", user }, accessSubject: principal, credentialKind: "session", scopes: [] };
    };
    const everybody: Record<string, RequestAuthority | null> = {
      "a person": await signedInAs(anna),
      "a person without an entry": await signedInAs(ben),
      "somebody in a group": await signedInAs(inGroup),
      "somebody in a nested group": await signedInAs(inNestedGroup),
      "a Code account": {
        actor: { kind: "service_account", serviceAccount: code, delegatedUser: null, scopes: ["write"] },
        accessSubject: codeAccount,
        credentialKind: "invocation",
        scopes: ["write"],
      },
      "a key of a third book": await keyOfThirdBook.signIn(),
    };
    const rights = async (authority: RequestAuthority | null, { id }: Book) => {
      if (!authority) return "none";
      const permissions = createPermissionContext(authority);
      const [write, read] = await Promise.all([
        permissions.require(contactBook, id, "write"),
        permissions.require(contactBook, id, "read"),
      ]);
      return write.ok ? "write" : read.ok ? "read" : "none";
    };

    const results: { pair: number; changed: string[]; hidden: boolean; ask: CapabilityActionCallReview["ask"] }[] = [];
    for (let pair = 0; pair < 40; pair += 1) {
      const [from, to] = await Promise.all([book([[mia, "admin"]]), book([[mia, "admin"]])]);
      const [oldKey, newKey, revokedKey] = await Promise.all([keyOf(from.id), keyOf(to.id), keyOf(from.id)]);
      await revokedKey.revoke();
      const keys: Principal[] = [oldKey.principal, newKey.principal, revokedKey.principal];
      const principals: Principal[] = [
        { type: "public" },
        { type: "authenticated" },
        anna,
        inner,
        outer,
        codeAccount,
        keyOfThirdBook.principal,
        ...keys,
      ];
      // Most entries are the same in both books, because otherwise every pair would differ at the first look.
      const other = below(2) === 0 ? below(principals.length) : -1;
      const grants = principals.map((principal, position) => {
        // Half of the keys lost their entry. Such a key gets only what is public.
        if (keys.includes(principal) && below(2) === 0) return [[], []] as const;
        const before = entry(principal);
        return [before, position === other ? entry(principal) : before] as const;
      });
      await Promise.all([
        share(
          from.id,
          grants.flatMap(([before]) => before),
        ),
        share(
          to.id,
          grants.flatMap(([, after]) => after),
        ),
      ]);
      const all = { ...everybody, "a key of the old book": await oldKey.signIn(), "a key of the new book": await newKey.signIn() };
      expect(await revokedKey.signIn()).toBeNull();
      const changed = await Promise.all(
        Object.entries(all).map(async ([name, authority]) => {
          const [before, after] = await Promise.all([rights(authority, from), rights(authority, to)]);
          return before === after ? [] : [name];
        }),
      );
      const hidden = other === -1 && grants.slice(-keys.length).every(([before]) => before.length === 0);
      results.push({ pair, changed: changed.flat(), hidden, ask: (await question(from, to)).ask });
    }

    expect(results.filter(({ changed, ask }) => changed.length > 0 && ask !== "changes_access")).toEqual([]);
    // The pairs reach every kind of account whose rights a move can change, and some pairs change nothing.
    expect(new Set(results.flatMap(({ changed }) => changed))).toEqual(
      new Set([...Object.keys(everybody), "a key of the old book", "a key of the new book"]),
    );
    expect(results.some(({ ask }) => ask === undefined)).toBe(true);
    // Where the entries of both books are the same and the keys have none, nobody gets other rights.
    expect(results.filter(({ hidden }) => hidden).map(({ changed }) => changed)).toContainEqual([]);
    expect(results.filter(({ changed, hidden }) => hidden && changed.length > 0)).toEqual([]);
  }, 60_000);

  test("names a book that everybody can read, and a service account", async () => {
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
      VALUES ('Export example', 'standalone') RETURNING id`;
    accountIds.push(account!.id);
    const from = await book([
      [mia, "admin"],
      [{ type: "service_account", serviceAccountId: account!.id }, "read"],
    ]);
    const to = await book([
      [mia, "admin"],
      [{ type: "public" }, "read"],
    ]);
    const review = await question(from, to);
    expect(review.ask).toBe("changes_access");
    expect(says(review)[0]).toBe("Newly shared with: everyone, even without signing in (1).");
    const signedIn = await question(
      await book([[mia, "admin"]]),
      await book([
        [mia, "admin"],
        [{ type: "authenticated" }, "read"],
      ]),
    );
    expect(says(signedIn)).toEqual(["Newly shared with: everyone who is signed in (1)."]);
  });

  test("somebody who may not see the members of a book learns that access changes, but no names", async () => {
    const from = await book([[mia, "admin"]]);
    // Mia may write here only because everybody may.
    const to = await book([
      [{ type: "public" }, "write"],
      [anna, "admin"],
    ]);
    const review = await question(from, to);
    expect(review.ask).toBe("changes_access");
    expect(says(review)).toEqual(["The two books are shared differently, so who can see or change the contact may change."]);
    expect(JSON.stringify(review)).not.toContain("Anna");
    expect(review.scope).toBeUndefined();
  });

  test("readers that change after the question make another question", async () => {
    const from = await book([[mia, "admin"]]);
    const to = await book([
      [mia, "admin"],
      [ben, "read"],
    ]);
    const { links: _links, slots: _slots, ...before } = await question(from, to);
    const { links: _sameLinks, slots: _sameSlots, ...same } = await question(from, to);
    expect(same).toEqual(before);
    await share(to.id, [[anna, "read"]]);
    const after = await question(from, to);
    expect(after.scope).not.toBe(before.scope);
    expect(says(after)[0]).toContain("Anna Example");
  });
});
