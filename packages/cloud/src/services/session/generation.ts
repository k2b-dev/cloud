import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { SESSION_GENERATION_COOKIE } from "../../contracts/session-generation";

export { SESSION_GENERATION_COOKIE };

/** About 400 days, the longest lifetime browsers keep a cookie for. */
const GENERATION_MAX_AGE_SECONDS = 400 * 86_400;
export const nextGeneration = (c: Context): void => {
  const value = crypto.randomUUID().replaceAll("-", "");
  // Not Secure: it holds no secret, and a browser that refuses a Secure cookie over plain http (WebKit) would never
  // store it, so its early-fetched pages would never commit. A forged value only makes swaps load documents.
  setCookie(c, SESSION_GENERATION_COOKIE, value, {
    sameSite: "Lax",
    maxAge: GENERATION_MAX_AGE_SECONDS,
    path: "/",
  });
};
/**
 * The session generation a page is rendered under: the one its request carried. A response that sets a new one names
 * the old one, so the page that sets it loads as a document, never one the browser did not store (a `Secure` cookie
 * over plain http, which WebKit refuses).
 */
export const sessionGeneration = (c: Context): string | undefined => getCookie(c, SESSION_GENERATION_COOKIE);
