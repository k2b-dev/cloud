import { notificationBatches } from "@k2b/cloud/services";
import { listMessages } from "../list-messages";
import { accountsMessages } from "../messages";
import type { NotificationsScreenProps } from "./NotificationsScreen";
import { BATCHES_PER_PAGE, batchesHref, batchesQuery, parseListAddress } from "./query";
import { batchRow } from "./rows";

/**
 * The notification batches' part of the activity page: the status filter, the page and whether the new-batch form is
 * open, read from the address; the batches through the notification service. Returns the screen's data or a redirect.
 */
export const loadNotifications = async (
  url: URL,
  context: { locale: string; timeZone: string; pendingRequests: number },
): Promise<{ redirect: string } | { props: NotificationsScreenProps }> => {
  const { locale, timeZone } = context;
  const { t } = accountsMessages.resolve([locale]);
  const query = batchesQuery(locale);
  const address = parseListAddress(query, url.searchParams);
  const creating = url.searchParams.get("new") === "1";

  const batchesPage = await notificationBatches
    .list({ page: address.page, perPage: BATCHES_PER_PAGE, status: address.state.filters.status })
    .catch(() => null);
  // A page past the end, after deletions or from an old link, opens the last page with the same filter.
  const pages = Math.max(1, Math.ceil((batchesPage?.total ?? 0) / BATCHES_PER_PAGE));
  if (batchesPage && address.page > pages) return { redirect: batchesHref(query, address.state, { page: pages, creating }) };

  const rows = batchesPage?.items.map((entry) => batchRow(entry, { locale, timeZone, t })) ?? null;
  const words = listMessages.resolve([locale]).t;
  const ignored =
    address.issues.length > 0
      ? words.ignoredPartsDetail({
          params: address.issues.map((issue) => (issue.param ? `${issue.param}=${issue.value}` : issue.code)).join(", "),
        })
      : null;

  return {
    props: {
      state: address.state,
      page: address.page,
      timeZone,
      total: batchesPage?.total ?? 0,
      rows,
      creating,
      ignored,
      pendingRequests: context.pendingRequests,
    },
  };
};
