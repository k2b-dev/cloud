/**
 * Settings store — Redis cache-aside read/write primitives.
 *
 * Pattern: keys are cached in Redis with a 5-minute TTL; secret values stay encrypted. Value reads try Redis
 * first, fall back to DB on miss, and populate Redis. Writes update DB and
 * delete the Redis key (next reader repopulates with fresh DB state).
 *
 * This achieves cross-container coherence without polling or pubsub: a write
 * in container A invalidates the shared Redis cache; container B's next read
 * hits Redis (miss after del), goes to DB, sees the new value, repopulates.
 *
 * Reads/writes here are async — sync callers should use the per-request
 * snapshot exposed via `c.get("settings")` (built by snapshot.ts middleware).
 */

import { HTTPException } from "hono/http-exception";
import { hasRole, type User } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { connections } from "../../runtime/connections";
import { claimCacheFill, completeCacheFill, MISSING_SETTING } from "../cache-fill";
import { stripImageDataUrlMetadata } from "../image-metadata";
import { withTableLock } from "../migration-ddl";
import { toPgTextArray } from "../postgres";
import { requestCacheRedis } from "../request-cache-redis";
import { resolveWebAuthnRp } from "../webauthn-rp";
import { bindSettingValue, resolveBoundSetting, settingOwners, unwrapSettingValue } from "./binding";
import { decryptValue, encryptValue } from "./crypto";
import { getSettingLabel, SETTINGS, SETTINGS_MAP, type SettingDef, validateSettingInput, validateSettingValue } from "./defaults";
import { SettingUnreadableError } from "./errors";
import { lockLegalDocuments, touchesLegalDocuments } from "./legal-lock";
import { ENCRYPTED_SETTING_PREFIX, encodeSecretCache, readSecretCache } from "./secret-cache";

export { SettingUnreadableError } from "./errors";

const REDIS_KEY = (k: string) => `settings:${k}`;
const warnedPlaintextKeys = new Set<string>();

type SqlClient = typeof sql;

export type StoredSettingState = "none" | "readable" | "unreadable";
export type SettingRead = { value: unknown; stored: StoredSettingState; bindingMismatch?: true };

/**
 * Forget cached values so every container re-reads on next access.
 *
 * Separate from the write because ordering matters: dropping the cache while a
 * transaction is still open lets another container miss, read the pre-commit
 * row and cache *that* for the full TTL. Callers writing inside a transaction
 * therefore invalidate after it commits.
 */
export const invalidateSettingsCache = async (keys: readonly string[]): Promise<void> => {
  if (keys.length > 0)
    await (await requestCacheRedis()).del(...keys.flatMap((key) => [key, ...(SETTINGS_MAP.get(key)?.resetOnChange ?? [])]).map(REDIS_KEY));
};
const REDIS_TTL_SEC = 300;

type StoredRow = { key: string; value: string };
type LegacyStoredRow = { key: string; value: string; updated_at: Date | string | null };

export type LegacySettingRow = {
  key: string;
  updatedAt: string | null;
  decryptable: boolean;
};

/**
 * Resolve the env-fallback or default value for a key whose DB row is missing
 * or invalid. Mirrors the existing `resolve()` logic in services/settings/index.ts
 * but takes a SettingDef directly (no global state).
 */
const resolveFallback = (def: SettingDef | undefined): unknown => {
  if (!def) return undefined;
  const raw = def.envFallback?.();
  if (raw !== undefined) {
    const validated = validateSettingValue(def, raw);
    if (validated.ok) return validated.value;
  }
  return def.default;
};

/**
 * Read a single setting key. Tries Redis first, then DB.
 * On DB hit, populates Redis with TTL. On miss, returns env-fallback or default.
 */
export const readKey = async (key: string, cacheMissDb?: SqlClient): Promise<unknown> =>
  (await bulkRead([key], { db: cacheMissDb })).get(key);

export const readKeyState = async (key: string, db: SqlClient = sql): Promise<SettingRead> => {
  const state = (await readStates([key], db)).get(key);
  if (!state) throw new Error(`Missing read state for setting "${key}"`);
  return state;
};

/** One warm MGET; strict readers refuse unreadable stored values instead of using defaults. */
export const bulkRead = async (
  keys: readonly string[],
  options: { strict?: boolean; db?: SqlClient } = {},
): Promise<Map<string, unknown>> => {
  const result = new Map<string, unknown>();
  if (keys.length === 0) return result;
  // Missing startup is a programming error, never a cache outage or unreadable row.
  connections();
  // Bound access is read with its endpoint in one database snapshot. Never
  // resolve it from an independently cached secret.
  const boundKeys = keys.filter((key) => settingOwners(key).length > 0);
  if (boundKeys.length) {
    const bound = await readStates(boundKeys, options.db);
    const unreadable = [...bound].find(([, state]) => state.stored === "unreadable");
    if (options.strict && unreadable) throw new SettingUnreadableError(unreadable[0]);
    const other = await bulkRead(
      keys.filter((key) => !bound.has(key)),
      options,
    );
    for (const key of keys) result.set(key, bound.has(key) ? bound.get(key)!.value : other.get(key));
    return result;
  }
  let cached: Array<string | null>;
  try {
    cached = await (await requestCacheRedis()).mget(...keys.map(REDIS_KEY));
  } catch {
    cached = keys.map(() => null);
  }
  const missing: string[] = [];
  const observed = new Map(keys.map((key, i) => [key, cached[i] ?? null]));
  const fills = new Map<string, string | null>();
  const unreadableCacheKeys = new Set<string>();
  await Promise.all(
    keys.map(async (key) => {
      const value = observed.get(key) ?? null;
      if (value === MISSING_SETTING) {
        result.set(key, resolveFallback(SETTINGS_MAP.get(key)));
        return;
      }
      if (value !== null) {
        try {
          const def = SETTINGS_MAP.get(key);
          if (def?.kind === "secret") {
            // Never accept a previous release's plaintext JSON secret cache.
            if (!value.startsWith("!cloud:") && !warnedPlaintextKeys.has(key)) {
              warnedPlaintextKeys.add(key);
              console.warn(`[settings] ignoring plaintext cache entry for "${key}"; update all application processes`);
            }
            result.set(key, await readSecretCache(key, value));
          } else result.set(key, JSON.parse(value));
          return;
        } catch {
          // Another process may use the correct APP_SECRET. Preserve its cache
          // entry while this reader tries the authoritative row and its fallback.
          if (value.startsWith(ENCRYPTED_SETTING_PREFIX)) unreadableCacheKeys.add(key);
        }
      }
      missing.push(key);
    }),
  );
  await Promise.all(
    missing.map(async (key) => {
      // A caller's transaction may see uncommitted rows. Never publish those into the shared cache.
      if (!options.db && !unreadableCacheKeys.has(key)) fills.set(key, await claimCacheFill(REDIS_KEY(key), observed.get(key) ?? null));
    }),
  );
  if (missing.length > 0) {
    const db = options.db ?? sql;
    const rows = await db<StoredRow[]>`SELECT key, value FROM settings.entries WHERE key = ANY(${toPgTextArray(missing)}::text[])`;
    const byKey = new Map(rows.map((row) => [row.key, row]));
    await Promise.all(
      missing.map(async (key) => {
        const row = byKey.get(key);
        if (!row) {
          if (!options.db) await completeCacheFill(REDIS_KEY(key), fills.get(key) ?? null, MISSING_SETTING, REDIS_TTL_SEC);
          return;
        }
        try {
          const value = await decryptValue(row.value);
          const def = SETTINGS_MAP.get(key);
          const validated = def ? validateSettingValue(def, value) : { ok: true as const, value };
          if (!validated.ok) throw new SettingUnreadableError(key);
          result.set(key, validated.value);
          const cachedValue = def?.kind === "secret" ? await encodeSecretCache(key, validated.value) : JSON.stringify(validated.value);
          if (!options.db) await completeCacheFill(REDIS_KEY(key), fills.get(key) ?? null, cachedValue, REDIS_TTL_SEC);
        } catch {
          if (options.strict) throw new SettingUnreadableError(key);
          /* Preserve legacy undecryptable-row fallback behavior. */
        }
      }),
    );
  }
  for (const key of keys) if (!result.has(key)) result.set(key, resolveFallback(SETTINGS_MAP.get(key)));
  return result;
};

/**
 * Stored state is per process (APP_SECRET); secret cache entries also require it.
 * State reads go directly to Postgres without reading or filling the cache;
 * value reads (`get`, snapshot) keep using the cache.
 */
export const readStates = async (keys: readonly string[], db: SqlClient = sql): Promise<Map<string, SettingRead>> => {
  const result = new Map<string, SettingRead>();
  if (keys.length === 0) return result;
  connections();
  const snapshotKeys = [...new Set(keys.flatMap((key) => [key, ...settingOwners(key).map((owner) => owner.key)]))];
  const rows = await db<StoredRow[]>`SELECT key, value FROM settings.entries WHERE key = ANY(${toPgTextArray(snapshotKeys)}::text[])`;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const resolve = async (key: string) => {
    const row = byKey.get(key);
    const def = SETTINGS_MAP.get(key);
    if (!row) return resolveFallback(def);
    const raw = await decryptValue(row.value);
    const checked = def ? validateSettingValue(def, unwrapSettingValue(key, raw)) : { ok: true as const, value: raw };
    if (!checked.ok) throw new SettingUnreadableError(key);
    return checked.value;
  };
  for (const key of keys) {
    const row = byKey.get(key);
    const def = SETTINGS_MAP.get(key);
    result.set(key, { stored: row ? "unreadable" : "none", value: resolveFallback(def) });
    if (!row) continue;
    try {
      const raw = await decryptValue(row.value);
      const bound = await resolveBoundSetting(key, raw, resolve);
      const validated = def ? validateSettingValue(def, bound.value) : { ok: true as const, value: bound.value };
      if (validated.ok)
        result.set(key, { stored: "readable", value: validated.value, ...(bound.mismatch ? { bindingMismatch: true } : {}) });
    } catch {
      // Keep this process's fallback without changing the stored row or cache.
    }
  }
  return result;
};

/**
 * Get every known setting key (across all registered defs).
 * Used by snapshot loader to determine what to bulk-read.
 */
export const allKnownKeys = (): string[] => SETTINGS.map((d) => d.key);

// Retain the prior SMTP configuration for one release so operators can roll back.
const retainedLegacyKeys = ["smtp_host", "smtp_port", "from", "user", "password"].map((key) => `mail.noreply.${key}`);

const knownKeysWith = (extraKnownKeys: readonly string[]) =>
  Array.from(new Set([...allKnownKeys(), ...retainedLegacyKeys, ...extraKnownKeys]));

export const listLegacyKeys = async (extraKnownKeys: readonly string[] = []): Promise<LegacySettingRow[]> => {
  connections();
  const knownKeys = knownKeysWith(extraKnownKeys);
  const rows = await sql<LegacyStoredRow[]>`
    SELECT key, value, updated_at
    FROM settings.entries
    WHERE NOT (key = ANY(${toPgTextArray(knownKeys)}::text[]))
    ORDER BY updated_at DESC NULLS LAST, key ASC
  `;

  const legacy: LegacySettingRow[] = [];
  for (const row of rows) {
    let decryptable = true;
    try {
      await decryptValue(row.value);
    } catch {
      decryptable = false;
    }
    legacy.push({
      key: row.key,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      decryptable,
    });
  }
  return legacy;
};

export const deleteLegacyKeys = async (extraKnownKeys: readonly string[] = []): Promise<{ deleted: string[] }> => {
  const knownKeys = knownKeysWith(extraKnownKeys);
  const rows = await sql<{ key: string }[]>`
    DELETE FROM settings.entries
    WHERE NOT (key = ANY(${toPgTextArray(knownKeys)}::text[]))
    RETURNING key
  `;
  const deleted = rows.map((row) => row.key);
  if (deleted.length > 0) await (await requestCacheRedis()).del(...deleted.map(REDIS_KEY));
  return { deleted };
};

/** Serialize a setting and every value it discards, including missing rows. */
export const lockSettingChanges = async (tx: SqlClient, key: string): Promise<void> => {
  const owners = SETTINGS.filter(
    (def) =>
      (def.key === key && ["app.url", "user.session.shared_workstation_idle_minutes"].includes(key)) ||
      (def.resetOnChange?.length && (def.key === key || def.resetOnChange.includes(key))),
  );
  for (const owner of owners.sort((a, b) => a.key.localeCompare(b.key)))
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`settings.change:${owner.key}`}, 0))`;
};

/** Keep an empty row so environment bootstrap cannot restore discarded access. */
export const resetChangedSettings = async (
  tx: SqlClient,
  key: string,
  value: unknown,
  preserve: ReadonlySet<string> = new Set(),
  prior?: SettingRead,
): Promise<void> => {
  const def = SETTINGS_MAP.get(key);
  if (key === "app.url") {
    const previous = prior ?? (await readKeyState(key, tx));
    const host = (input: unknown) => {
      try {
        return typeof input === "string" ? resolveWebAuthnRp({ appUrl: input, appName: "" }).rpID : null;
      } catch {
        return null;
      }
    };
    if (previous.stored === "unreadable" || host(previous.value) !== host(value)) {
      const [column] = await tx`SELECT pg_get_expr(d.adbin,d.adrelid) AS default_value FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=to_regclass('auth.webauthn_credentials') AND a.attname='rp_id' AND NOT a.attisdropped`;
      if (column) {
        // Old processes omit this column even after the host change. Their keys remain unknown too.
        if (column.default_value !== "''::text") {
          const [limit] = await tx`SELECT current_setting('lock_timeout') AS value`;
          await tx`SELECT set_config('lock_timeout','2s',true)`;
          await withTableLock(tx, "auth.webauthn_credentials", async (ddl) => {
            await ddl`ALTER TABLE auth.webauthn_credentials ALTER COLUMN rp_id SET DEFAULT ''`;
          });
          await tx`SELECT set_config('lock_timeout',${limit!.value},true)`;
        }
        await tx`UPDATE auth.webauthn_credentials SET rp_id='' WHERE rp_id IS NULL`;
      }
    }
  }
  if (key === "user.session.shared_workstation_idle_minutes" && typeof value === "number") {
    const previous = prior ?? (await readKeyState(key, tx));
    if (previous.value !== value) {
      const [source] = await tx<
        { ready: boolean }[]
      >`SELECT to_regprocedure('auth.reschedule_room_idle_deadlines(integer)') IS NOT NULL AS ready`;
      if (source?.ready) await tx`SELECT auth.reschedule_room_idle_deadlines(${Math.floor(value * 60)}::integer)`;
    }
  }
  if (!def?.resetOnChange?.length) return;
  const previous = prior ?? (await readKeyState(key, tx));
  if (previous.stored !== "unreadable" && JSON.stringify(previous.value) === JSON.stringify(value)) return;
  for (const target of def.resetOnChange) {
    if (preserve.has(target)) continue;
    const targetDef = SETTINGS_MAP.get(target);
    if (!targetDef) throw new Error(`Unknown setting: ${target}`);
    const empty = await encryptValue(targetDef.default);
    await tx`
      INSERT INTO settings.entries (key, value, updated_at) VALUES (${target}, ${empty}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
    `;
  }
};

/**
 * Encrypt the value, upsert the DB row, invalidate the Redis key.
 *
 * Validate new values and refuse to overwrite unreadable stored rows unless
 * the caller explicitly replaces them. The row check and write share a transaction.
 * Lock with a no-op UPDATE so ROW EXCLUSIVE is acquired before the row lock,
 * preserving lock order with table-level SHARE locks (#1303 review).
 * A caller passing `db` owns cache invalidation after commit.
 */
export const writeKey = async (key: string, value: unknown, db?: SqlClient, options?: { replaceUnreadable?: boolean }): Promise<void> => {
  const def = SETTINGS_MAP.get(key);
  if (!def) throw new Error(`Unknown setting: ${key}`);
  const validated = validateSettingInput(def, value);
  // What is wrong with a template is worded for its field. Here no field names the setting, so the error does.
  if (!validated.ok) throw new Error(def.kind === "template" ? `${getSettingLabel(def)}: ${validated.error}` : validated.error);

  const storedValue =
    def.kind === "image" && typeof validated.value === "string" ? stripImageDataUrlMetadata(validated.value) : validated.value;
  const write = async (tx: SqlClient) => {
    if (touchesLegalDocuments([key])) await lockLegalDocuments(tx);
    await lockSettingChanges(tx, key);
    await resetChangedSettings(tx, key, validated.value);
    const encrypted = await encryptValue(
      await bindSettingValue(key, storedValue, async (owner) => {
        const state = await readKeyState(owner, tx);
        if (state.stored === "unreadable") throw new SettingUnreadableError(owner);
        return state.value;
      }),
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      let [row] = await tx<{ value: string }[]>`UPDATE settings.entries SET value = value WHERE key = ${key} RETURNING value`;
      if (!row) {
        const inserted = await tx<{ key: string }[]>`
          INSERT INTO settings.entries (key, value, updated_at)
          VALUES (${key}, ${encrypted}, now())
          ON CONFLICT (key) DO NOTHING RETURNING key
        `;
        if (inserted.length > 0) return;
        // A concurrent insert can win after the missing-row read; lock and check its value before updating.
        [row] = await tx<{ value: string }[]>`UPDATE settings.entries SET value = value WHERE key = ${key} RETURNING value`;
        if (!row) continue;
      }
      if (options?.replaceUnreadable !== true) {
        let readable = false;
        try {
          readable = validateSettingValue(def, unwrapSettingValue(key, await decryptValue(row.value))).ok;
        } catch {
          // Only the key is exposed by the recovery error.
        }
        if (!readable) throw new SettingUnreadableError(key);
      }
      await tx`
        UPDATE settings.entries SET value = ${encrypted}, updated_at = now() WHERE key = ${key}
      `;
      return;
    }
    throw new Error(`Could not write setting "${key}" after 3 attempts`);
  };
  if (db) await write(db);
  else
    await sql.begin(async (tx) => {
      await write(tx);
    });

  // Passing a transaction means the caller owns invalidation, because the row
  // is not visible to anyone else until they commit.
  if (!db) await invalidateSettingsCache([key]);
};

/** Delete the DB row and invalidate Redis. With `db`, the caller owns post-commit invalidation. */
export const deleteKey = async (key: string, db?: SqlClient): Promise<void> => {
  const def = SETTINGS_MAP.get(key);
  // Keep the new source mapping durable when an older release cleans up keys
  // it does not know. A current reset writes the default instead of deleting it.
  if (key === "freeipa.admin_groups") return writeKey(key, resolveFallback(def), db, { replaceUnreadable: true });
  const remove = async (tx: SqlClient) => {
    if (touchesLegalDocuments([key])) await lockLegalDocuments(tx);
    await lockSettingChanges(tx, key);
    await resetChangedSettings(tx, key, resolveFallback(def));
    await tx`DELETE FROM settings.entries WHERE key = ${key}`;
  };
  if (db) await remove(db);
  else
    await sql.begin(async (tx) => {
      await remove(tx);
    });
  if (!db) await invalidateSettingsCache([key]);
};

/** Clear only registered settings, never sessions, signing keys or rate limits. */
export const invalidateSettingsCacheForAdmin = async (actor: User | undefined, extraKnownKeys: readonly string[] = []): Promise<void> => {
  if (!actor || !hasRole(actor, "admin")) throw new HTTPException(403, { message: "Administrator access required" });
  await invalidateSettingsCache(knownKeysWith(extraKnownKeys));
};
