import { sql } from "@k2b/cloud";
import type { RequestActor } from "@k2b/cloud/server";
import { accountsAppService, toPgUuidArray } from "@k2b/cloud/services";
import { directoryShares } from "@k2b/cloud/services/accounts/directory-shares";
import { membersOf, PROPERTY_BLOCK_NAME, type PropertyValue, sameMember } from "@k2b/editor/markdown/lib/property-block";
import { accountOf } from "@k2b/editor/values";
import { type NoteProperty, type PropertyPeople, type PropertyPerson, propertyAccounts } from "../lib/note-properties";

// ==========================
// The people in the properties of a note. A note stores an account and nothing else, so a person who marries is called
// by the new name everywhere, and nobody gets a right or a message by standing in a property.
// ==========================

/** The people with these accounts as they are today; `null` for an account that no longer exists. */
export const loadPeople = async (accounts: readonly string[]): Promise<PropertyPeople> => {
  if (accounts.length === 0) return {};
  const rows = await sql<{ id: string; name: string; account: string; avatar_hash: string | null }[]>`
    SELECT id, COALESCE(NULLIF(display_name, ''), uid) AS name, uid AS account, avatar_hash
    FROM auth.users WHERE id = ANY(${toPgUuidArray([...accounts])}::uuid[])
  `;
  const people: Record<string, PropertyPerson | null> = Object.fromEntries(accounts.map((account) => [account, null]));
  for (const { avatar_hash: avatarHash, ...person } of rows) people[person.id] = { ...person, avatarHash };
  return people;
};

/** The people in these values. Without any, nothing is read. */
export const peopleOf = (values: readonly PropertyValue[], properties: readonly NoteProperty[]): Promise<PropertyPeople> =>
  loadPeople(propertyAccounts(values, properties));

/**
 * Whether anybody stands in the properties of a notebook, or can be entered there. The shared text that the editor follows
 * goes to everybody as it is, so a reader who may not see these people (`mayNamePeople`) reads such a notebook in Book.
 */
export const holdsPeople = async (notebookId: string): Promise<boolean> => {
  const [row] = await sql<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM notebooks.note_properties WHERE notebook_id = ${notebookId}::uuid AND kind = 'person')
      OR EXISTS (
        SELECT 1 FROM notebooks.notes
        WHERE notebook_id = ${notebookId}::uuid AND (data_properties->${PROPERTY_BLOCK_NAME})::text ~* 'user:[0-9a-f-]{36}'
      ) AS found
  `;
  return row!.found;
};

/** A person's value as a command line and the assistant read and write it: by account, or as stored once that is gone. */
export const accountsText = (value: string, people: PropertyPeople): string =>
  membersOf(value)
    .map((member) => people[accountOf(member) ?? ""]?.account ?? member)
    .join(", ");

type Found = { id: string; uid: string; mail: string | null };

/** Whom this caller finds in the directory of Cloud, and nobody else. */
const directory = async (actor: RequestActor, filter: { search: string } | { userIds: string[] }): Promise<Found[]> => {
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  const query = { ...filter, kinds: ["user" as const] };
  const found = user
    ? (
        await accountsAppService.entity.list({
          ...query,
          actor: { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider },
          pagination: { page: 1, perPage: 100 },
        })
      ).items
    : await directoryShares
        .search({ actor, query: { ...query, page: 1, perPage: 100 } })
        .then((shared) => (shared.ok ? shared.data.items : []));
  return found.flatMap((entry) => (entry.kind === "user" ? [{ id: entry.user.id, uid: entry.user.uid, mail: entry.user.mail }] : []));
};

/** The ones of these accounts that this caller finds in the directory. */
export const findableAccounts = async (actor: RequestActor, accounts: readonly string[]): Promise<string[]> =>
  accounts.length > 0 ? (await directory(actor, { userIds: accounts.slice(0, 100) })).map(({ id }) => id) : [];

/** Who stands in this property of the note already: they can stay, whoever writes. */
const standing = async (noteId: string, key: string): Promise<string[]> => {
  const [row] = await sql<{ value: string | null }[]>`
    SELECT data_properties->${PROPERTY_BLOCK_NAME}->>${key} AS value FROM notebooks.notes WHERE id = ${noteId}::uuid
  `;
  return membersOf(row?.value ?? "");
};

/**
 * The stored value for people who are given by account, mail address or id, separated by commas. It names only people the
 * caller can find elsewhere in Cloud; `missing` is the first one it could not take.
 */
export const resolvePeople = async (
  given: string,
  params: { actor: RequestActor; noteId: string; key: string },
): Promise<{ value: string } | { missing: string }> => {
  const members: string[] = [];
  let here: string[] | undefined;
  for (const handle of membersOf(given.replaceAll(",", ", "))) {
    const account = accountOf(handle);
    const same = (word: string | null) => word?.toLowerCase() === handle.toLowerCase();
    const found = (await directory(params.actor, account ? { userIds: [account] } : { search: handle })).filter((person) =>
      account ? person.id === account : same(person.uid) || same(person.mail),
    );
    // An account is unique. A mail address may not be, and then it names nobody.
    const person = found.find(({ uid }) => same(uid)) ?? (found.length === 1 ? found[0] : undefined);
    if (person) members.push(`user:${person.id}`);
    else {
      here ??= await standing(params.noteId, params.key);
      if (!account || !here.some((member) => sameMember(member, `user:${account}`))) return { missing: handle };
      members.push(`user:${account}`);
    }
  }
  return { value: [...new Set(members)].join(", ") };
};
