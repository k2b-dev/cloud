// Frozen from 4e01ae58ef for the rolling-upgrade reproducer. Keep the old loader and its cache timing.
import type { SQL } from "bun";
import { env } from "../../config/env";
import { publicCloudOrigin } from "../../shared/app-url";
import { get as getSetting } from "../settings";
import { decryptValue } from "../settings/crypto";
import { SETTINGS_MAP, validateSettingValue } from "../settings/defaults";
import {
  CLOUD_INTERNAL_OAUTH_JWKS_PATH,
  CLOUD_INVOCATION_JWKS_PATH,
  CLOUD_OAUTH_JWKS_PATH,
  CLOUD_SESSION_JWKS_PATH,
  IDENTITY_REFRESH_TIMEOUT_MS,
} from "./constants";

const RUNTIME_CONFIG_TTL_MS = 60_000;

export type IdentityRuntimeConfig = {
  issuer: string;
  sessionJwksUrl: URL;
  invocationJwksUrl: URL;
  oauthJwksUrl: URL;
  groupsAdmin: string[];
};

let cached: { value: IdentityRuntimeConfig; expiresAt: number } | null = null;
let loading: Promise<IdentityRuntimeConfig> | null = null;

const normalizeGroups = (value: unknown): string[] => {
  if (!Array.isArray(value)) return ["admins"];
  const groups = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  return groups.length > 0 ? groups : ["admins"];
};

/** Transaction-local admin groups for callers that already hold a connection.
 * Never fill the process/settings cache with an uncommitted setting.
 */
export const readIdentityGroupsAdmin = async (db: SQL): Promise<readonly string[]> => {
  const key = "freeipa.groups.admin";
  const def = SETTINGS_MAP.get(key);
  if (!def) throw new Error("Missing identity admin-group setting definition");
  const [row] = await db<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = ${key}`;
  let groups: unknown = def.default;
  if (row) {
    try {
      const validated = validateSettingValue(def, await decryptValue(row.value));
      if (validated.ok) groups = validated.value;
    } catch {
      // Match the settings store's unreadable-row fallback without mutating the row.
    }
  }
  return Object.freeze(normalizeGroups(groups));
};

const resolveCoreJwksUrl = (
  issuer: string,
  path: string,
  transportOrigin = env.CLOUD_IDENTITY_JWKS_ORIGIN ?? env.CLOUD_CORE_INTERNAL_ORIGIN,
): URL => {
  if (!transportOrigin) return new URL(path, issuer);
  const origin = new URL(transportOrigin);
  if (origin.protocol !== "http:" && origin.protocol !== "https:") {
    throw new Error("Core JWKS origin (CLOUD_CORE_INTERNAL_ORIGIN or legacy CLOUD_IDENTITY_JWKS_ORIGIN) must use http or https");
  }
  return new URL(path, origin);
};

export const resolveSessionJwksUrl = (
  issuer: string,
  transportOrigin = env.CLOUD_IDENTITY_JWKS_ORIGIN ?? env.CLOUD_CORE_INTERNAL_ORIGIN,
): URL => resolveCoreJwksUrl(issuer, CLOUD_SESSION_JWKS_PATH, transportOrigin);

export const resolveInvocationJwksUrl = (
  issuer: string,
  transportOrigin = env.CLOUD_IDENTITY_JWKS_ORIGIN ?? env.CLOUD_CORE_INTERNAL_ORIGIN,
): URL => resolveCoreJwksUrl(issuer, CLOUD_INVOCATION_JWKS_PATH, transportOrigin);

export const resolveOAuthJwksUrl = (
  issuer: string,
  transportOrigin = env.CLOUD_OAUTH_JWKS_ORIGIN,
  coreOrigin = env.CLOUD_CORE_INTERNAL_ORIGIN,
): URL => {
  if (!transportOrigin)
    return coreOrigin ? resolveCoreJwksUrl(issuer, CLOUD_INTERNAL_OAUTH_JWKS_PATH, coreOrigin) : new URL(CLOUD_OAUTH_JWKS_PATH, issuer);

  const url = new URL(CLOUD_OAUTH_JWKS_PATH, transportOrigin);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("CLOUD_OAUTH_JWKS_ORIGIN must use http or https");
  }
  return url;
};

const load = async (): Promise<IdentityRuntimeConfig> => {
  const [appUrl, rawGroupsAdmin] = await Promise.all([getSetting<string>("app.url"), getSetting<unknown>("freeipa.groups.admin")]);
  const issuer = publicCloudOrigin(appUrl);
  if (env.NODE_ENV === "production" && new URL(issuer).protocol !== "https:") {
    throw new Error("Cloud identity issuer must use HTTPS in production");
  }
  return {
    issuer,
    sessionJwksUrl: resolveSessionJwksUrl(issuer),
    invocationJwksUrl: resolveInvocationJwksUrl(issuer),
    oauthJwksUrl: resolveOAuthJwksUrl(issuer),
    groupsAdmin: normalizeGroups(rawGroupsAdmin),
  };
};

export const getIdentityRuntimeConfig = async (): Promise<IdentityRuntimeConfig> => {
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;
  if (loading) return loading;
  // Every caller joins this load. Bound it like the signer refresh, so one hung
  // settings read cannot hold back every later caller; the next one starts over.
  const pending = new Promise<IdentityRuntimeConfig>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new DOMException(`Cloud identity settings did not load within ${IDENTITY_REFRESH_TIMEOUT_MS / 1_000} s`, "TimeoutError")),
      IDENTITY_REFRESH_TIMEOUT_MS,
    );
    load()
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  })
    .then((value) => {
      if (loading === pending) cached = { value, expiresAt: Date.now() + RUNTIME_CONFIG_TTL_MS };
      return value;
    })
    .finally(() => {
      if (loading === pending) loading = null;
    });
  loading = pending;
  return pending;
};

export const invalidateIdentityRuntimeConfig = (): void => {
  cached = null;
  loading = null;
};
