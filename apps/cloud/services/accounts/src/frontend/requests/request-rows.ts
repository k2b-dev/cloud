import { dates } from "@k2b/stdlib";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A request that waits longer than this is named in the status row and in its own row. */
export const WEEK_MS = 7 * DAY_MS;

export type RequestRow = {
  id: string;
  name: string;
  firstName: string;
  email: string;
  status: "pending" | "completed" | "denied";
  /** When it was requested, formatted for the person. */
  requested: string;
  /** How long a pending request has waited, worded, only where it waits longer than a week. */
  waited: string | null;
  comment: string | null;
};

/** A request as the service and the API give it. */
export type RequestRecord = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  displayName: string | null;
  comment: string | null;
  status: RequestRow["status"];
  createdAt: string;
};

/**
 * One row of the list, the same on the server's first page and on the pages the list loads at its end: the date in the
 * person's locale and time zone, and how long a pending request has waited where that is longer than a week.
 */
export const requestRow = (
  request: RequestRecord,
  format: { locale: string; timeZone: string; now: number; waited: (days: number) => string },
): RequestRow => {
  const waited = format.now - Date.parse(request.createdAt);
  return {
    id: request.id,
    name: request.displayName || `${request.firstName} ${request.lastName}`,
    firstName: request.firstName,
    email: request.email,
    status: request.status,
    requested: dates.formatDate(request.createdAt, { locale: format.locale, timeZone: format.timeZone }),
    waited: request.status === "pending" && waited > WEEK_MS ? format.waited(Math.floor(waited / DAY_MS)) : null,
    comment: request.comment || null,
  };
};
