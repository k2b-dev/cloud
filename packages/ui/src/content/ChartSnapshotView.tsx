import { createEffect, createUniqueId, type JSX, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { useLocale } from "../intl/locale";
import { calendarInspectionNavigation, mountCalendarScroll } from "./chart-calendar";
import type { ChartCursor } from "./chart-cursor";
import { createChartInspection } from "./chart-inspection";
import { closeChartInspectionOnOutside, sameChartDatum } from "./chart-inspection-core";
import { useChartMessages } from "./chart-messages";
import type { ChartSnapshot } from "./chart-snapshot";
import { selectedChartSvg } from "./chart-svg";
import { fitLineLabels } from "./chart-tick-room";

/** Internal display for server-prepared geometry. Viewports are snapshot-owned. */
export function ChartSnapshotView(props: {
  snapshot: ChartSnapshot;
  cursor?: ChartCursor;
  legend?: () => ParentNode | undefined;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  style?: JSX.CSSProperties;
}) {
  const locale = useLocale();
  const chartMessages = useChartMessages();
  let container: HTMLDivElement | undefined;
  let tooltip: HTMLSpanElement | undefined;
  let anchor: HTMLSpanElement | undefined;
  const id = `k2b-chart-tooltip-${createUniqueId()}`;
  const inspection = createChartInspection({
    container: () => container,
    locale,
    legend: props.legend,
    cursor: () => props.cursor,
    tooltip: () => tooltip,
    anchor: () => anchor,
    kind: () => props.snapshot.kind,
    enabled: () => true,
    nav: () => (props.snapshot.maxWidth ? calendarInspectionNavigation : undefined),
    format: ({ datum }) => props.snapshot.marks.find((m) => sameChartDatum(m.datum, datum))?.tooltip ?? { rows: [] },
    select: ({ datum }) => {
      const mark = props.snapshot.marks.find((m) => sameChartDatum(m.datum, datum));
      if (mark) props.onSelect(mark.rowKey);
    },
  });
  createEffect(() => {
    if (props.snapshot.kind === "line" && container) onCleanup(fitLineLabels(container));
    inspection.invalidate();
  });
  createEffect(() => inspection.selectData(props.snapshot.marks.filter((m) => m.rowKey === props.selectedKey).map((m) => m.datum)));
  onMount(() => {
    if (container && props.snapshot.maxWidth) onCleanup(mountCalendarScroll(container));
    onCleanup(
      closeChartInspectionOnOutside({
        container: () => container,
        tooltip: () => tooltip,
        scroll: inspection.scroll,
        close: inspection.close,
        keepScroll: () => Boolean(props.snapshot.maxWidth),
      }),
    );
  });
  onCleanup(inspection.close);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the chart hears its keys with `on:keydown`, which this rule does not know
    <div
      ref={container}
      class="k2b-chart"
      data-chart-kind={props.snapshot.kind}
      data-interactive="true"
      style={props.style}
      role="group"
      aria-label={chartMessages().interactiveChart}
      tabIndex={0}
      onPointerDown={inspection.down}
      onPointerUp={inspection.up}
      onPointerCancel={inspection.up}
      onPointerMove={inspection.move}
      onClick={inspection.click}
      onPointerLeave={inspection.leave}
      onFocusIn={inspection.focus}
      onFocusOut={inspection.close}
      // on the element itself: Solid's own listener stands on the document, where a dialog around the chart has taken Escape already
      on:keydown={inspection.key}
    >
      <div
        class="k2b-chart__svg"
        data-stretch={props.snapshot.stretch ? "true" : undefined}
        style={{
          "min-width": props.snapshot.minWidth ? `${Number(props.snapshot.minWidth.toPrecision(6))}px` : undefined,
          "max-width": props.snapshot.maxWidth ? `${Number(props.snapshot.maxWidth.toPrecision(6))}px` : undefined,
          "--k2b-chart-width": `${props.snapshot.width}px`,
          "--k2b-chart-height": `${props.snapshot.height}px`,
          "aspect-ratio": `${props.snapshot.width}/${props.snapshot.height}`,
        }}
        innerHTML={
          isServer
            ? selectedChartSvg(
                props.snapshot.svg,
                props.snapshot.marks.filter((m) => m.rowKey === props.selectedKey).map((m) => m.datum),
              )
            : props.snapshot.svg
        }
      />
      <span ref={anchor} class="k2b-chart__anchor" aria-hidden="true" />
      <span ref={tooltip} id={id} class="k2b-chart__tooltip k2b-tooltip" role="tooltip" popover="manual" data-instant="true" />
    </div>
  );
}
