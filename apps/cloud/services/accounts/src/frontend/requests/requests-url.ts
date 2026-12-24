/** The views of the request list and their addresses, read by the SSR page and written by the screen. */
export const REQUESTS_PATH = "/app/accounts/requests";
export const REQUEST_STATUSES = ["pending", "completed", "denied", "all"] as const;
export type RequestStatusView = (typeof REQUEST_STATUSES)[number];
/** Requests per page: the server's first page and each page the list loads at its end. */
export const REQUESTS_PER_PAGE = 100;

/** The view an address names; "pending" when it names none or an unknown one. */
export const parseRequestStatus = (value: string | undefined): RequestStatusView =>
  REQUEST_STATUSES.find((status) => status === value) ?? "pending";

/** The address of a view: "pending" is the default and leaves the address. */
export const requestsHref = (status: RequestStatusView): string =>
  status === "pending" ? REQUESTS_PATH : `${REQUESTS_PATH}?${new URLSearchParams({ status })}`;

/** The page of one pending request: the new-user form filled from it, with "deny" beside it. */
export const requestHref = (id: string): string => `/app/accounts/users/new?${new URLSearchParams({ request: id })}`;
