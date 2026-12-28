import type { AccountMessages } from "./messages";

// The page shell starts warning about an expiry 14 days ahead; the notice on the profile only turns
// urgent from the same point, so an account with a distant expiry reads as a fact.
const EXPIRY_WARNING_DAYS = 14;
const DAY_MS = 86_400_000;

/** How many days are left until the last day of an account: 0 on that day itself. Both days are read in UTC, as Cloud stores the end. */
export const accountExpiryNotice = (expiresAt: string, t: AccountMessages) => {
  const days = Math.floor(Date.parse(expiresAt) / DAY_MS) - Math.floor(Date.now() / DAY_MS);
  if (days < 0) return { title: t.accountExpired, tone: "bad" } as const;
  return {
    title: days === 0 ? t.accountExpiresToday : t.accountExpiresIn({ count: days }),
    tone: days <= EXPIRY_WARNING_DAYS ? "warn" : "note",
  } as const;
};
