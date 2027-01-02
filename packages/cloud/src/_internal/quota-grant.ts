import type { Principal } from "../contracts/shared";

type QuotaGrant = { principal: Principal; displayName?: string; limit: number | null };

/** A limit with only the fields that stay. One from an older version also names the kind or the owner of its account. */
export const quotaGrant = ({ principal, displayName, limit }: QuotaGrant): QuotaGrant => ({
  principal,
  ...(displayName === undefined ? {} : { displayName }),
  limit,
});
