import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import type { WebhookMessages } from "./webhook-messages";
import type { Endpoint } from "./webhook-queries";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];
export type WebhookMode = "receive" | "send";

// The view (`mode`) and the open request (`request`) belong to the page, beside the list's own parameters.
const pageParams = ["mode", "request"];
const methodField = (t: WebhookMessages) =>
  field.choice({ label: t.filterMethod, options: METHODS.map((value) => ({ value, label: value })), multiple: false, common: true });
// a log has one order, said beside the list
const newestFirst = (t: WebhookMessages) => ({ fixed: { field: "newest" as const, direction: "desc" as const, label: t.newestFirst } });

/**
 * The address of the received requests, read by the server and the island alike: endpoint, method and the search
 * `q`. The endpoints are the person's own, so their choice is built from the list the server loaded; an endpoint that
 * is gone falls out of the address as an invalid value.
 */
export const receivedQuery = (t: WebhookMessages, endpoints: readonly Pick<Endpoint, "id" | "name">[]) =>
  defineListQuery({
    key: "webhooks-received",
    fields: {
      endpoint: field.choice({
        label: t.filterEndpoint,
        options: endpoints.map((endpoint) => ({ value: endpoint.id, label: endpoint.name })),
        multiple: false,
        common: true,
      }),
      method: methodField(t),
    },
    search: { label: t.searchLabel },
    sort: newestFirst(t),
    pageParams,
  });

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/**
 * The endpoints the address is read with. Until they are known (their read failed) the endpoint the address names
 * stands in for them, so a try again keeps the filter; once they are, one that is not among them falls out.
 */
export const endpointChoices = (
  known: readonly Pick<Endpoint, "id" | "name">[] | undefined,
  named: string | null | undefined,
): readonly Pick<Endpoint, "id" | "name">[] => known ?? (named && UUID.test(named) ? [{ id: named, name: named }] : []);

/** The address of the sent requests: method and the search `q`. */
export const sentQuery = (t: WebhookMessages) =>
  defineListQuery({
    key: "webhooks-sent",
    fields: { method: methodField(t) },
    search: { label: t.searchLabel },
    sort: newestFirst(t),
    pageParams,
  });

export type ReceivedQuery = ReturnType<typeof receivedQuery>;
export type SentQuery = ReturnType<typeof sentQuery>;

/** The filters of the API (and the service) for a state of either address. */
export const logFilters = (state: {
  readonly filters: { readonly endpoint?: string; readonly method?: Method };
  readonly search?: string;
}) => ({
  ...(state.filters.endpoint ? { endpointId: state.filters.endpoint } : {}),
  ...(state.filters.method ? { method: state.filters.method } : {}),
  ...(state.search ? { q: state.search } : {}),
});
