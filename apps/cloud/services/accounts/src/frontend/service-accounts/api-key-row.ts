import type { AdminServiceAccountOwner, ApiKeyState, ServiceAccountStatus } from "@k2b/cloud/contracts";
import { dates } from "@k2b/stdlib";

/** One API key of an account as Accounts shows it. The server formats every date, so the first paint and the live page agree. */
export type AccountKey = {
  id: string;
  name: string;
  /** The readable start of the token, such as `cld_7f3a_…`; the token itself is never shown again. */
  prefix: string;
  /** Whether the key works, and what stops it, as the server says it. */
  state: ApiKeyState;
  /** The account the key signs in as. */
  account: { id: string; name: string; status: ServiceAccountStatus };
  /** Who owns the account. */
  owner: AdminServiceAccountOwner;
  created: string;
  lastUsed: string | null;
  expires: string | null;
};

/** The person's language and time zone. */
export type KeyContext = { locale: string; timeZone: string };

/** What a key needs from the service's overview, as the server reads it and the APIs answer it. */
export type KeySource = {
  id: string;
  name: string;
  state: ApiKeyState;
  tokenPrefix: string;
  expiresAt: string | Date | null;
  lastUsedAt: string | Date | null;
  createdAt: string | Date;
  serviceAccount: { id: string; name: string; status: ServiceAccountStatus };
  owner: AdminServiceAccountOwner;
};

/** The key as an account's record shows it, with dates in the person's language and time zone. */
export const toAccountKey = (entry: KeySource, context: KeyContext): AccountKey => {
  const format = { locale: context.locale, timeZone: context.timeZone };
  const when = (value: string | Date | null) => (value ? dates.formatDateTime(value, format) : null);
  return {
    id: entry.id,
    name: entry.name,
    prefix: `cld_${entry.tokenPrefix}_…`,
    state: entry.state,
    account: { id: entry.serviceAccount.id, name: entry.serviceAccount.name, status: entry.serviceAccount.status },
    owner: entry.owner,
    created: dates.formatDateTime(entry.createdAt, format),
    lastUsed: when(entry.lastUsedAt),
    expires: when(entry.expiresAt),
  };
};
