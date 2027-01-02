/**
 * Settings service — runtime-configurable settings backed by Postgres.
 *
 * Resolution order: DB value -> env fallback -> code default.
 *
 * Custom DB values are encrypted at rest using APP_SECRET. Value reads use
 * Redis cache-aside in `./store.ts` (5-minute TTL); secret cache entries
 * remain encrypted. Stored-state reads use DB.
 * `loadCache()` runs once at boot to normalize legacy rows and bootstrap
 * env-backed entries into Postgres. Startup never replaces an existing row;
 * env bootstrap only fills missing keys.
 */
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "../../runtime/clients";
import { DEPENDENCY_STARTUP_BUDGET_MS } from "../../runtime/startup-budget";
import { expandLegacyCronWeekdayRanges } from "../../shared/cron-schedule-migration";
import { templateProblem, templateProblemMessage } from "../../shared/template-placeholders";
import { requestCacheRedis } from "../request-cache-redis";
import { listStorageBuckets } from "../storage-buckets/rows";
import { bindSettingValue, replaceSettingValue, unwrapSettingValue } from "./binding";
import { decryptValue, encryptValue, getAppSecret } from "./crypto";
import { resolveSettingPresentation, SETTINGS, SETTINGS_MAP, type SettingDef, validateSettingValue } from "./defaults";
import { SECRET_CACHE_FORMAT } from "./secret-cache";
import {
  deleteKey,
  invalidateSettingsCache,
  lockSettingChanges,
  readKey,
  readKeyState,
  readStates,
  resetChangedSettings,
  type SettingRead,
  writeKey,
} from "./store";

type SqlClient = typeof sql;

type StoredRow = { key: string; value: string };
type PendingRow = { value: unknown; originalValue: unknown; originalCiphertext: string };
type NormalizationStats = {
  encryptedLoaded: number;
  normalizedUpdated: number;
  envBootstrapped: number;
  undecryptable: number;
  invalidSkipped: number;
};

const REDIS_KEY = (key: string) => `settings:${key}`;

const isEqual = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

const resolveEnvValue = (def: SettingDef | undefined, mode: "fallback" | "bootstrap"): unknown => {
  let raw: unknown;
  try {
    raw = mode === "fallback" ? def?.envFallback?.() : def?.envBootstrap?.();
  } catch {
    console.warn(`[settings] ignoring invalid ${mode} value for "${def?.key}"`);
    return undefined;
  }
  if (!def || raw === undefined) return undefined;

  const validated = validateSettingValue(def, raw);
  if (!validated.ok) {
    console.warn(`[settings] ignoring invalid ${mode} value for "${def.key}": ${validated.error}`);
    return undefined;
  }

  return validated.value;
};

const shouldBootstrapValue = (def: SettingDef, value: unknown): boolean => {
  if (value === undefined || value === null) return false;

  switch (def.kind) {
    case "boolean":
      return value === true;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string_list":
    case "number_list":
      return Array.isArray(value) && (value.length > 0 || def.envVariable !== undefined);
    default:
      return typeof value === "string" && value.trim().length > 0;
  }
};

const normalizeStoredEntries = async (): Promise<{
  rows: Array<{ key: string; value: unknown }>;
  storedKeys: Set<string>;
  stats: NormalizationStats;
}> => {
  const rows = await sql<StoredRow[]>`SELECT key, value FROM settings.entries`;
  const storedKeys = new Set(rows.map((row) => row.key));
  const stats: NormalizationStats = {
    encryptedLoaded: 0,
    normalizedUpdated: 0,
    envBootstrapped: 0,
    undecryptable: 0,
    invalidSkipped: 0,
  };
  const pendingRows = new Map<string, PendingRow>();

  for (const row of rows) {
    try {
      const value = await decryptValue(row.value);
      pendingRows.set(row.key, { value: unwrapSettingValue(row.key, value), originalValue: value, originalCiphertext: row.value });
      stats.encryptedLoaded += 1;
    } catch {
      // An unreadable value is not a missing value (#1295). Usually this
      // process runs with another APP_SECRET than the writer; applications
      // with the right key still read this row. Keep its key in `storedKeys`
      // so env bootstrap never replaces it, and never log the value.
      console.warn(
        `[settings] cannot decrypt stored value for "${row.key}" with this APP_SECRET; keeping the row unchanged, reads use the environment fallback or default`,
      );
      stats.undecryptable += 1;
    }
  }

  const normalized: Array<{ key: string; value: unknown }> = [];

  for (const [key, row] of pendingRows.entries()) {
    const def = SETTINGS_MAP.get(key);
    if (!def) {
      console.warn(`[settings] skipping unknown stored key "${key}"`);
      stats.invalidSkipped += 1;
      continue;
    }

    // Normalize legacy stored cron rows once, through the existing encrypted CAS/cache invalidation path.
    const candidate = def.kind === "cron" && typeof row.value === "string" ? expandLegacyCronWeekdayRanges(row.value) : row.value;
    const validated = validateSettingValue(def, candidate);
    if (!validated.ok) {
      console.warn(`[settings] skipping invalid value for "${key}": ${validated.error}`);
      stats.invalidSkipped += 1;
      continue;
    }

    normalized.push({ key, value: validated.value });

    if (!isEqual(row.value, validated.value)) {
      const encryptedValue = await encryptValue(replaceSettingValue(key, row.originalValue, validated.value));
      const updated = await sql<{ key: string }[]>`
        UPDATE settings.entries SET value = ${encryptedValue}, updated_at = now()
        WHERE key = ${key} AND value = ${row.originalCiphertext}
        RETURNING key
      `;
      if (updated.length > 0) {
        await (await requestCacheRedis()).del(REDIS_KEY(key));
        stats.normalizedUpdated += 1;
      }
    }
  }

  return { rows: normalized, storedKeys, stats };
};

const bootstrapEnvBackedEntries = async (config: {
  rows: Array<{ key: string; value: unknown }>;
  storedKeys: Set<string>;
  stats: NormalizationStats;
}): Promise<Array<{ key: string; value: unknown }>> => {
  const rowsByKey = new Map(config.rows.map((row) => [row.key, row.value]));

  const imported = new Set<string>();
  await sql.begin(async (tx) => {
    // Import access before its endpoint regardless of declaration order.
    const definitions = [...SETTINGS].sort((a, b) => Number(Boolean(a.resetOnChange?.length)) - Number(Boolean(b.resetOnChange?.length)));
    for (const def of definitions) {
      // Existing rows block bootstrap even if unreadable, unknown, or invalid.
      if (config.storedKeys.has(def.key)) continue;
      let envValue = resolveEnvValue(def, "bootstrap");
      if (!shouldBootstrapValue(def, envValue)) continue;
      await lockSettingChanges(tx, def.key);
      let bindingRefused = false;
      // Do not import access from an environment that names other endpoints.
      for (const owner of SETTINGS.filter((owner) => owner.resetOnChange?.includes(def.key))) {
        const current = await readKeyState(owner.key, tx);
        const expected = resolveEnvValue(owner, "bootstrap") ?? resolveEnvValue(owner, "fallback") ?? owner.default;
        if (current.stored !== "none" && (current.stored === "unreadable" || !isEqual(current.value, expected))) {
          envValue = def.default;
          bindingRefused = true;
        }
      }
      const prior = def.resetOnChange?.length ? await readKeyState(def.key, tx) : undefined;
      const encryptedValue = await encryptValue(
        bindingRefused
          ? envValue
          : await bindSettingValue(def.key, envValue, async (owner) => {
              const current = await readKeyState(owner, tx);
              const ownerDef = SETTINGS_MAP.get(owner);
              if (current.stored === "unreadable") throw new Error(`Cannot bind setting to unreadable ${owner}`);
              return current.stored === "none" ? (resolveEnvValue(ownerDef, "bootstrap") ?? current.value) : current.value;
            }),
      );
      const inserted = await tx<{ key: string }[]>`
        INSERT INTO settings.entries (key, value, updated_at)
        VALUES (${def.key}, ${encryptedValue}, now())
        ON CONFLICT (key) DO NOTHING
        RETURNING key
      `;
      if (inserted.length === 0) continue;
      // A newly bootstrapped endpoint must not inherit previously stored access.
      // Values imported together belong to the same environment configuration.
      await resetChangedSettings(tx, def.key, envValue, imported, prior);
      imported.add(def.key);
      rowsByKey.set(def.key, envValue);
    }
  });
  await Promise.all(
    [...imported].map(async (key) =>
      (await requestCacheRedis()).del(REDIS_KEY(key), ...(SETTINGS_MAP.get(key)?.resetOnChange ?? []).map(REDIS_KEY)),
    ),
  );
  config.stats.envBootstrapped += imported.size;

  return [...rowsByKey.entries()].map(([key, value]) => ({ key, value }));
};

const CACHE_FORMAT_KEY = "settings-cache:format";
const CACHE_FORMAT = `encrypted-${SECRET_CACHE_FORMAT}`;
const startupRetryable = (error: unknown): boolean => {
  if (!error || typeof error !== "object" || !("code" in error) || typeof error.code !== "string") return false;
  return (
    [
      "ECONNREFUSED",
      "ECONNRESET",
      "ETIMEDOUT",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ERR_REDIS_CONNECTION_CLOSED",
      "ERR_REDIS_CONNECTION_TIMEOUT",
    ].includes(error.code) ||
    (error.code === "ERR_REDIS_SERVER_ERROR" &&
      "message" in error &&
      typeof error.message === "string" &&
      /^-?LOADING\b/.test(error.message))
  );
};
const loadCacheOnce = async (): Promise<void> => {
  getAppSecret();
  const redis = await requestCacheRedis();
  // A prior startup attempt may have exhausted the native reconnect budget.
  if (!redis.connected) await redis.connect();
  // Mark only a completed sweep; a lost marker safely repeats the cleanup.
  if ((await redis.get(CACHE_FORMAT_KEY)) !== CACHE_FORMAT) {
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redis.scan(cursor, "MATCH", "settings:*", "COUNT", 1000);
      cursor = nextCursor;
      if (keys.length > 0) await redis.del(...keys);
    } while (cursor !== "0");
    await redis.set(CACHE_FORMAT_KEY, CACHE_FORMAT);
  }
  const { rows, storedKeys, stats } = await normalizeStoredEntries();
  const bootstrappedRows = await bootstrapEnvBackedEntries({ rows, storedKeys, stats });
  // A prior attempt may have committed its DB changes before invalidation failed.
  // Reconcile readable registered keys again, including across process restarts.
  await invalidateSettingsCache(bootstrappedRows.map((row) => row.key));

  console.log(
    `[settings] loaded ${bootstrappedRows.length} custom setting(s) (${stats.encryptedLoaded} encrypted, ${stats.normalizedUpdated} normalized, ${stats.envBootstrapped} env-bootstrapped, ${stats.undecryptable} undecryptable, ${stats.invalidSkipped} skipped)`,
  );
};

/** Always attempt startup once; only recovery retries consume the shared allowance. */
export async function loadCache(signal = AbortSignal.timeout(DEPENDENCY_STARTUP_BUDGET_MS)): Promise<void> {
  for (;;) {
    try {
      await loadCacheOnce();
      return;
    } catch (error) {
      if (!startupRetryable(error)) throw error;
      const exhausted = () => new Error("Valkey did not recover within the settings startup allowance", { cause: error });
      if (signal.aborted) throw exhausted();
      console.warn("[settings] Valkey is not ready; waiting before completing startup");
      try {
        await delay(1_000, undefined, { signal });
      } catch {
        throw exhausted();
      }
    }
  }
}

/**
 * Read a setting via Redis cache-aside (always within Redis-TTL
 * fresh). Resolution: Redis cache → Postgres → env-fallback → code default.
 */
export async function get<T = unknown>(key: string): Promise<T> {
  return readKey(key) as Promise<T>;
}

/**
 * Write a setting. Pass `db` to run inside a caller's transaction — then the
 * caller must call
 * `invalidateSettingsCache` once it commits.
 */
export async function set(key: string, value: unknown, db?: SqlClient, options?: { replaceUnreadable?: boolean }): Promise<void> {
  await writeKey(key, value, db, options);
}

export async function read(key: string, db?: SqlClient): Promise<SettingRead> {
  return readKeyState(key, db);
}

export async function remove(key: string, db?: SqlClient): Promise<void> {
  await deleteKey(key, db);
}

import type { SettingEntry } from "../../contracts/shared";

export type { SettingEntry } from "../../contracts/shared";
export type { SettingRead, StoredSettingState } from "./store";
export { invalidateSettingsCache, readStates, SettingUnreadableError } from "./store";

/** What is wrong with a stored template, in words. Nothing stored is changed. */
const storedTemplateProblem = (def: SettingDef, value: unknown, locale?: string): string | undefined => {
  if (def.kind !== "template" || typeof value !== "string") return undefined;
  const problem = templateProblem(value, def.templateVars);
  return problem ? templateProblemMessage(problem, locale) : undefined;
};

export async function getAll(locale?: string): Promise<SettingEntry[]> {
  const allKeys = SETTINGS.map((def) => def.key);
  const values = await readStates(allKeys);
  const storageBuckets = SETTINGS.some((def) => def.kind === "storage_bucket") ? await listStorageBuckets() : undefined;
  const versions = await sql<
    { key: string; updated_at: Date; updated_by: string | null; name: string | null }[]
  >`SELECT e.key,e.updated_at,e.updated_by,COALESCE(NULLIF(u.display_name,''),u.uid) AS name FROM settings.entries e LEFT JOIN auth.users u ON u.id=e.updated_by`;

  return SETTINGS.map((def) => {
    const presentation = resolveSettingPresentation(def, locale);
    const { value, stored } = values.get(def.key)!;
    const isCustom = stored !== "none";
    const envFallback = resolveEnvValue(def, "fallback");
    const resetValue = envFallback ?? def.default;

    return {
      updatedAt: versions.find((row) => row.key === def.key)?.updated_at.toISOString() ?? null,
      updatedBy: (() => {
        const row = versions.find((row) => row.key === def.key);
        return row?.updated_by ? { id: row.updated_by, name: row.name ?? row.updated_by } : null;
      })(),
      key: def.key,
      label: presentation.label,
      kind: def.kind,
      description: presentation.description ?? "",
      placeholder: presentation.placeholder,
      group: def.group,
      value,
      default: def.default,
      resetValue: def.kind === "secret" ? "" : resetValue,
      valueSource: stored === "readable" ? "custom" : envFallback === undefined ? "default" : "env",
      resetValueSource: envFallback === undefined ? "default" : "env",
      isCustom,
      unreadable: stored === "unreadable",
      templateProblem: stored === "unreadable" ? undefined : storedTemplateProblem(def, value, locale),
      templateVars: "templateVars" in def ? def.templateVars : undefined,
      options: presentation.options,
      storageBuckets: def.kind === "storage_bucket" ? storageBuckets : undefined,
      min: "min" in def ? def.min : undefined,
      max: "max" in def ? def.max : undefined,
    };
  });
}
