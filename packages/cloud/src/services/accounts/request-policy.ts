import { sql } from "../../runtime/clients";
import { DIRECTORY_SOURCE } from "../account-source/operations";
import { decryptValue } from "../settings/crypto";

const decodePolicy = async (stored: string | null | undefined) => {
  if (!stored) return false;
  const value: unknown = await decryptValue(stored);
  if (typeof value !== "boolean") throw new Error("Invalid account request policy");
  return value;
};

/** Read durable policy so disabling new requests is not delayed by the settings cache. */
export const accountRequestsEnabled = async (db: typeof sql = sql): Promise<boolean> => {
  const [row] = await db<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = 'user.account_requests.enabled'`;
  return decodePolicy(row?.value);
};

/**
 * Whether Core takes new account requests, in one statement: the durable policy allows them and Core still owns the
 * directory source. Once an application owns it, Core refuses new requests (the insert's trigger decides).
 */
export const accountRequestsOpen = async (db: typeof sql = sql): Promise<boolean> => {
  const [row] = await db<{ value: string | null; owned: boolean | null }[]>`SELECT
      (SELECT value FROM settings.entries WHERE key = 'user.account_requests.enabled') AS value,
      (SELECT app_owned FROM auth.sources WHERE id = ${DIRECTORY_SOURCE}) AS owned`;
  return !row?.owned && (await decodePolicy(row?.value));
};
