import type { JobContext, PumpConfig, Sync } from "@k2b/sync";
import { sql } from "../../runtime/clients";

import { freeipa } from "../../server/services/freeipa";
import { getConfiguredExpiryDays } from "../account-model";
import { type DirectoryOperation, directoryOperation } from "../account-source/operations";
import { listUsableAdmins, lockAdmins, losesAdminInvariant, withAdminTransaction } from "../accounts/admin-guard";
import { getFreeIpaConfig } from "../freeipa-config";
import { logger } from "../logging";

const log = logger("auth:ipa:backfill");
const DAY_MS = 24 * 60 * 60 * 1000;

export type IpaBackfillInput = { runId: string; minimumExpiry: string; createdBefore: string } | null;
type IpaBackfillAccount = { userId: string; uid: string; minimumExpiry: string };
type IpaBackfillItem = { key: string; uid: string };

/** Capture one target before accepting work; retries never move it forward. */
export const prepareIpaBackfill = async (runId: string): Promise<IpaBackfillInput> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled) return null;
  if (!config.configured) {
    throw new Error(`FreeIPA is enabled but not fully configured. Missing: ${config.missingSettings.join(", ")}.`);
  }
  const days = await getConfiguredExpiryDays("ipa", "user");
  if (days <= 0) return null;
  const minimumExpiry = new Date(Date.now() + Math.max(days, 7) * DAY_MS);
  minimumExpiry.setUTCHours(23, 59, 59, 0);
  // Preserve Postgres timestamp precision when bounding the finite scan.
  const [snapshot] = await sql<{ created_before: string }[]>`SELECT CURRENT_TIMESTAMP::text AS created_before`;
  if (!snapshot) throw new Error("Could not capture the IPA backfill cutoff");
  return { runId, minimumExpiry: minimumExpiry.toISOString(), createdBefore: snapshot.created_before };
};

export const ipaBackfillConfig: Omit<PumpConfig<IpaBackfillInput, string, IpaBackfillItem>, "dispatch"> = {
  id: "auth:ipa:backfill",
  owner: "core",
  // Keep one bounded producer run at a time; account jobs own directory writes.
  maxActiveRuns: 1,
  dispatchConcurrency: 1,
  leaseMs: 300_000,
  retry: { maxAttempts: 2, backoffMs: [2000, 4000] },
  pull: async ({ input, cursor, limit, signal }) => {
    signal.throwIfAborted();
    if (!input) return { items: [], nextCursor: null };
    const rows = await sql<{ id: string; uid: string }[]>`
      SELECT id, uid
      FROM auth.users
      WHERE provider = 'ipa'
        AND created_at <= ${input.createdBefore}::timestamptz
        AND (${cursor}::uuid IS NULL OR id > ${cursor}::uuid)
        AND (account_expires IS NULL OR account_expires < ${input.minimumExpiry}::timestamptz)
      ORDER BY id
      LIMIT ${limit}
    `;
    signal.throwIfAborted();
    return {
      items: rows.map((row) => ({ key: row.id, uid: row.uid })),
      nextCursor: rows.length === limit ? (rows.at(-1)?.id ?? null) : null,
    };
  },
};

export const processIpaBackfillAccount = async ({
  input,
  signal,
}: Pick<JobContext<IpaBackfillAccount>, "input" | "signal">): Promise<void> => {
  signal.throwIfAborted();
  const config = await getFreeIpaConfig();
  // Disabling the provider fails accepted work through the retry policy;
  // it must not checkpoint unfinished directory effects as successful.
  if (!config.enabled || !config.configured) throw new Error("FreeIPA backfill requires an enabled, configured provider");
  const minimumExpiry = new Date(input.minimumExpiry);
  const directory = directoryOperation({ operation: "backfill_expiry", keys: [`account:${input.userId}`], calls: 2, signal });
  const prepared = await sql.begin(async (tx) => {
    await lockAdmins(tx);
    const [account] = await tx<{ account_expires: Date | null }[]>`
        SELECT account_expires
        FROM auth.users
        WHERE id = ${input.userId}::uuid AND uid = ${input.uid} AND provider = 'ipa'
        FOR UPDATE
      `;
    signal.throwIfAborted();
    // The durable item identifies the original account, never a replacement
    // with the same username. A later local expiry needs no backfill.
    if (!account || (account.account_expires && account.account_expires >= minimumExpiry)) return null;
    const before = await listUsableAdmins(tx);
    const after = before.map((row) => (row.id === input.userId ? { ...row, account_expires: minimumExpiry } : row));
    // Both expiry backfills share this check: leave the protected set permanent rather than selecting a survivor.
    if (losesAdminInvariant(before, after)) return null;
    const [clock] = await tx<{ at: string }[]>`SELECT clock_timestamp()::text AS at`;
    // A refused claim fails the item; the retry policy runs it again.
    const claimed = await directory.claim(tx);
    if (!claimed.ok) throw new Error(`IPA backfill for ${input.uid}: ${claimed.error}`);
    return { observedAt: clock!.at };
  });
  if (!prepared) return;
  try {
    await backfillDirectory(directory, config, input, minimumExpiry, prepared.observedAt, signal);
  } catch (error) {
    await directory.release();
    throw error;
  }
  log.info("IPA expiry backfill account complete", { userId: input.userId, uid: input.uid, minimumExpiry: input.minimumExpiry });
};

/** The directory part of one backfill item and its commit; the caller releases the claim when it fails before the commit. */
const backfillDirectory = async (
  directory: DirectoryOperation,
  config: Awaited<ReturnType<typeof getFreeIpaConfig>>,
  input: IpaBackfillAccount,
  minimumExpiry: Date,
  observedAt: string,
  signal: AbortSignal,
) => {
  // Neither the global admin lock nor an account row lock spans directory I/O.
  const ipaSession = await freeipa.session.getServiceSession({ ...config, signal });
  const remote = await freeipa.client.read({
    url: config.url,
    ipaSession,
    method: "user_show",
    args: [input.uid],
    options: { all: true },
    signal,
  });
  if (remote.error) throw new Error(`IPA backfill read failed for ${input.uid}: ${remote.error.message}`);
  const record = remote.result?.result;
  if (!record || typeof record !== "object" || Array.isArray(record) || !("uid" in record) || freeipa.util.str(record.uid) !== input.uid) {
    throw new Error(`IPA backfill received an invalid account for ${input.uid}`);
  }
  const expiryValue = "krbprincipalexpiration" in record ? record.krbprincipalexpiration : undefined;
  const remoteExpiry = freeipa.util.parseGeneralizedTime(expiryValue);
  if (freeipa.util.str(expiryValue) && !remoteExpiry) {
    throw new Error(`IPA backfill received an invalid expiry for ${input.uid}`);
  }
  signal.throwIfAborted();
  const target = remoteExpiry && remoteExpiry >= minimumExpiry ? remoteExpiry : minimumExpiry;
  if (target === minimumExpiry) {
    const response = await directory.call({
      url: config.url,
      ipaSession,
      method: "user_mod",
      args: [input.uid],
      options: { krbprincipalexpiration: freeipa.util.toGeneralizedTime(target) },
    });
    if (response.error) throw new Error(`IPA backfill failed for ${input.uid}: ${response.error.message}`);
  }
  signal.throwIfAborted();
  await withAdminTransaction(
    { action: "accounts.lifecycle.backfill", target: { type: "user", id: input.userId }, forced: true },
    async (tx) => {
      const [current] =
        await tx`SELECT id FROM auth.users WHERE id=${input.userId}::uuid AND uid=${input.uid} AND source='freeipa' FOR UPDATE`;
      if (!(await directory.finish(tx)))
        throw new Error(`IPA backfill for ${input.uid} took too long; a newer operation took the account over`);
      if (!current) return;
      await tx`
        UPDATE auth.users SET account_expires = ${target},account_expires_observed_at=${observedAt}::timestamptz
        WHERE id = ${input.userId}::uuid AND account_expires_observed_at<=${observedAt}::timestamptz
      `;
      await tx`
        INSERT INTO auth.user_ipa_data (user_id, synced_at)
        VALUES (${input.userId}::uuid, now())
        ON CONFLICT (user_id) DO UPDATE SET synced_at = EXCLUDED.synced_at
      `;
      signal.throwIfAborted();
    },
  );
};

export const declareIpaBackfill = (sync: Sync) => {
  const accounts = sync.job<IpaBackfillAccount>({
    id: "auth:ipa:backfill:account",
    owner: "core",
    delivery: { maxInFlight: 1, ackWaitMs: 300_000, maxAttempts: 2, backoffMs: [2000, 4000] },
  });
  const pump = sync.pump({
    ...ipaBackfillConfig,
    dispatch: async ({ input, item, signal }) => {
      signal.throwIfAborted();
      if (!input) return;
      await accounts.submit({
        key: `${input.runId}:${item.key}`,
        input: { userId: item.key, uid: item.uid, minimumExpiry: input.minimumExpiry },
      });
    },
  });
  return { pump, accounts };
};
