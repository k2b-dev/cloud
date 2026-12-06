import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Button } from "../actions/Button";
import { FilterChip } from "../actions/FilterChip";
import { Slider } from "../inputs/ChoiceInputs";
import { useUiMessages } from "../intl/messages";
import type { ChartExplorerRequest } from "./chart-explorer";
import { useChartMessages } from "./chart-messages";

export type ChartFilterControlsProps = {
  request: ChartExplorerRequest;
  displayedRequest: ChartExplorerRequest;
  steps?: readonly { key: string; label: string }[];
  /** Series to filter; `color` shows a swatch and belongs only to series the chart colors that way. */
  series?: readonly { key: string; label: string; color?: string }[];
  dimensionLabel?: string;
  /** Label of the series filter, such as the column the series come from; defaults to the inherited series label. */
  seriesLabel?: string;
  /** Offer pinning the current step as a reference for comparison. */
  compare?: boolean;
  disabled?: boolean;
  failed?: boolean;
  onRequest: (request: ChartExplorerRequest) => void;
  onRetry?: () => void;
};

/** Shared controls for a standalone explorer or an atomic group of charts. */
export function ChartFilterControls(props: ChartFilterControlsProps) {
  const steps = createMemo(() => props.steps);
  const validateOptions = () => {
    for (const items of [steps(), props.series]) {
      const keys = items?.map((item) => item.key) ?? [];
      if (keys.some((key) => !key) || new Set(keys).size !== keys.length)
        throw new Error("Chart control options require nonempty unique keys");
    }
  };
  validateOptions();
  createEffect(validateOptions);
  const messages = useUiMessages();
  const chartMessages = useChartMessages();
  const id = `k2b-chart-controls-${createUniqueId()}`;
  const [keyboardSteps, setKeyboardSteps] = createSignal(false);
  let pointerFocus = false;
  const stepLabel = (key: string | undefined) => steps()?.find((step) => step.key === key)?.label ?? key ?? "";
  // The step name reserves the width of the longest one, so stepping never resizes the slider under the finger.
  const widestStep = () => steps()?.reduce((widest, step) => ([...step.label].length > [...widest].length ? step.label : widest), "") ?? "";
  return (
    <>
      <Show when={steps()?.length}>
        <div
          class="k2b-chart-explorer__dimension"
          role="group"
          aria-label={props.dimensionLabel ?? messages().range}
          data-keyboard={keyboardSteps() ? "true" : undefined}
          onPointerDown={() => {
            pointerFocus = true;
            setKeyboardSteps(false);
          }}
          onKeyDown={() => {
            pointerFocus = false;
            setKeyboardSteps(true);
          }}
          onFocusIn={(event) => {
            if (!pointerFocus && event.target.matches(":focus-visible")) setKeyboardSteps(true);
          }}
          onFocusOut={() => {
            pointerFocus = false;
            setKeyboardSteps(false);
          }}
        >
          <Slider
            id={`${id}-dimension`}
            showValue={false}
            aria-describedby={`${id}-steps`}
            label={props.dimensionLabel ?? messages().range}
            min={0}
            max={Math.max(0, (steps()?.length ?? 1) - 1)}
            step={1}
            value={Math.max(0, steps()?.findIndex((step) => step.key === props.request.step) ?? 0)}
            disabled={props.disabled || (steps()?.length ?? 0) < 2}
            formatValue={(index) => steps()?.[index]?.label ?? ""}
            aria-valuetext={stepLabel(props.request.step)}
            onValueChange={(index) => {
              const step = steps()?.[index];
              if (step) props.onRequest({ ...props.request, step: step.key });
            }}
          />
          <output class="k2b-chart-explorer__dimension-value" for={`${id}-dimension`} title={stepLabel(props.request.step)}>
            <span aria-hidden="true">{widestStep()}</span>
            <span>{stepLabel(props.request.step)}</span>
          </output>
          <div id={`${id}-steps`} class="k2b-chart-explorer__steps">
            <For each={steps()}>
              {(step) => <span data-current={step.key === props.request.step ? "true" : undefined}>{step.label}</span>}
            </For>
          </div>
        </div>
      </Show>
      <div class="k2b-chart-explorer__legend">
        <Show when={props.series?.length}>
          <FilterChip
            label={props.seriesLabel ?? chartMessages().chartSeries}
            icon="ti ti-chart-dots"
            disabled={props.disabled}
            value={props.request.visibleKeys ?? props.series?.map((item) => item.key) ?? []}
            defaultValue={props.series?.map((item) => item.key) ?? []}
            isActive={props.request.visibleKeys !== undefined && props.request.visibleKeys.length !== props.series?.length}
            options={[
              { multiple: true, options: (props.series ?? []).map((item) => ({ value: item.key, label: item.label, color: item.color })) },
            ]}
            onValueChange={(visibleKeys) => props.onRequest({ ...props.request, visibleKeys })}
          />
        </Show>
        <Show when={props.compare && steps()?.length}>
          <Button
            variant="secondary"
            class="k2b-chart-explorer__pin"
            disabled={props.disabled || (props.request.referenceStep === undefined && props.request.step === undefined)}
            aria-label={
              props.request.referenceStep === undefined
                ? undefined
                : `${chartMessages().chartRemoveComparison}: ${stepLabel(props.request.referenceStep)}`
            }
            onClick={() =>
              props.onRequest({
                ...props.request,
                referenceStep: props.request.referenceStep === undefined ? props.request.step : undefined,
              })
            }
          >
            <Show when={props.request.referenceStep === undefined}>
              <i class="ti ti-pin" aria-hidden="true" />
            </Show>
            <span>
              {props.request.referenceStep === undefined
                ? chartMessages().chartPinReference
                : `${chartMessages().chartReference}: ${stepLabel(props.request.referenceStep)}`}
            </span>
            <Show when={props.request.referenceStep !== undefined}>
              <i class="ti ti-x" aria-hidden="true" />
            </Show>
          </Button>
        </Show>
        <div class="k2b-chart-explorer__status" role="status">
          <Show when={props.failed}>
            {messages().couldNotLoadData}{" "}
            <Button variant="text" size="sm" onClick={props.onRetry}>
              {messages().retry}
            </Button>
          </Show>
          <Show when={props.failed}>
            · {chartMessages().chartPreviousData}
            <Show when={steps()?.length}>: {stepLabel(props.displayedRequest.step)}</Show>
          </Show>
        </div>
      </div>
    </>
  );
}
