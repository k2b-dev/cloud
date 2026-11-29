import type { WidgetBlock, WidgetListItem } from "@k2b/cloud/contracts";
import { Chip, Empty, Facts, Failed, Inline, List, Loading, Notice, Row, Text, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, For, type JSX, Match, on, onCleanup, Show, Switch } from "solid-js";
import { isServer } from "solid-js/web";
import type { DashboardCatalogWidget } from "../shared";
import { dashboardMessages } from "./messages";
import type { DashboardTileState } from "./widget-board";

/** After this long a loading widget says that its app is slow; Core ends its budget at eight seconds. */
export const DASHBOARD_SLOW_WIDGET_MS = 3_000;

/** A widget names its symbols as Tabler classes (`ti ti-calendar`); v2 takes the name (`calendar`). */
export const iconName = (icon: string | undefined): string | undefined => icon?.replace(/^ti\s+/, "").replace(/^ti-/, "") || undefined;

/** How many placeholder rows hold a loading widget's place, by size: as many as its rows usually are. */
const loadingRows = { small: 2, medium: 3, large: 6 } as const;

const listRow = (item: WidgetListItem) => (
  <Row lines={item.sub ? [item.label, item.sub] : [item.label]} icon={iconName(item.icon)} time={item.meta} href={item.href} />
);

const Block = (props: { block: WidgetBlock }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const block = props.block;
  switch (block.kind) {
    case "stat":
      return <Facts items={[{ label: block.label, value: String(block.value), ...(block.sub ? { hint: block.sub } : {}) }]} />;
    case "list":
      return (
        <Show when={block.items.length > 0} fallback={<Text type="meta">{block.emptyMessage ?? t().widgetEmpty}</Text>}>
          <List>
            <For each={block.items}>{listRow}</For>
          </List>
        </Show>
      );
    case "status":
      return block.tone === "warn" || block.tone === "error" ? (
        <Notice tone={block.tone === "error" ? "bad" : "warn"} title={block.title} icon={iconName(block.icon)}>
          {block.message ?? ""}
        </Notice>
      ) : (
        <List>
          <Row lines={block.message ? [block.title, block.message] : [block.title]} icon={iconName(block.icon) ?? "circle-check"} />
        </List>
      );
    case "pills":
      return (
        <Inline>
          <For each={block.pills}>
            {(pill) => (
              <Chip href={pill.href}>
                {pill.label} {String(pill.value)}
              </Chip>
            )}
          </For>
        </Inline>
      );
    case "placeholder":
      return (
        <Empty
          icon={iconName(block.icon) ?? "info-circle"}
          text={block.description ? `${block.title} ${block.description}` : block.title}
        />
      );
    case "hero":
      return (
        <>
          <Text type="lead">{block.title}</Text>
          <Show when={block.subtitle}>
            <Text type="meta">{block.subtitle}</Text>
          </Show>
        </>
      );
    default: {
      const _exhaustive: never = block;
      void _exhaustive;
      return null;
    }
  }
};

/**
 * The content of one widget in its tile: its blocks, or its state. Loading, a slow app, failure, a locked or empty
 * widget and the answer all stand in the tile its size reserves, so nothing around it moves.
 */
export function WidgetBody(props: {
  widget: DashboardCatalogWidget;
  size: keyof typeof loadingRows;
  state: DashboardTileState;
  onRetry?: () => void;
}) {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const [slow, setSlow] = createSignal(false);
  if (!isServer)
    createEffect(
      on(
        () => props.state.status,
        (status) => {
          setSlow(false);
          if (status !== "loading") return;
          const timer = setTimeout(() => setSlow(true), DASHBOARD_SLOW_WIDGET_MS);
          onCleanup(() => clearTimeout(timer));
        },
      ),
    );
  const answer = () => (props.state.status === "ok" ? props.state.widget : undefined);
  return (
    <Switch>
      <Match when={answer()}>
        {(widget) => (
          <>
            <Show when={widget().meta}>
              <Text type="meta">{widget().meta}</Text>
            </Show>
            <For each={widget().blocks}>{(block): JSX.Element => <Block block={block} />}</For>
          </>
        )}
      </Match>
      <Match when={props.state.status === "loading"}>
        {/* the line of the slow notice is there from the start, so its words move nothing when they come */}
        <Text type="meta">{slow() ? t().widgetSlow({ app: props.widget.appName }) : " "}</Text>
        <Loading rows={loadingRows[props.size] - 1} />
      </Match>
      <Match when={props.state.status === "timeout" || props.state.status === "error"}>
        <Failed
          text={
            props.state.status === "timeout"
              ? t().widgetTimeout({ app: props.widget.appName })
              : t().widgetFailed({ app: props.widget.appName })
          }
          onRetry={() => props.onRetry?.()}
        />
      </Match>
      <Match when={props.state.status === "forbidden"}>
        <Empty icon="lock" text={t().widgetForbidden} />
      </Match>
      <Match when={props.state.status === "empty"}>
        <Empty icon="mood-empty" text={t().widgetEmpty} />
      </Match>
    </Switch>
  );
}
