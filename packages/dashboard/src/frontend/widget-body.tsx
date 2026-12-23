import { type ViewFormHost, WidgetBlockTree } from "@k2b/cloud/blocks/ui";
import type { WidgetBlock, WidgetFigureBlock, WidgetListItem } from "@k2b/cloud/contracts";
import {
  Avatar,
  Chip,
  DayBar,
  Empty,
  Facts,
  Failed,
  Illustration,
  type IllustrationName,
  Inline,
  List,
  Loading,
  Row,
  Text,
  Ticks,
  useLocale,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, Match, on, onCleanup, Show, Switch } from "solid-js";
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

/** The words of a row: quieter for an entry that is over. */
const words = (item: WidgetListItem, text: string) => (item.state === "past" ? <Text muted>{text}</Text> : text);

const ListRow = (props: { item: WidgetListItem; accent?: string }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const item = props.item;
  const units = item.units;
  // whole units (the staff of a shift) as ticks at the row's end, their count where a row has its time
  const end =
    units || item.people?.length ? (
      <>
        <Show when={units}>
          {(units) => (
            <Ticks
              slots={Array.from({ length: units().total }, (_, index) => (index < units().filled ? "ok" : "open"))}
              label={t().unitsFilled({ filled: units().filled, total: units().total })}
              color={props.accent}
            />
          )}
        </Show>
        <Show when={item.people?.length}>
          <Avatar.Stack people={item.people ?? []} />
        </Show>
      </>
    ) : undefined;
  return (
    <Row
      lines={item.sub ? [words(item, item.label), words(item, item.sub)] : [words(item, item.label)]}
      // k2b-ui gap: Row stroke/past (lane UP part 17) and the time column (#4655): an agenda row leads with its time and
      // a stroke in its colour; until then its mark takes the colour and the time stands at the row's end
      {...(item.person
        ? { avatar: { name: item.person.name } }
        : item.color || item.time || item.icon
          ? // each thing carries its sign: in its own colour, else in the colour of the app it comes from
            { mark: { icon: iconName(item.icon) ?? "calendar-event", color: item.color ?? props.accent } }
          : {})}
      // the quiet note stands after the name ("vor 12 min", "möchte ein Konto"); the row's end keeps its time or count
      time={units ? `${units.filled}/${units.total}` : item.time}
      meta={item.meta}
      current={item.state === "current" ? true : undefined}
      href={item.href}
      action={item.action ? { label: item.action.label, href: item.action.href } : undefined}
      end={end}
    />
  );
};

/** The motif for the sign an app names for its empty widget. */
const motifOf = (icon: string | undefined): IllustrationName =>
  icon?.includes("calendar") ? "calendar" : icon?.includes("cloud-off") ? "offline" : icon?.includes("search") ? "search" : "welcome";

const statusOf = { ok: "ok", warn: "warn", error: "bad" } as const;

/** The ported drawings of a list, placed by the screen in a Canvas of its own (see start-port.tsx). */
export type WidgetDrawings = {
  agenda: (items: readonly WidgetListItem[], title: string) => JSX.Element;
  shifts: (items: readonly WidgetListItem[], title: string, accent?: string) => JSX.Element;
  figure: (block: WidgetFigureBlock, title: string) => JSX.Element;
};

const Block = (props: { block: WidgetBlock; alone: boolean; accent?: string; title?: string; drawings: WidgetDrawings }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const block = props.block;
  switch (block.kind) {
    case "stat":
      return <Facts items={[{ label: block.label, value: String(block.value), ...(block.sub ? { hint: block.sub } : {}) }]} />;
    case "list":
      return (
        <Show when={block.items.length > 0} fallback={<Empty quiet={!props.alone} text={block.emptyMessage ?? t().widgetEmpty} />}>
          <Switch
            fallback={
              <List>
                <For each={block.items}>{(item) => <ListRow item={item} accent={props.accent} />}</For>
              </List>
            }
          >
            <Match when={block.items.every((item) => item.units)}>
              {props.drawings.shifts(block.items, props.title ?? "", props.accent)}
            </Match>
            <Match when={block.items.some((item) => item.time)}>{props.drawings.agenda(block.items, props.title ?? "")}</Match>
          </Switch>
        </Show>
      );
    case "status":
      // a state as its dot and its words, one line; what it means follows quietly
      return (
        <Inline>
          <Show when={block.tone !== "info"} fallback={<Text>{block.title}</Text>}>
            <Chip status={statusOf[block.tone as keyof typeof statusOf]} quiet>
              {block.title}
            </Chip>
          </Show>
          <Show when={block.message}>
            <Text type="meta">{block.message}</Text>
          </Show>
        </Inline>
      );
    case "timeline":
      return (
        <DayBar
          label={block.label}
          from={block.from}
          to={block.to}
          now={block.now}
          spans={block.spans.map((span) => ({ start: span.start, end: span.end, label: span.label, color: span.color }))}
        />
      );
    case "figure":
      return props.drawings.figure(block, props.title ?? "");
    case "slots":
      return (
        <>
          <Ticks stretch color={props.accent} slots={block.slots.map((slot) => (slot === "none" ? "none" : slot))} label={block.label} />
          <Show when={block.foot}>
            <Text type="meta">{block.foot}</Text>
          </Show>
        </>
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
          illustration={<Illustration name={motifOf(block.icon)} />}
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
  drawings: WidgetDrawings;
  timeZone: string;
  widget: DashboardCatalogWidget;
  size: keyof typeof loadingRows;
  state: DashboardTileState;
  onRetry?: () => void;
  /** The form of the widget's view, when Cloud issued one. */
  form?: ViewFormHost;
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
  // Memos: the blocks are drawn anew only for a new view, never when another tile or this tile's size changes, so a
  // form in the view keeps what the person entered.
  const view = createMemo(() => answer()?.view);
  /** The state comes first: a view that opens with a Status has the note under it, every other answer above it. */
  const opening = () => (view()?.blocks[0]?.kind === "Status" ? 1 : 0);
  const lead = createMemo(() => view()?.blocks.slice(0, opening()) ?? []);
  const rest = createMemo(() => view()?.blocks.slice(opening()) ?? []);
  return (
    <Switch>
      <Match when={answer()}>
        {(widget) => (
          <>
            <WidgetBlockTree
              blocks={lead()}
              locale={locale()}
              timeZone={props.timeZone}
              accent={props.widget.appAccent}
              form={props.form}
            />
            <Show when={widget().meta}>
              <Text type="meta">{widget().meta}</Text>
            </Show>
            <Show
              when={view()}
              fallback={
                <For each={widget().blocks}>
                  {(block): JSX.Element => (
                    <Block
                      block={block}
                      alone={widget().blocks.length === 1}
                      accent={props.widget.appAccent}
                      title={widget().title}
                      drawings={props.drawings}
                    />
                  )}
                </For>
              }
            >
              <WidgetBlockTree
                blocks={rest()}
                locale={locale()}
                timeZone={props.timeZone}
                accent={props.widget.appAccent}
                form={props.form}
              />
            </Show>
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
        <Empty illustration={<Illustration name="lock" />} text={t().widgetForbidden} />
      </Match>
      <Match when={props.state.status === "empty"}>
        <Empty illustration={<Illustration name="welcome" />} text={t().widgetEmpty} />
      </Match>
    </Switch>
  );
}
