import { sql } from "@k2b/cloud";
import { settings } from "@k2b/cloud/services";
import { readStates } from "@k2b/cloud/services/settings";
import type { TransactionSQL } from "bun";
import { z } from "zod";
import {
  DEFAULT_VERSION_RETENTION,
  VERSION_RETENTION_FIELDS,
  VERSION_RETENTION_LIMITS,
  type VersionRetention,
  type VersionRule,
  validVersionNumber,
} from "../contracts";
import { FilesError } from "./errors";
import { CONFIGURATION_KEY, parseStoredConfiguration } from "./stored-configuration";

/**
 * The numbers have a setting of their own beside the configuration. A client that does not know them replaces the
 * whole configuration and never touches them, and so does an older process while a new version rolls out.
 */
export const VERSIONS_KEY = "filesv2.versions";

const numberOf = (field: keyof VersionRetention) =>
  z.number().int().min(VERSION_RETENTION_LIMITS[field].min).max(VERSION_RETENTION_LIMITS[field].max);
const StoredSchema = z.object({
  last: numberOf("last"),
  days: numberOf("days"),
  weeks: numberOf("weeks"),
  months: numberOf("months"),
});

/** Names the first number outside its limits, so the answer is a sentence about that field. */
export const checkVersionNumbers = (versions: VersionRetention): void => {
  for (const field of VERSION_RETENTION_FIELDS) if (!validVersionNumber(field, versions[field])) throw new FilesError(`versions_${field}`);
};

const sameNumbers = (a: VersionRetention, b: VersionRetention) => VERSION_RETENTION_FIELDS.every((field) => a[field] === b[field]);

/**
 * The numbers as this transaction sees them now, straight from the database. Null while the configuration or the numbers
 * cannot be read: nobody knows then what the administrator chose, so nothing may be removed, not even by the defaults.
 */
export async function readVersionNumbers(db: typeof sql = sql): Promise<VersionRetention | null> {
  const states = await readStates([CONFIGURATION_KEY, VERSIONS_KEY], db);
  const configuration = states.get(CONFIGURATION_KEY);
  const versions = states.get(VERSIONS_KEY);
  if (!configuration || !versions || configuration.stored === "unreadable" || versions.stored === "unreadable") return null;
  try {
    parseStoredConfiguration(String(configuration.value));
    return versions.value ? StoredSchema.parse(JSON.parse(String(versions.value))) : DEFAULT_VERSION_RETENTION;
  } catch {
    return null;
  }
}

/**
 * The numbers for a writer that holds the file it wrote. The shared lock lasts until it commits, so a change of the
 * numbers waits for it, and no writer applies old numbers after new ones were saved. Writers never wait for each other.
 */
export async function lockVersionNumbers(tx: typeof sql): Promise<VersionRetention | null> {
  await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('filesv2:version-numbers', 0))`;
  return readVersionNumbers(tx);
}

/**
 * What a change of the numbers locks, before it writes any setting: two changes then never wait for each other in a
 * circle. The pass row comes before the lock of the writers, as nobody who holds that lock waits for the row; it holds
 * back the step that maintenance runs now, and the next step reads the new numbers.
 */
export async function lockVersionChange(tx: TransactionSQL): Promise<void> {
  await tx`SELECT 1 FROM filesv2.version_pass FOR UPDATE`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('filesv2:version-numbers', 0))`;
}

/**
 * Save the numbers in the caller's transaction, null for the defaults, and answer what changed. A change sends the
 * maintenance through every file from the start.
 * With `before`, the numbers the caller has seen, it refuses to replace others. Call it before the transaction writes
 * the configuration: a caller who saw numbers that could not be read saw them beside the configuration as it was.
 */
export async function saveVersionNumbers(
  tx: TransactionSQL,
  next: VersionRetention | null,
  before?: VersionRetention | null,
): Promise<{ from: VersionRetention | null; to: VersionRetention } | null> {
  const to = next ?? DEFAULT_VERSION_RETENTION;
  checkVersionNumbers(to);
  await lockVersionChange(tx);
  const from = await readVersionNumbers(tx);
  if (from && sameNumbers(from, to)) return null;
  if (before !== undefined && !(from && before ? sameNumbers(from, before) : from === before))
    throw new FilesError("versions_changed", 409);
  if (next) await settings.set(VERSIONS_KEY, JSON.stringify(to), tx, { replaceUnreadable: true });
  else await settings.remove(VERSIONS_KEY, tx);
  await tx`UPDATE filesv2.version_pass SET pending = true, after_id = NULL`;
  return { from, to };
}

/** Which rule decides about the versions of a file: on a file server that server's own, in object storage the numbers. */
export const versionRule = async (root: { s3: boolean }): Promise<VersionRule> =>
  root.s3 ? ((await readVersionNumbers()) ?? "paused") : "server";
