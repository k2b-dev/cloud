import type { SQL } from "bun";

export const ACCOUNT_SOURCE_OWNED = {
  ok: false as const,
  status: 409 as const,
  code: "ACCOUNT_SOURCE_OWNED",
  error: "An application manages this account's directory data.",
};

/**
 * Core's own writers of a directory account call this at the start of their transaction, before they lock the
 * account or call the directory. It takes the ownership fence's source lock as the fence does (FOR KEY SHARE) and is
 * false when an application owns the source, so Core refuses before a remote change instead of rolling back after it.
 */
export const coreMayWriteAccount = async (tx: SQL, accountId: string): Promise<boolean> => {
  const [row] = await tx<{ source: string; app_owned: boolean }[]>`SELECT s.id AS source, s.app_owned
    FROM auth.users u JOIN auth.sources s ON s.id = u.source WHERE u.id = ${accountId}::uuid FOR KEY SHARE OF s`;
  if (!row || row.source === "core") return true;
  if (row.app_owned) return false;
  // The lock lasts until commit; the fence trigger needs no second check of this source.
  await tx`SELECT set_config('cloud.account_source_fenced', ${row.source}, true)`;
  return true;
};
