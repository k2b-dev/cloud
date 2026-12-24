import { Illustration, InlineGuidance, LoadMore, Placeholder } from "@k2b/ui";
import { Show } from "solid-js";
import { useHistoryMessages } from "./history-messages";
import { useStateMessages } from "./state-messages";

/**
 * Nothing so far, but older entries may still match, or could not be read. One element through loading and a failure,
 * so the underlined words keep the focus.
 */
export function OlderState(props: { failed: boolean; hasMore: boolean; loading: boolean; onMore: () => void }) {
  const h = useHistoryMessages();
  const s = useStateMessages();
  return (
    <Placeholder
      class="filesv2-history-state"
      state={props.failed ? "error" : "empty"}
      title={!props.failed ? h().nothingYet : props.hasMore ? h().olderNotLoaded : h().errorTitle}
      description={props.loading ? "{action}" : props.failed ? s().againText : s().can}
      illustration={<Illustration name={props.failed ? "error" : "search"} />}
      inlineAction={{
        label: props.loading ? h().loadingOlder : props.failed ? s().again : h().loadOlderInline,
        busy: props.loading,
        onClick: props.onMore,
      }}
    />
  );
}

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
