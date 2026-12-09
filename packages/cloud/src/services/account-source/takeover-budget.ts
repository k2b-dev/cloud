import type { SourceTakeoverSize } from "../../contracts/account-source";
import { SOURCE_CALL_BUDGET_MS } from "./budget";

/**
 * One takeover attempt (preview, final snapshot, check again) costs about a·N + g·G + b milliseconds for N accounts
 * and G groups, while it holds Core's administrator lock and the source's exclusive lock. Measured on the test VM
 * (Bun 1.4.4, 2026-12-08), two runs each with 10 memberships per account; the slower run counts:
 * - 2,000 accounts with 200 groups 26.6 s, 300 accounts 4.3 s: the slope (13.13 ms), rounded up, is `a`, and `b` is
 *   the larger rest of both sizes (0.32 s at 300 accounts), rounded up.
 * - 1,100 accounts with 100 groups 14.7 s, with 1,000 groups 23.0 s: the slope (9.21 ms), rounded up, is `g`.
 * A group costs more the more accounts there are (6.6 ms at 300 accounts, 22 ms at 2,000), so `g` holds up to the
 * most accounts one attempt may write. The writes go one account and one group at a time (#6063); a set-based write
 * lowers all three.
 */
export const TAKEOVER_MS_PER_ACCOUNT = 13.2;
export const TAKEOVER_MS_PER_GROUP = 9.3;
export const TAKEOVER_MS_BASE = 400;

/**
 * The longest one attempt may hold those locks: administrator sign-ins and changes, Core's FreeIPA sign-ins and the
 * lifecycle job wait for it, and each waiting request holds a connection of its process's pool (10 by default).
 */
export const TAKEOVER_MAX_BUDGET_MS = 30_000;

/**
 * The longest one `takeOverSource` call takes: the size and ticket check within a source call's budget, the attempt
 * within the largest budget, and using up the ticket within a source call's budget. A bounded transaction that a
 * cancel ended recovers for up to its budget again (see `withBoundedTransaction`).
 */
export const TAKEOVER_CALL_MAX_MS = SOURCE_CALL_BUDGET_MS + 2 * TAKEOVER_MAX_BUDGET_MS + 2 * SOURCE_CALL_BUDGET_MS;

/** Twice the expected time, so a slow moment does not end an attempt that would succeed. */
const expectedMs = (accounts: number, groups: number) =>
  2 * (TAKEOVER_MS_PER_ACCOUNT * accounts + TAKEOVER_MS_PER_GROUP * groups + TAKEOVER_MS_BASE);

/** The most accounts one attempt without groups may write: twice their expected time fits the budget's ceiling. */
export const TAKEOVER_MAX_ACCOUNTS = Math.floor((TAKEOVER_MAX_BUDGET_MS / 2 - TAKEOVER_MS_BASE) / TAKEOVER_MS_PER_ACCOUNT);

/**
 * The size of one attempt for `accounts` and `groups`: its budget never ends below a source call's lock budget, as a
 * small source waits for a lock as long as any call does. Above `maxBudgetMs` the takeover refuses.
 */
export const takeoverSize = (accounts: number, groups: number): SourceTakeoverSize => ({
  accounts,
  groups,
  budgetMs: Math.max(SOURCE_CALL_BUDGET_MS, Math.ceil(expectedMs(accounts, groups))),
  maxBudgetMs: TAKEOVER_MAX_BUDGET_MS,
});
