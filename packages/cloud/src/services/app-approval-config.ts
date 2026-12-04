import type { SQL } from "bun";
import { env } from "../config/env";
import { sql } from "../runtime/clients";
import { publicCloudOrigin } from "../shared/app-url";
import { CORE_SETTINGS } from "./settings/core-settings";
import { decryptValue } from "./settings/crypto";

export class AppApprovalError extends Error {
  constructor(
    public code:
      | "UNAVAILABLE"
      | "FORBIDDEN"
      | "REAUTHENTICATE"
      | "INVALID_REQUEST"
      | "CONFLICT"
      | "LIMIT_REACHED"
      | "LAST_ADMIN"
      | "SIGN_IN_METHOD_UNAVAILABLE",
    public status: 400 | 403 | 404 | 409 | 429 | 503,
  ) {
    super(code);
  }
}
const reject = (code: AppApprovalError["code"], status: AppApprovalError["status"]): never => {
  throw new AppApprovalError(code, status);
};
export type AppApprovalConfig = { issuer: string; appOrigin: string; enabled: boolean; adminPairing: boolean; label?: string };
export const readAppApprovalConfig = async (db: SQL = sql, requireAppOrigin = true): Promise<AppApprovalConfig> => {
  const rows = await db<
    { key: string; value: string }[]
  >`SELECT key, value FROM settings.entries WHERE key IN ('app.url','app.name','user.app_approval.label','user.app_approval.enabled','user.app_approval.origin','user.app_approval.admin_pairing')`;
  const values = new Map(await Promise.all(rows.map(async (row) => [row.key, await decryptValue(row.value)] as const)));
  const enabled = values.get("user.app_approval.enabled") ?? false;
  const adminPairing = values.get("user.app_approval.admin_pairing") ?? false;
  if (typeof enabled !== "boolean" || typeof adminPairing !== "boolean") return reject("UNAVAILABLE", 503);
  // The issuer is the operator's canonical URL, never the request Host header.
  const rawIssuer = values.get("app.url") ?? env.APP_URL ?? "localhost:3000";
  const rawOrigin = values.get("user.app_approval.origin") ?? CORE_SETTINGS["user.app_approval.origin"].default;
  const origin = (value: unknown) => {
    if (typeof value !== "string") return reject("UNAVAILABLE", 503);
    try {
      const url = new URL(value);
      const development = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
      if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && development)) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== "/"
      )
        return reject("UNAVAILABLE", 503);
      return url.origin;
    } catch {
      return reject("UNAVAILABLE", 503);
    }
  };
  if (typeof rawIssuer !== "string") return reject("UNAVAILABLE", 503);
  let issuer: string;
  try {
    issuer = origin(publicCloudOrigin(rawIssuer));
  } catch {
    return reject("UNAVAILABLE", 503);
  }
  const label = [values.get("user.app_approval.label"), values.get("app.name"), CORE_SETTINGS["app.name"].default]
    .find((value): value is string => typeof value === "string" && !!value.trim())!
    .trim()
    .slice(0, 80);
  if (!enabled) return { issuer, appOrigin: "", enabled: false, adminPairing };
  let appOrigin = "";
  try {
    appOrigin = origin(rawOrigin);
  } catch (error) {
    // Missing setup must not prevent same-origin device inspection/revocation.
    // Pairing, discovery and sign-in still require a valid trusted origin.
    if (requireAppOrigin) throw error;
  }
  return { issuer, appOrigin, enabled, adminPairing, label };
};
