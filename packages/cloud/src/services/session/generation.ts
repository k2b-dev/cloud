import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { env } from "../../config/env";
import { SESSION_GENERATION_COOKIE } from "../../contracts/session-generation";

export { SESSION_GENERATION_COOKIE };

/** About 400 days, the longest lifetime browsers keep a cookie for. */
const GENERATION_MAX_AGE_SECONDS = 400 * 86_400;
const generations = new WeakMap<Context, string>();
export const nextGeneration = (c: Context): void => {
  const value = crypto.randomUUID().replaceAll("-", "");
  generations.set(c, value);
  setCookie(c, SESSION_GENERATION_COOKIE, value, {
    secure: !env.IS_DEVELOPMENT,
    sameSite: "Lax",
    maxAge: GENERATION_MAX_AGE_SECONDS,
    path: "/",
  });
};
/** The session generation a response belongs to: a new one this response sets, else the request's. */
export const sessionGeneration = (c: Context): string | undefined => generations.get(c) ?? getCookie(c, SESSION_GENERATION_COOKIE);
