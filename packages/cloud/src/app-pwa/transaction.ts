import type { SQL, TransactionSQL } from "bun";
import { type BoundedTransactionErrors, withBoundedTransaction, withBoundedTransactionLease } from "../runtime/bounded-transaction";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../server/request-timeout";
import { AppPwaError } from "./contracts";

const requestBudget = REQUEST_IDLE_TIMEOUT_SECONDS * 1000;

const errors: BoundedTransactionErrors = {
  unavailable: () => new AppPwaError("UNAVAILABLE", 503),
  expired: () => new AppPwaError("EXPIRED", 410),
  forbidden: () => new AppPwaError("FORBIDDEN", 403),
};
const savepointPrefix = "app_pwa";

/** Close application SQL independently of the platform's transaction lifecycle; see `withBoundedTransactionLease`. */
export const withAppPwaTransactionLease = <T>(
  connection: SQL,
  signal: AbortSignal,
  work: (tx: TransactionSQL) => Promise<T>,
  beforeQuery: () => Promise<void> = async () => {},
): Promise<T> => withBoundedTransactionLease(connection, signal, work, beforeQuery, { errors, savepointPrefix });

/** Own BEGIN through COMMIT/rollback within the HTTP request budget, including server-side cancellation. */
export const withAppPwaTransaction = <T>(
  db: SQL,
  signal: AbortSignal | undefined,
  work: (tx: TransactionSQL, signal: AbortSignal) => Promise<T>,
  authorityDeadline: (time: Date) => Date | undefined = () => undefined,
): Promise<T> =>
  withBoundedTransaction(db, { ...(signal ? { signal } : {}), budgetMs: requestBudget, errors, authorityDeadline, savepointPrefix }, work);
