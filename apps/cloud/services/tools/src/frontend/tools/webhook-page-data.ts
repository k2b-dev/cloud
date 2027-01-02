import { type AuthContext, auth, getLocale, getTimeZone } from "@k2b/cloud/server";
import { get as getSetting } from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import type { Context } from "hono";
import { webhookTesterService } from "../../service/webhooks";
import { webhookMessages } from "./webhook-messages";
import { type Endpoint, normalizeEndpoint, normalizeLog, type WebhookLog } from "./webhook-queries";
import { logFilters, receivedQuery, sentQuery, type WebhookMode } from "./webhook-query";

/** What the webhook tester's first picture needs, loaded on the server with the same service calls as its API. */
export type WebhookTesterData = {
  mode: WebhookMode;
  /** The address's query (`?…`): the island reads its list state from it with the same declaration. */
  address: string;
  endpoints: Endpoint[];
  logs: WebhookLog[];
  /** How many sent requests the person keeps, for the count on the "Senden" tab. */
  sentCount: number;
  /** Reading the endpoints or the requests failed; the island offers to try again. */
  failed: boolean;
  /** No person's rights apply: nobody signed in, or an account with rights of its own. The tester then reads nothing. */
  needsPerson?: true;
  /** The public Cloud origin, so a receive URL reads the same on the server and in the browser. */
  origin: string;
  timeZone: string;
  /** The server's now, so "heute" means the same day in both renders. */
  now: string;
};

export const loadWebhookTester = async <T extends AuthContext>(c: Context<T>, url: URL): Promise<WebhookTesterData> => {
  const mode: WebhookMode = url.searchParams.get("mode") === "send" ? "send" : "receive";
  const t = webhookMessages.resolve([getLocale(c)]).t;
  const origin = await getSetting<string>("app.url")
    .then((value) => (value ? publicCloudOrigin(value) : url.origin))
    .catch(() => url.origin);
  const base = { mode, address: url.search, origin, timeZone: getTimeZone(c), now: new Date().toISOString() };
  // The page is public, so perhaps nobody signed in.
  const user = c.get("actor") ? auth.getCaller(c).person : null;
  if (!user) return { ...base, endpoints: [], logs: [], sentCount: 0, failed: false, needsPerson: true };
  try {
    const [rows, sentCount] = await Promise.all([
      webhookTesterService.listEndpoints(user.id),
      webhookTesterService.countOutgoingLogs(user.id),
    ]);
    const endpoints = rows.map(normalizeEndpoint);
    const filters = logFilters(
      mode === "send" ? sentQuery(t).parse(url.searchParams).state : receivedQuery(t, endpoints).parse(url.searchParams).state,
    );
    const logs =
      mode === "send"
        ? await webhookTesterService.listOutgoingLogs(user.id, { method: filters.method, query: filters.q })
        : await webhookTesterService.listIncomingLogs(user.id, {
            endpointId: filters.endpointId,
            method: filters.method,
            query: filters.q,
          });
    return { ...base, endpoints, logs: logs.map(normalizeLog), sentCount, failed: false };
  } catch {
    // The page still opens: the list says it could not be read and offers to try again.
    return { ...base, endpoints: [], logs: [], sentCount: 0, failed: true };
  }
};
