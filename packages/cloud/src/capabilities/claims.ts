import { sql } from "../runtime/clients";
import { hasPermission, type PermissionLevel } from "../server/services/access";
import { logger } from "../services/logging";
import { toPgTextArray } from "../services/postgres";
import { capabilityValueDigest } from "./calls";

const log = logger("capabilities:claims");

/**
 * Platform-owned idempotency claims for capability Actions.
 *
 * Every Action that declares `idempotency: "required"` is claimed here before
 * the dispatcher forwards it, and resolved once the outcome is known. Apps own
 * no claim code: retry safety is the same contract for built-in and
 * third-party capabilities.
 */
export type CapabilityClaimScope = {
  appId: string;
  /** Fully qualified capability name, such as `grids.record_create`. */
  capability: string;
  /** Whose request it is, as `user:<id>`, `service_account:<id>`, `app:<id>`, or `anonymous`. */
  principal: string;
  /** Caller-supplied Idempotency-Key, hashed before storage. */
  keyHash: string;
};

export type CapabilityClaimState = "in_flight" | "succeeded" | "uncertain";

export type CapabilityClaimOutcome =
  /** The caller owns this claim and must resolve it after forwarding. */
  | { state: "claimed" }
  /** A definitive earlier success for the same input; return this response verbatim. */
  | { state: "replay"; status: number; body: unknown }
  /** An earlier success whose response exceeded the retained body cap, or that a stronger credential made. */
  | { state: "not_retained" }
  /** Same key, different input, or two results from before the caller's sign-ins shared their claims. */
  | { state: "conflict" }
  /** A concurrent attempt still holds the claim. */
  | { state: "in_flight" }
  /** An earlier attempt left the outcome unknown; the caller must verify with a Query. */
  | { state: "uncertain" };

/**
 * A retry window long enough to cover a human or agent noticing a lost
 * response and repeating the call, without keeping response bodies around as
 * de-facto durable app data. Twenty-four hours is the common industry contract
 * and there is deliberately no operator setting for it.
 */
export const CAPABILITY_CLAIM_RETENTION_HOURS = 24;

/**
 * Responses larger than this are not retained. A replay then reports that the
 * result is gone rather than returning a partial or fabricated body; the
 * caller must read the current state with a Query.
 */
export const CAPABILITY_CLAIM_MAX_BODY_BYTES = 256 * 1024;

/** Hash of a JSON value. Resource-bound request consumers use capabilityCallDigest instead. */
export const capabilityRequestHash = capabilityValueDigest;

const sha256 = (value: string): string => new Bun.CryptoHasher("sha256").update(value).digest("hex");

export const capabilityIdempotencyKeyHash = (key: string): string => sha256(key);

type ClaimRow = {
  permission: PermissionLevel;
  state: CapabilityClaimState;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
};

/**
 * Claim the scope before forwarding. Inserts `in_flight`; on conflict it reads
 * the existing row and never re-forwards a call whose outcome is already known
 * or still unknown.
 *
 * `permission` is the most that the credential of the caller allows in the application. One principal can call with
 * credentials of different strength, and a replay skips the checks of the application. So a caller with less than the
 * first one learns that the call succeeded, but not its result.
 *
 * `formerPrincipals` are the names under which older versions stored claims of the same caller. They still count, but
 * nothing new is stored under them, so they matter only in the first {@link CAPABILITY_CLAIM_RETENTION_HOURS} after an
 * update. Remove the parameter, `former`, the `NOT EXISTS` and `second` in the first release that no longer supports an
 * update from a version in which the browser of a person and their API keys had claims of their own.
 */
export const claimCapabilityIdempotency = async (
  scope: CapabilityClaimScope,
  requestHash: string,
  permission: PermissionLevel = "admin",
  formerPrincipals: readonly string[] = [],
): Promise<CapabilityClaimOutcome> => {
  const unexpired = () => sql`created_at > now() - make_interval(hours => ${CAPABILITY_CLAIM_RETENTION_HOURS})`;
  const former = toPgTextArray([...formerPrincipals]);
  // The row can disappear between the claim and the read when a concurrent attempt releases a definitive failure or the
  // window ends. Claiming once more is safe.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // A key holds for the retention window from its first claim; afterwards the same key starts a new call at once,
    // atomically, without waiting for the retention sweep to delete the old row. New claims have only one name, so the
    // primary key decides between two requests at the same moment, and both see a claim under a former name.
    const [claimed] = await sql<{ claimed: boolean }[]>`
      INSERT INTO capabilities.idempotency_claims (app_id, capability, principal, key_hash, request_hash, permission, state)
      SELECT ${scope.appId}, ${scope.capability}, ${scope.principal}, ${scope.keyHash}, ${requestHash}, ${permission}, 'in_flight'
      WHERE NOT EXISTS (
        SELECT 1 FROM capabilities.idempotency_claims
        WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
          AND principal = ANY(${former}::text[]) AND key_hash = ${scope.keyHash} AND ${unexpired()}
      )
      ON CONFLICT (app_id, capability, principal, key_hash) DO UPDATE
        SET request_hash = EXCLUDED.request_hash, permission = EXCLUDED.permission, state = 'in_flight', response_status = NULL, response_body = NULL,
          created_at = now(), updated_at = now()
        WHERE capabilities.idempotency_claims.created_at <= now() - make_interval(hours => ${CAPABILITY_CLAIM_RETENTION_HOURS})
      RETURNING true AS claimed
    `;
    if (claimed) return { state: "claimed" };

    const [existing, second] = await sql<ClaimRow[]>`
      SELECT permission, state, request_hash, response_status, response_body
      FROM capabilities.idempotency_claims
      WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
        AND (principal = ${scope.principal} OR principal = ANY(${former}::text[])) AND key_hash = ${scope.keyHash} AND ${unexpired()}
    `;
    if (!existing) continue;
    // The person and an account of theirs each ran this before they shared their claims. No result is the right one.
    if (second || existing.request_hash !== requestHash) return { state: "conflict" };
    if (existing.state === "in_flight") return { state: "in_flight" };
    if (existing.state === "uncertain") return { state: "uncertain" };
    if (existing.response_status === null || !hasPermission(permission, existing.permission)) return { state: "not_retained" };
    return { state: "replay", status: existing.response_status, body: existing.response_body };
  }
  return { state: "in_flight" };
};

/** Records a definitive success so a later retry replays it instead of acting twice. */
export const completeCapabilityClaim = async (scope: CapabilityClaimScope, status: number, body: unknown): Promise<void> => {
  let serialized: string | null = null;
  try {
    const encoded = JSON.stringify(body);
    if (encoded !== undefined && new TextEncoder().encode(encoded).byteLength <= CAPABILITY_CLAIM_MAX_BODY_BYTES) serialized = encoded;
  } catch {
    serialized = null;
  }
  await sql`
    UPDATE capabilities.idempotency_claims
    SET state = 'succeeded',
        response_status = ${serialized === null ? null : status},
        response_body = ${serialized}::text::jsonb,
        updated_at = now()
    WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
      AND principal = ${scope.principal} AND key_hash = ${scope.keyHash}
  `;
};

/** Releases a claim whose failure proves nothing happened, so a corrected retry can run. */
export const releaseCapabilityClaim = async (scope: CapabilityClaimScope): Promise<void> => {
  await sql`
    DELETE FROM capabilities.idempotency_claims
    WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
      AND principal = ${scope.principal} AND key_hash = ${scope.keyHash}
      AND state = 'in_flight'
  `;
};

/** Freezes a claim whose request left the dispatcher without a usable answer. Never deleted by a retry. */
export const markCapabilityClaimUncertain = async (scope: CapabilityClaimScope): Promise<void> => {
  await sql`
    UPDATE capabilities.idempotency_claims
    SET state = 'uncertain', updated_at = now()
    WHERE app_id = ${scope.appId} AND capability = ${scope.capability}
      AND principal = ${scope.principal} AND key_hash = ${scope.keyHash}
      AND state = 'in_flight'
  `;
};

/** Resolving a claim must never fail the call it describes; the outcome is already decided. */
export const resolveCapabilityClaim = async (resolve: Promise<void>, scope: CapabilityClaimScope): Promise<void> =>
  resolve.catch((error: unknown) => {
    log.error("Capability idempotency claim could not be resolved", {
      capability: scope.capability,
      error,
    });
  });

const PRUNE_BATCH_SIZE = 5_000;

/** Deletes expired claims in bounded batches, alongside the execution retention sweep. */
export const pruneCapabilityIdempotencyClaims = async (olderThan: Date): Promise<number> => {
  let total = 0;
  let deleted: number;
  do {
    const result = await sql`
      WITH expired AS (
        SELECT ctid FROM capabilities.idempotency_claims WHERE created_at < ${olderThan} LIMIT ${PRUNE_BATCH_SIZE}
      )
      DELETE FROM capabilities.idempotency_claims claim USING expired WHERE claim.ctid = expired.ctid
    `;
    deleted = result.count;
    total += deleted;
  } while (deleted === PRUNE_BATCH_SIZE);
  return total;
};
