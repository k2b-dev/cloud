import { InlineGuidance, LoadMore } from "@k2b/ui";
import { Show } from "solid-js";
import { useHistoryMessages } from "./history-messages";

/** A bounded search, or an empty scan with a cursor. The reader chooses whether to scan further. */
export function MoreFooter(props: { hasMore: boolean; loadingMore: boolean; failed: boolean; limitReached: boolean; onMore: () => void }) {
  const h = useHistoryMessages();
  return (
    <div class="filesv2-history-more">
      <Show when={props.hasMore || props.failed}>
        <LoadMore
          auto={false}
          hasMore
          loading={props.loadingMore}
          error={props.failed ? h().olderFailed : undefined}
          label={h().loadOlder}
          loadingLabel={h().loadingOlder}
          onLoadMore={props.onMore}
        />
      </Show>
      <Show when={props.limitReached}>
        <InlineGuidance tone="info">{h().searchLimit}</InlineGuidance>
      </Show>
    </div>
  );
}
