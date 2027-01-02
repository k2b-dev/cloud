import type { SQL } from "bun";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { env } from "../config/env";
import { APP_LOGIN_CONTEXT_BROWSERS, APP_LOGIN_CONTEXT_OSES } from "../contracts/app-approval";
import { sql } from "../runtime/clients";
import { type BrowserCode, type OsCode, truncateUtf8 } from "../server/request-context";
import { logger } from "./logging";

export const SIGN_IN_METHODS = [
  "password",
  "passkey",
  "email_code",
  "cloud_login",
  "password_reset",
  "expired_password",
  "admin_token",
] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];
export type NewBrowserSignInNotice = {
  browserId: string;
  userId: string;
  firstName: string | null;
  browser: BrowserCode;
  os: OsCode;
  country: string | null;
  city: string | null;
  signedInAt: string;
  method: SignInMethod;
  device: string | null;
  locale: string | null;
};
export type NewBrowserSignInNotifier = (notice: NewBrowserSignInNotice) => Promise<unknown>;
const log = logger("known-browsers");
const noticeSnapshot = z.object({
  browser: z.enum(APP_LOGIN_CONTEXT_BROWSERS),
  os: z.enum(APP_LOGIN_CONTEXT_OSES),
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .nullable(),
  city: z.string().max(96).nullable(),
  signedInAt: z.string().datetime(),
  method: z.enum(SIGN_IN_METHODS),
  device: z.string().min(1).max(80).nullable(),
  locale: z.string().min(1).max(35).nullable(),
});

/** The greeting name, as the notice carries it: trimmed and at most 100 characters; profile names have no length limit. */
export const noticeFirstName = (name: string | null | undefined): string | null =>
  Array.from(name?.trim() ?? "")
    .slice(0, 100)
    .join("")
    .trim() || null;

export const KNOWN_BROWSER_LIMITS = {
  retentionDays: 90,
  browsersPerAccount: 100,
  countriesPerAccount: 50,
  introDays: 14,
  newDays: 7,
  noticeBatch: 100,
  cleanupBatch: 1000,
  cleanupBatchesPerRun: 10,
} as const;
const DAY_MS = 86_400_000;
const cutoffAt = (now: Date) => new Date(now.getTime() - KNOWN_BROWSER_LIMITS.retentionDays * DAY_MS);
const cookieName = (development: boolean) => (development ? "cloud_browser" : "__Host-cloud_browser");
const validCookie = (value: string | undefined): value is string =>
  value !== undefined && value.length === 43 && /^[A-Za-z0-9_-]{43}$/.test(value);

export const readBrowserCookie = (c: Context, development = env.IS_DEVELOPMENT): string | null => {
  const value = getCookie(c, cookieName(development));
  return validCookie(value) ? value : null;
};
export const newBrowserCookie = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
export const setBrowserCookie = (c: Context, value: string, development = env.IS_DEVELOPMENT): void => {
  setCookie(c, cookieName(development), value, {
    httpOnly: true,
    secure: !development,
    sameSite: "Strict",
    path: "/",
    maxAge: KNOWN_BROWSER_LIMITS.retentionDays * 86_400,
  });
};

/** SHA-256 over canonical UUID text followed immediately by the cookie text; stored as raw bytea. */
export const browserHash = (userId: string, cookie: string): Buffer =>
  new Bun.CryptoHasher("sha256").update(userId.toLowerCase()).update(cookie).digest();

type SignIn = {
  userId: string;
  cookie: string;
  firstName: string | null;
  method: SignInMethod;
  device: string | null;
  locale: string | null;
  browser: BrowserCode;
  os: OsCode;
  country: string | null;
  city: string | null;
  now: Date;
  announce: boolean;
};

/** Caller holds the existing session issuance lock on this account's auth.users row. */
export const rememberSignIn = async (tx: SQL, input: SignIn): Promise<NewBrowserSignInNotice | null> => {
  const { userId, cookie, browser, os, now } = input;
  const country = input.country?.length === 2 && /^[A-Z]{2}$/.test(input.country) ? input.country : null;
  const city = input.city === null ? null : truncateUtf8(input.city, 96);
  const cutoff = cutoffAt(now);
  const [row] = await tx<{ id: string; first_seen_at: Date }[]>`
    INSERT INTO auth.known_browsers (user_id, browser_hash, browser, os, country, city, first_seen_at, last_seen_at, sign_in_method, sign_in_method_at)
    VALUES (${userId}::uuid, ${browserHash(userId, cookie)}, ${browser}, ${os}, ${country}, ${city}, ${now}, ${now}, ${input.method}, ${now})
    ON CONFLICT (user_id, browser_hash) DO UPDATE SET
      browser = EXCLUDED.browser, os = EXCLUDED.os, country = EXCLUDED.country, city = EXCLUDED.city,
      last_seen_at = EXCLUDED.last_seen_at, sign_in_method = EXCLUDED.sign_in_method, sign_in_method_at = EXCLUDED.sign_in_method_at,
      first_seen_at = CASE WHEN known_browsers.last_seen_at <= ${cutoff} THEN EXCLUDED.first_seen_at ELSE known_browsers.first_seen_at END,
      notified_at = CASE WHEN known_browsers.last_seen_at <= ${cutoff} THEN NULL ELSE known_browsers.notified_at END
    RETURNING id, first_seen_at
  `;
  await tx`
    DELETE FROM auth.known_browsers WHERE user_id = ${userId}::uuid AND (
      last_seen_at <= ${cutoff} OR id IN (
        SELECT id FROM auth.known_browsers WHERE user_id = ${userId}::uuid
        ORDER BY last_seen_at DESC, id DESC OFFSET ${KNOWN_BROWSER_LIMITS.browsersPerAccount}
      )
    )
  `;
  if (country) {
    await tx`
      INSERT INTO auth.sign_in_countries (user_id, country, last_seen_at) VALUES (${userId}::uuid, ${country}, ${now})
      ON CONFLICT (user_id, country) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at
    `;
    await tx`
      DELETE FROM auth.sign_in_countries WHERE user_id = ${userId}::uuid AND (
        last_seen_at <= ${cutoff} OR country IN (
          SELECT country FROM auth.sign_in_countries WHERE user_id = ${userId}::uuid
          ORDER BY last_seen_at DESC, country OFFSET ${KNOWN_BROWSER_LIMITS.countriesPerAccount}
        )
      )
    `;
    await tx`UPDATE auth.device_trust_state SET geoip_since = ${now} WHERE id = true AND geoip_since IS NULL`;
  }
  if (!row || row.first_seen_at.getTime() !== now.getTime()) return null;
  if (!input.announce || (await trustState(tx, now)).introActive) {
    await tx`UPDATE auth.known_browsers SET notified_at = ${now}, notice = NULL, notice_attempted_at = NULL WHERE id = ${row.id}::uuid`;
    return null;
  }
  const snapshot = {
    browser,
    os,
    country,
    city,
    signedInAt: now.toISOString(),
    method: input.method,
    device: input.method === "cloud_login" && input.device ? truncateUtf8(input.device, 80) : null,
    locale: input.locale && input.locale.length <= 35 ? input.locale : null,
  };
  await tx`UPDATE auth.known_browsers SET notified_at = NULL, notice = ${JSON.stringify(snapshot)}::text::jsonb, notice_attempted_at = NULL WHERE id = ${row.id}::uuid`;
  return { ...snapshot, browserId: row.id, userId, firstName: input.firstName };
};

/** A failed handoff stays pending. Only the error class enters logs. */
export const announceNewBrowser = async (
  notify: NewBrowserSignInNotifier,
  notice: NewBrowserSignInNotice,
  db: SQL = sql,
): Promise<boolean> => {
  try {
    await notify(notice);
    await db`UPDATE auth.known_browsers SET notified_at = now(), notice = NULL, notice_attempted_at = NULL WHERE id = ${notice.browserId}::uuid AND notified_at IS NULL`;
    return true;
  } catch (error) {
    log.warn("New-browser notice failed", { error: error instanceof Error ? error.name : "UnknownError" });
    // The next batch starts with notices tried least recently, so failing ones cannot hold back the others.
    try {
      await db`UPDATE auth.known_browsers SET notice_attempted_at = now() WHERE id = ${notice.browserId}::uuid AND notified_at IS NULL`;
    } catch {
      // Without the mark the notice keeps its place in the queue; it stays pending either way.
    }
    return false;
  }
};

export const maintainNotices = async (
  db: SQL,
  notify: NewBrowserSignInNotifier,
  { signal, batchSize = KNOWN_BROWSER_LIMITS.noticeBatch }: { signal?: AbortSignal; batchSize?: number } = {},
): Promise<number> => {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error("New-browser notices require a positive batch size");
  signal?.throwIfAborted();
  const rows = await db<{ id: string; user_id: string; notice: unknown; given_name: string | null }[]>`
    SELECT kb.id, kb.user_id, kb.notice, u.given_name FROM auth.known_browsers kb JOIN auth.users u ON u.id = kb.user_id
    WHERE kb.notified_at IS NULL AND kb.notice IS NOT NULL AND kb.last_seen_at > ${cutoffAt(new Date())}
    ORDER BY kb.notice_attempted_at NULLS FIRST, kb.first_seen_at, kb.id LIMIT ${batchSize}
  `;
  let handedOver = 0;
  for (const row of rows) {
    signal?.throwIfAborted();
    const parsed = noticeSnapshot.safeParse(row.notice);
    if (!parsed.success) {
      await db`UPDATE auth.known_browsers SET notified_at = now(), notice = NULL, notice_attempted_at = NULL WHERE id = ${row.id}::uuid AND notified_at IS NULL`;
      log.warn("Invalid new-browser notice discarded", { error: "InvalidSnapshot" });
      continue;
    }
    if (
      await announceNewBrowser(
        notify,
        { ...parsed.data, browserId: row.id, userId: row.user_id, firstName: noticeFirstName(row.given_name) },
        db,
      )
    )
      handedOver++;
  }
  return handedOver;
};

export const findBrowser = async (
  db: SQL,
  { userId, cookie, now }: { userId?: string | null; cookie: string | null; now: Date },
): Promise<{ firstSeenAt: Date } | null> => {
  const id = userId ?? crypto.randomUUID();
  const [row] = await db<{ first_seen_at: Date }[]>`
    SELECT first_seen_at FROM auth.known_browsers
    WHERE user_id = ${id}::uuid AND browser_hash = ${browserHash(id, cookie ?? newBrowserCookie())} AND last_seen_at > ${cutoffAt(now)}
  `;
  return userId && cookie && row ? { firstSeenAt: row.first_seen_at } : null;
};

export type BrowserSignIn = {
  current: boolean;
  isNew: boolean;
  browser: BrowserCode;
  os: OsCode;
  country: string | null;
  city: string | null;
  firstSignInAt: Date;
  latestSignInAt: Date;
  /** The way of the latest sign-in; null when an older version of Cloud stored that sign-in. */
  method: SignInMethod | null;
};

const known = <T extends string>(values: readonly T[], value: string | null): T | null => values.find((item) => item === value) ?? null;

/**
 * Where one account signed in during the last 90 days: this browser first, then by the latest sign-in. For the person's
 * own account page only, so neither the hash, the row's id nor the notice leaves this function.
 *
 * This browser is the one with the cookie. The cookie is `SameSite=Strict`, so a page opened from a link on another site,
 * such as the link in the mail about a new browser, arrives without it. Then the sign-in `sid` names this browser: every
 * sign-in gives the browser and the session the same time, and a session keeps that time when it gets a new id.
 */
export const listBrowsers = async (
  db: SQL,
  { userId, sid, cookie, now }: { userId: string; sid: string; cookie: string | null; now: Date },
): Promise<BrowserSignIn[]> => {
  const [rows, { introActive }] = await Promise.all([
    db<
      {
        has_cookie: boolean;
        has_sign_in: boolean;
        browser: string;
        os: string;
        country: string | null;
        city: string | null;
        first_seen_at: Date;
        last_seen_at: Date;
        sign_in_method: string | null;
      }[]
    >`
      SELECT browser_hash = ${browserHash(userId, cookie ?? newBrowserCookie())} AS has_cookie,
        last_seen_at IS NOT DISTINCT FROM (
          SELECT issued_at FROM auth.session_families WHERE sid = ${sid}::uuid AND user_id = ${userId}::uuid
        ) AS has_sign_in,
        browser, os, country, city, first_seen_at, last_seen_at,
        CASE WHEN sign_in_method_at = last_seen_at THEN sign_in_method END AS sign_in_method
      FROM auth.known_browsers WHERE user_id = ${userId}::uuid AND last_seen_at > ${cutoffAt(now)}
      ORDER BY has_cookie DESC, has_sign_in DESC, last_seen_at DESC, id DESC LIMIT ${KNOWN_BROWSER_LIMITS.browsersPerAccount}
    `,
    trustState(db, now),
  ]);
  const list = rows.map((row, index) => ({
    // only the first row can be this browser, so no two rows ever are
    current: index === 0 && (row.has_cookie || row.has_sign_in),
    row,
  }));
  return list.map(({ current, row }) => ({
    current,
    isNew: !current && !introActive && now.getTime() < row.first_seen_at.getTime() + KNOWN_BROWSER_LIMITS.newDays * DAY_MS,
    browser: known(APP_LOGIN_CONTEXT_BROWSERS, row.browser) ?? "other",
    os: known(APP_LOGIN_CONTEXT_OSES, row.os) ?? "other",
    country: row.country,
    city: row.city?.trim() || null,
    firstSignInAt: row.first_seen_at,
    latestSignInAt: row.last_seen_at,
    method: known(SIGN_IN_METHODS, row.sign_in_method),
  }));
};

export const countrySeen = async (
  db: SQL,
  { userId, country, now }: { userId?: string | null; country: string | null; now: Date },
): Promise<boolean> => {
  const [row] = await db<{ present: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM auth.sign_in_countries
      WHERE user_id = ${userId ?? crypto.randomUUID()}::uuid AND country = ${country} AND last_seen_at > ${cutoffAt(now)}) AS present
  `;
  return Boolean(userId && row?.present);
};

/** Both country facts use the same retention window and one query, including decoys. */
export const countryHistory = async (
  db: SQL,
  { userId, country, now }: { userId?: string | null; country: string | null; now: Date },
): Promise<{ seen: boolean; any: boolean }> => {
  const [row] = await db<{ seen: boolean; any: boolean }[]>`
    SELECT COALESCE(bool_or(country = ${country}), false) AS seen, count(*) > 0 AS "any"
    FROM auth.sign_in_countries WHERE user_id = ${userId ?? crypto.randomUUID()}::uuid AND last_seen_at > ${cutoffAt(now)}
  `;
  return { seen: Boolean(userId && row?.seen), any: Boolean(userId && row?.any) };
};

export const trustState = async (
  db: SQL,
  now: Date,
): Promise<{ startedAt: Date | null; geoipSince: Date | null; introActive: boolean }> => {
  const [row] = await db<{ started_at: Date; geoip_since: Date | null }[]>`
    SELECT started_at, geoip_since FROM auth.device_trust_state WHERE id = true
  `;
  return {
    startedAt: row?.started_at ?? null,
    geoipSince: row?.geoip_since ?? null,
    introActive: !row || now.getTime() < row.started_at.getTime() + KNOWN_BROWSER_LIMITS.introDays * DAY_MS,
  };
};

export const cleanup = async (
  db: SQL,
  {
    now = new Date(),
    signal,
    batchSize = KNOWN_BROWSER_LIMITS.cleanupBatch,
    maxBatches = KNOWN_BROWSER_LIMITS.cleanupBatchesPerRun,
  }: { now?: Date; signal?: AbortSignal; batchSize?: number; maxBatches?: number } = {},
): Promise<{ browsers: number; countries: number }> => {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || !Number.isSafeInteger(maxBatches) || maxBatches < 0)
    throw new Error("Known-browser cleanup requires a positive batch size and a non-negative batch count");
  const cutoff = cutoffAt(now);
  const counts = { browsers: 0, countries: 0 };
  // Cleanup never waits for a sign-in: rows a sign-in holds are skipped (waiting could deadlock with its own
  // eviction of the account's other expired rows), and the outer cutoff re-checks a row refreshed meanwhile.
  // A short batch can therefore mean such a skip; the next run continues the backlog. The batch is a
  // materialized CTE because a locking LIMIT subquery inside IN (...) may run more than once and exceed it.
  for (let batch = 0; batch < maxBatches && !signal?.aborted; batch++) {
    const rows = await db`
      WITH batch AS MATERIALIZED (
        SELECT id FROM auth.known_browsers WHERE last_seen_at <= ${cutoff} ORDER BY last_seen_at LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM auth.known_browsers kb USING batch
      WHERE kb.id = batch.id AND kb.last_seen_at <= ${cutoff} RETURNING kb.id
    `;
    counts.browsers += rows.length;
    if (rows.length < batchSize) break;
  }
  for (let batch = 0; batch < maxBatches && !signal?.aborted; batch++) {
    const rows = await db`
      WITH batch AS MATERIALIZED (
        SELECT user_id, country FROM auth.sign_in_countries WHERE last_seen_at <= ${cutoff} ORDER BY last_seen_at LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM auth.sign_in_countries sc USING batch
      WHERE sc.user_id = batch.user_id AND sc.country = batch.country AND sc.last_seen_at <= ${cutoff} RETURNING sc.user_id
    `;
    counts.countries += rows.length;
    if (rows.length < batchSize) break;
  }
  return counts;
};

/** Core-internal persistence and maintenance; no request surface. */
export const knownBrowsers = { findBrowser, listBrowsers, countrySeen, countryHistory, trustState, cleanup, maintainNotices };
