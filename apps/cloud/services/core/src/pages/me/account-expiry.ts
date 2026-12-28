import { daysToLastDay } from "../last-day";
import type { AccountMessages } from "./messages";

// The page shell starts warning about an expiry 14 days ahead; the notice on the profile only turns
// urgent from the same point, so an account with a distant expiry reads as a fact.
const EXPIRY_WARNING_DAYS = 14;

/** What the profile says about the end of an account. */
export const accountExpiryNotice = (expiresAt: string, t: AccountMessages) => {
  const days = daysToLastDay(expiresAt, Date.now());
  if (days < 0) return { title: t.accountExpired, tone: "bad" } as const;
  return {
    title: days === 0 ? t.accountExpiresToday : t.accountExpiresIn({ count: days }),
    tone: days <= EXPIRY_WARNING_DAYS ? "warn" : "note",
  } as const;
};
