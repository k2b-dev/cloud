import type { WidgetBlock, WidgetListItem } from "@k2b/cloud/contracts";
import {
  Avatar,
  Canvas,
  Chip,
  DayBar,
  Empty,
  Facts,
  Failed,
  Inline,
  List,
  Loading,
  RangeBar,
  Row,
  Text,
  Ticks,
  useLocale,
} from "@k2b/ui/v2";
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
        : item.color || item.time
          ? { mark: { icon: iconName(item.icon) ?? "calendar-event", color: item.color } }
          : { icon: iconName(item.icon) })}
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

/** A data colour for the ported parts' `--k` (only `#rrggbb`, as the contract allows). */
const dataColor = (color: string | undefined) => (color && /^#[0-9a-fA-F]{6}$/.test(color) ? { "--k": color } : undefined);

/**
 * Heute, ported from cloud-dev/w8-rest v4: one row per appointment, its time in front, a stroke in its colour, its
 * people at the end; an appointment that is over is quieter, the one running now tinted.
 */
const AgendaRows = (props: { items: readonly WidgetListItem[]; label: string }) => (
  <Canvas label={props.label}>
    <div class="db-port" role="list">
      <For each={props.items}>
        {(item) => (
          <div class="db-ev" role="listitem" data-state={item.state} style={dataColor(item.color)}>
            <span class="t">{item.time ?? ""}</span>
            <span class="bar" aria-hidden="true" />
            <span>
              <Show when={item.href} fallback={<span class="nm">{item.label}</span>}>
                {(href) => (
                  <a class="nm" href={href()}>
                    {item.label}
                  </a>
                )}
              </Show>
              <Show when={item.sub ?? item.meta}>{(sub) => <span class="sub">{sub()}</span>}</Show>
            </span>
            <Show when={item.people?.length} fallback={<span />}>
              <Avatar.Stack people={item.people ?? []} />
            </Show>
          </div>
        )}
      </For>
    </div>
  </Canvas>
);

/**
 * Schichten, ported from cloud-dev/w8-rest v4: one row per shift with its time after the name, its staff as ticks
 * (open places outlined) and the count beside them, amber where someone is missing.
 */
const ShiftRows = (props: { items: readonly WidgetListItem[]; label: string; accent?: string }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  return (
    <Canvas label={props.label}>
      <div class="db-port" role="list" style={dataColor(props.accent)}>
        <For each={props.items}>
          {(item) => {
            const units = item.units ?? { filled: 0, total: 0 };
            return (
              <div class="db-shift" role="listitem">
                <span class="nm">
                  <Show when={item.href} fallback={item.label}>
                    {(href) => <a href={href()}>{item.label}</a>}
                  </Show>
                  <Show when={item.meta}>
                    <span class="t">{item.meta}</span>
                  </Show>
                </span>
                <span class="db-ticks" role="img" aria-label={t().unitsFilled({ filled: units.filled, total: units.total })}>
                  <For each={Array.from({ length: units.total }, (_, index) => index < units.filled)}>
                    {(filled) => <i data-open={filled ? undefined : ""} />}
                  </For>
                </span>
                <span class="n" data-short={units.filled < units.total ? "" : undefined} aria-hidden="true">
                  {units.filled}/{units.total}
                </span>
              </div>
            );
          }}
        </For>
      </div>
    </Canvas>
  );
};

const statusOf = { ok: "ok", warn: "warn", error: "bad" } as const;

const Block = (props: { block: WidgetBlock; accent?: string; title?: string }) => {
  const locale = useLocale();
  const t = () => dashboardMessages.resolve([locale()]).t;
  const block = props.block;
  switch (block.kind) {
    case "stat":
      return <Facts items={[{ label: block.label, value: String(block.value), ...(block.sub ? { hint: block.sub } : {}) }]} />;
    case "list":
      return (
        <Show when={block.items.length > 0} fallback={<Text type="meta">{block.emptyMessage ?? t().widgetEmpty}</Text>}>
          <Switch
            fallback={
              <List>
                <For each={block.items}>{(item) => <ListRow item={item} accent={props.accent} />}</For>
              </List>
            }
          >
            <Match when={block.items.every((item) => item.units)}>
              <ShiftRows items={block.items} label={props.title ?? ""} accent={props.accent} />
            </Match>
            <Match when={block.items.some((item) => item.time)}>
              <AgendaRows items={block.items} label={props.title ?? ""} />
            </Match>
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
      return (
        <>
          <Text type="figure">{block.value}</Text>
          <Show when={block.text}>
            <Text>{block.text}</Text>
          </Show>
          <Show when={block.range}>
            {(range) => (
              <RangeBar
                domain={[range().min, range().max]}
                from={range().low}
                to={range().high}
                label={range().label}
                stops={range().stops}
              />
            )}
          </Show>
          <Show when={block.foot}>
            <Text type="meta">{block.foot}</Text>
          </Show>
        </>
      );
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
            <For each={widget().blocks}>
              {(block): JSX.Element => <Block block={block} accent={props.widget.appAccent} title={widget().title} />}
            </For>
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
