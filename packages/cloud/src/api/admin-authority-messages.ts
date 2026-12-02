import type { Context } from "hono";
import { getLocale } from "../server/locale";
import { adminAuthorityErrorMessage } from "../shared/admin-authority-messages";

/** Core owns the display text at its transport boundary, including HTTPException responses. */
export const localizeAdminAuthorityErrors = async (c: Context, next: () => Promise<void>): Promise<void> => {
  await next();
  if (c.res.status < 400 || !c.res.headers.get("content-type")?.includes("application/json")) return;
  const body: unknown = await c.res
    .clone()
    .json()
    .catch(() => null);
  if (!body || typeof body !== "object" || !("code" in body) || typeof body.code !== "string") return;
  const message = adminAuthorityErrorMessage(body.code, getLocale(c));
  if (!message) return;
  const affected =
    "affectedAccounts" in body && Array.isArray(body.affectedAccounts)
      ? body.affectedAccounts.flatMap((account: unknown) => {
          if (!account || typeof account !== "object" || !("uid" in account) || typeof account.uid !== "string") return [];
          return [
            "displayName" in account && typeof account.displayName === "string" && account.displayName
              ? `${account.displayName} (${account.uid})`
              : account.uid,
          ];
        })
      : [];
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  c.res = new Response(JSON.stringify({ ...body, message: affected.length ? `${message} ${affected.join(", ")}.` : message }), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
};
