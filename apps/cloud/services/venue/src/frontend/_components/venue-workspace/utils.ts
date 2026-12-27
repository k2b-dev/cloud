import { dates } from "@k2b/stdlib";
import { img } from "@k2b/stdlib/browser";
import type { DateRangeValue } from "@k2b/ui";
import type { DateOverride, OpeningRule, ShiftTemplate, UpcomingSlot, Venue } from "../../../contracts";

const MAX_BANNER_LONGEST_SIDE = 1600;

export const timeZoneDateConfig = (timeZone: string, locale?: string) => ({ timeZone, locale, weekStartsOn: 1 as const });
const QUARTER_HOUR_MS = 15 * 60_000;
/** `now` rounded up to the next quarter hour; every real time zone offset is a whole number of quarter hours. */
export const nextQuarterHour = (now: Date): Date => new Date(Math.ceil(now.getTime() / QUARTER_HOUR_MS) * QUARTER_HOUR_MS);
/** Free time starts at the next quarter hour and lasts two hours until someone changes it. */
export const defaultShiftRange = (now = new Date()): DateRangeValue => {
  const start = nextQuarterHour(now);
  return { start: start.toISOString(), end: new Date(start.getTime() + 2 * 60 * 60_000).toISOString() };
};
export const joinedSlot = (slot: UpcomingSlot, userId: string): boolean => slot.assignments.some((entry) => entry.userId === userId);

/** Gateway answers to a request it never passed on: nothing happened in the app. */
const NEVER_SENT: unknown[] = ["maintenance", "gateway_resource_exhausted"];

/**
 * Whether nobody knows if the app did what `response` was asked for. The app's own answers carry a `message`; the gateway
 * answers without one when it got none from the app (`upstream_timeout`, `upstream_connection_closed`, `app_unavailable`),
 * and by then the app may have done it.
 */
const isUnanswered = async (response: { status: number; clone: () => Pick<Response, "json"> }): Promise<boolean> => {
  if (response.status < 500) return false;
  const body: { message?: unknown; code?: unknown } | null = await response
    .clone()
    .json()
    .catch(() => null);
  return typeof body?.message !== "string" && !NEVER_SENT.includes(body?.code);
};
/** Sends a request that changes something. Without an answer of the app it fails with `unclear`: it may have happened. */
export const sendChange = async <R extends { status: number; clone: () => Pick<Response, "json"> }>(
  request: Promise<R>,
  signal: AbortSignal,
  unclear: string,
): Promise<R> => {
  const response = await request.catch((error: unknown) => {
    if (signal.aborted) throw error;
  });
  if (!response || (await isUnanswered(response))) throw new Error(unclear);
  return response;
};
/** What the server says about a refused request: its message, and the stable code of a reason it names. */
export const readRefusal = async (res: Pick<Response, "json">, fallback: string): Promise<{ message: string; code?: string }> => {
  const body = (await res.json().catch(() => null)) as { message?: string; code?: string } | null;
  return { message: body?.message ?? fallback, code: body?.code };
};
export const readError = async (res: Pick<Response, "json">, fallback: string): Promise<string> =>
  (await readRefusal(res, fallback)).message;

export const canWrite = (venue: Venue): boolean => venue.permission === "write" || venue.permission === "admin";
export const canAdmin = (venue: Venue): boolean => venue.permission === "admin";
export const isSlotActive = (slot: UpcomingSlot): boolean => new Date(slot.endsAt) >= new Date();
/** The day `date` falls on in the venue's time zone; the calendar's days start at local midnight, not in UTC. */
export const dateKey = (date: Date, timeZone: string): string => dates.formatDateKey(date, { timeZone });
/** Local midnight of `value` in the venue's time zone, the date the calendar shows; today for an invalid key. */
export const calendarDateOf = (value: string, timeZone: string): Date => dates.parseCalendarDate(value, { timeZone });
export const parseDateKey = (value: string): Date => {
  const parsed = new Date(value + "T12:00:00Z");
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
};
/** Monday first, Sunday last, the way the calendar, the shift list, and the public page count a week. */
const mondayFirst = (weekday: number): number => (weekday + 6) % 7;
export const sortOpeningRules = (rules: OpeningRule[]) =>
  [...rules].sort((a, b) => mondayFirst(a.weekday) - mondayFirst(b.weekday) || a.startTime.localeCompare(b.startTime));
export const sortOverrides = (entries: DateOverride[]) => [...entries].sort((a, b) => a.date.localeCompare(b.date));
export const sortShiftTemplates = (templates: ShiftTemplate[]) =>
  [...templates].sort((a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime));
export const bannerTransform = async (file: File): Promise<string> => {
  const data = await img.create(file);
  const longest = Math.max(data.width, data.height);
  const scale = Math.min(1, MAX_BANNER_LONGEST_SIDE / longest);
  const next = scale < 1 ? await img.resize(Math.round(data.width * scale), Math.round(data.height * scale), "fill")(data) : data;
  return img.toBase64("webp", 0.85)(next);
};
