/** The address of the record of a service account: the one account record of every kind. */
export const accountRecordHref = (accountId: string): string => `/app/accounts/users/${accountId}`;

/**
 * Where the former page of a service account of the organization leads: `/app/accounts/agents/:id?…` becomes the record at
 * `/app/accounts/users/:id`. The open key (`key`: a key's id, or `new` for a new key) stays, so an old link still
 * opens it in the record's key section; any other value, `sort`, `page` and the rest fall away, as the section pages
 * and orders its keys itself.
 */
const KEY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const legacyRecordHref = (accountId: string, params: URLSearchParams): string => {
  const key = params.get("key")?.toLowerCase();
  return key === "new" || (key && KEY_ID.test(key)) ? `${accountRecordHref(accountId)}?key=${key}` : accountRecordHref(accountId);
};
