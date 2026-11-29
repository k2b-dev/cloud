import { type AuthContext, getLocale } from "@k2b/cloud/server";
import type { Context } from "hono";
import { ssr } from "../config";
import { pulseMessages } from "../messages";

/**
 * A page of a base that cannot be shown, on the platform's shared error page with the way back to Pulse (the newest
 * base the person can read, or the start). Without access (403) it says so, and names no one: no admins, owners or
 * members, and nothing about the base beyond what its address already says (headless concept v3, image 04).
 */
export const baseError = <T extends AuthContext>(c: Context<T>, status: Parameters<typeof ssr.error>[1]) => {
  const { t } = pulseMessages.resolve([getLocale(c)]);
  return ssr.error(c, status, {
    ...(status === 403 ? { title: t.noBaseAccessTitle, description: t.noBaseAccessDetail } : {}),
    action: { label: t.backToPulse, href: "/app/pulse" },
  });
};
