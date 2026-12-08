import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../../server/request-timeout";

/**
 * The longest one call may take in Core's database, all its transactions and lock waits together: half the request
 * idle timeout, so the request that makes the call still has as long again to finish and answer when another write of
 * the source, such as Core's own directory sync or an operator's switch, held a lock. A call that waited longer would
 * hold its caller's own locks past the caller's deadline. A full snapshot (`sync`) is background work, not a request:
 * each of its lock waits ends after the same time, but its work may take as long as it needs.
 */
export const SOURCE_CALL_BUDGET_MS = (REQUEST_IDLE_TIMEOUT_SECONDS * 1000) / 2;
