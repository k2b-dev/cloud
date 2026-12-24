import { query } from "@k2b/stdlib/solid";
import { Row, useLocale, VirtualList } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { ShareAccessCounts } from "../activity-contracts";
import { formatDate, type HistoryEnvironment } from "./history-actions";
import { useHistoryMessages } from "./history-messages";

type Networks = ShareAccessCounts["networks"];

/** Display only the prefix the server supplied. A network is never a person. */
const label = (network: string) =>
  network.endsWith(".0/24") ? `${network.slice(0, -5)}.x` : network.endsWith("/48") ? network.slice(0, -3) : network;

export const NETWORK_PREVIEW = 3;

/** Mounted for one authorized first page. Replacing it also cancels a pending continuation. */
export default function ShareNetworks(props: {
  first: Networks;
  env: HistoryEnvironment;
  expanded: boolean;
  load: (cursor: string, signal: AbortSignal) => Promise<Networks>;
}) {
  const h = useHistoryMessages();
  const locale = useLocale();
  const pages = query.createInfinite({
    source: () => props.first,
    initial: { source: props.first, pages: [props.first] },
    loadPage: (first, { cursor, abortSignal }) => (cursor ? props.load(cursor, abortSignal) : Promise.resolve(first)),
    getNextCursor: (page: Networks) => page.next,
  });
  const items = createMemo(() => {
    if (!props.expanded) return props.first.items.slice(0, NETWORK_PREVIEW);
    // A network can move across the cursor as its count increases. Keep it once with its latest count.
    return [...new Map(pages.pages().flatMap((page) => page.items.map((row) => [row.network, row] as const))).values()];
  });
  return (
    <VirtualList label={h().networks} items={items()} rowKey={(row) => row.network} paging={props.expanded ? pages : undefined}>
      {(row, index) => (
        <Row
          lines={[<code>{label(row.network)}</code>]}
          time={(index === 0 ? h().netSince : h().netCount)
            .replace("{date}", formatDate(row.firstSeen, locale(), props.env))
            .replace("{count}", String(row.pages))}
        />
      )}
    </VirtualList>
  );
}
