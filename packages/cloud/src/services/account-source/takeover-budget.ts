import { SOURCE_CALL_BUDGET_MS } from "./budget";

/**
 * One takeover attempt (preview, final snapshot, check again) costs about a·N + b milliseconds for N accounts, while it
 * holds Core's administrator lock and the source's exclusive lock. Measured on the test VM (Bun 1.4.4, 2026-12-08), two
 * runs each with 10 memberships per account: 2,000 accounts took 26.6 s and 25.6 s, 300 accounts 4.3 s and 4.3 s. The
 * slope between the slower runs (13.13 ms), rounded up, is `a`; `b` is the larger rest of both sizes (0.32 s at 300
 * accounts), rounded up. The write itself is one account at a time (#6063); a set-based write lowers both.
 */
export const TAKEOVER_MS_PER_ACCOUNT = 13.2;
export const TAKEOVER_MS_BASE = 400;

/**
 * The longest one attempt may hold those locks: administrator sign-ins and changes, Core's FreeIPA sign-ins and the
 * lifecycle job wait for it, and each waiting request holds a connection of its process's pool (10 by default).
 */
export const TAKEOVER_MAX_BUDGET_MS = 30_000;

/** Twice the expected time, so a slow moment does not end an attempt that would succeed. */
const expectedMs = (accounts: number) => 2 * (TAKEOVER_MS_PER_ACCOUNT * accounts + TAKEOVER_MS_BASE);

/** The most accounts one attempt may write: twice their expected time fits the budget's ceiling. */
export const TAKEOVER_MAX_ACCOUNTS = Math.floor((TAKEOVER_MAX_BUDGET_MS / 2 - TAKEOVER_MS_BASE) / TAKEOVER_MS_PER_ACCOUNT);

/**
 * The budget of one attempt for `accounts`, never below a source call's lock budget: a small source waits for a lock
 * as long as any call does. Null above `TAKEOVER_MAX_ACCOUNTS`.
 */
export const takeoverBudgetMs = (accounts: number): number | null =>
  accounts > TAKEOVER_MAX_ACCOUNTS ? null : Math.max(SOURCE_CALL_BUDGET_MS, Math.ceil(expectedMs(accounts)));
