import type { SQL } from "bun";

export const ACCOUNT_SOURCE_OWNED = {
  ok: false as const,
  status: 409 as const,
  code: "ACCOUNT_SOURCE_OWNED",
  error: "An application manages this account's directory data.",
};

/**
 * Core's own writers of a directory account call this at the start of their transaction, before they lock the
 * account or call the directory. It takes the ownership fence's shared source lock as the fence does and is false when an application owns the source, so Core refuses before a remote change instead of rolling back after it.
 */
export const coreMayWriteAccount = async (tx: SQL, accountId: string): Promise<boolean> => {
  const [row] = await tx<{ source: string }[]>`SELECT source FROM auth.users WHERE id = ${accountId}::uuid`;
  if (!row || row.source === "core") return true;
  const [owned] = await tx<{ owned: boolean }[]>`SELECT auth.account_source_owned(${row.source}) AS owned`;
  if (owned?.owned) return false;
  // The lock lasts until commit; the fence trigger needs no second check of this source.
  await tx`SELECT set_config('cloud.account_source_fenced', ${row.source}, true)`;
  return true;
};
