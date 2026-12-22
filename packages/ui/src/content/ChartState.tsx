import { type JSX, Show } from "solid-js";
import { Illustration } from "../internal/illustration";
import { useUiMessages } from "../intl/messages";
import Placeholder from "../surfaces/Placeholder";
import { useChartMessages } from "./chart-messages";

/** Explorer and dashboard share the same state inside their reserved drawing area. */
export function ChartState(props: {
  failed: boolean;
  reason?: string;
  onRetry?: () => void;
  empty?: JSX.Element;
  emptyIcon?: string;
  emptyAction?: JSX.Element;
}): JSX.Element {
  const ui = useUiMessages();
  const chart = useChartMessages();
  return (
    <Show
      when={props.failed}
      fallback={
        <Placeholder
          class="k2b-chart-explorer__state"
          illustration={props.emptyIcon ? undefined : <Illustration name="filter" />}
          icon={props.emptyIcon}
          title={props.empty ?? ui().noData}
          action={props.emptyAction}
        />
      }
    >
      <Placeholder
        class="k2b-chart-explorer__state"
        state="error"
        illustration={<Illustration name="error" />}
        title={props.reason ? chart().chartLoadFailed : undefined}
        description={props.reason || chart().chartLoadFailed}
        inlineAction={props.onRetry && { label: ui().tryAgain, onClick: props.onRetry }}
      />
    </Show>
  );
}
