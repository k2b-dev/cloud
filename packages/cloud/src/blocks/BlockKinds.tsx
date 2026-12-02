import { Avatar, Canvas, Chip, DayBar, Inline, List, Row, Text, Ticks } from "@k2b/ui/v2";
import { createMemo, For, type JSX, Show } from "solid-js";
import { blockWords } from "./messages";
import { blockDataAtPath } from "./path";
import type { Block } from "./schema";

/**
 * The block kinds drawn with @k2b/ui v2: a day as a bar (`Timeline`), rows of things (`List`), one figure (`Figure`), a
 * history of slots (`Ticks`), states as dots and words (`Status`) and a line of places (`Links`). Where v2 has no part
 * yet (agenda and shift rows, the figure, the places), the renderer draws the approved mockup's markup in a `Canvas`
 * (styles/blocks.port.css). Every value comes from the checked, bound block; colours only as `#rrggbb`.
 */

type Leaf<K extends Block["kind"]> = Extract<Block, { kind: K }>;
export type V2BlockKind = "Timeline" | "List" | "Figure" | "Ticks" | "Status" | "Links";
export const V2_BLOCK_KINDS: ReadonlySet<string> = new Set<V2BlockKind>(["Timeline", "List", "Figure", "Ticks", "Status", "Links"]);
export const isV2Block = (block: Block): block is Leaf<V2BlockKind> => V2_BLOCK_KINDS.has(block.kind);

const hex = (value: unknown): string | undefined => (typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined);
const dataColor = (color: string | undefined) => (color ? { "--cloud-blocks-color": color } : undefined);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
/** A block names Tabler classes (`ti ti-notebook`); v2 parts take the name (`notebook`). */
const iconName = (icon: string | undefined) => icon?.replace(/^ti ti-/, "") || undefined;

type ListRow = {
  title: string;
  subtitle?: string;
  meta?: string;
  time?: string;
  icon?: string;
  color?: string;
  state?: "past" | "current";
  person?: string;
  people: { name: string }[];
  units?: { filled: number; total: number };
  href?: string;
  action?: { label: string; href: string };
};

const listRow = (block: Leaf<"List">, item: unknown): ListRow => {
  const at = (path?: readonly string[]) => (path ? blockDataAtPath(item, [...path]) : undefined);
  const units = at(block.row.units);
  const filled = blockDataAtPath(units, ["filled"]);
  const total = blockDataAtPath(units, ["total"]);
  const people = at(block.row.people);
  const state = at(block.row.state);
  const action = text(at(block.row.action?.href));
  return {
    title: String(at(block.row.title)),
    subtitle: text(at(block.row.subtitle)),
    meta: text(at(block.row.meta)),
    time: text(at(block.row.time)),
    icon: text(at(block.row.icon)),
    color: hex(at(block.row.color)),
    state: state === "past" || state === "current" ? state : undefined,
    person: text(at(block.row.person)),
    people: Array.isArray(people) ? people.filter((name): name is string => typeof name === "string").map((name) => ({ name })) : [],
    units: typeof filled === "number" && typeof total === "number" ? { filled, total } : undefined,
    href: text(at(block.row.href)),
    action: block.row.action && action ? { label: block.row.action.label, href: action } : undefined,
  };
};

/** The title as a link where the row opens something; in a Canvas, so it draws its own. */
const Title = (props: { row: ListRow; class?: string }) => (
  <Show when={props.row.href} fallback={<span class={props.class}>{props.row.title}</span>}>
    {(href) => (
      <a class={props.class} href={href()}>
        {props.row.title}
      </a>
    )}
  </Show>
);

/** An agenda: each row leads with its time and a stroke in its colour; past rows are quieter, the running one tinted. */
const AgendaRows = (props: { rows: readonly ListRow[] }) => (
  <div class="cb-port" role="list">
    <For each={props.rows}>
      {(row) => (
        <div class="cb-ev" role="listitem" data-state={row.state} style={dataColor(row.color)}>
          <span class="t">{row.time ?? ""}</span>
          <span class="bar" aria-hidden="true" />
          <span>
            <Title row={row} class="nm" />
            <Show when={row.subtitle}>{(sub) => <span class="sub">{sub()}</span>}</Show>
          </span>
          <span>
            <Show when={row.people.length > 0}>
              <Avatar.Stack people={row.people} />
            </Show>
          </span>
        </div>
      )}
    </For>
  </div>
);

/** Filled units, such as the staff of a shift: a tick per place, open places outlined, the count amber when short. */
const UnitRows = (props: { rows: readonly ListRow[]; accent?: string; locale: string }) => (
  <div class="cb-port" role="list" style={dataColor(props.accent)}>
    <For each={props.rows}>
      {(row) => {
        const units = row.units ?? { filled: 0, total: 0 };
        return (
          <div class="cb-shift" role="listitem">
            <span class="nm">
              <Title row={row} />
              <Show when={row.meta}>
                <span class="t">{row.meta}</span>
              </Show>
            </span>
            <span class="cb-ticks" role="img" aria-label={blockWords(props.locale).unitsFilled(units)}>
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
);

/** Rows by what their mapping names: units read as filled places, a time as an agenda, everything else as v2 rows. */
const ListBlock = (props: { block: Leaf<"List">; accent?: string; locale: string }) => {
  const rows = createMemo(() => props.block.items.map((item) => listRow(props.block, item)));
  const label = () => props.block.title ?? rows()[0]?.title ?? "";
  return (
    <Show when={rows().length > 0} fallback={<Text type="meta">{props.block.empty ?? blockWords(props.locale).noItems}</Text>}>
      <Show
        when={props.block.row.units}
        fallback={
          <Show
            when={props.block.row.time}
            fallback={
              <List label={props.block.title}>
                <For each={rows()}>
                  {(row) => (
                    <Row
                      lines={row.subtitle ? [row.title, row.subtitle] : [row.title]}
                      {...(row.person
                        ? { avatar: { name: row.person } }
                        : row.icon || row.color
                          ? { mark: { icon: iconName(row.icon) ?? "point", color: row.color ?? props.accent } }
                          : {})}
                      // a person who is not the row's title is named, not only shown as a face
                      meta={[row.person === row.title ? undefined : row.person, row.meta].filter(Boolean).join(" · ") || undefined}
                      href={row.href}
                      action={row.action}
                      end={row.people.length > 0 ? <Avatar.Stack people={row.people} /> : undefined}
                    />
                  )}
                </For>
              </List>
            }
          >
            <Canvas label={label()}>
              <AgendaRows rows={rows()} />
            </Canvas>
          </Show>
        }
      >
        <Canvas label={label()}>
          <UnitRows rows={rows()} accent={props.accent} locale={props.locale} />
        </Canvas>
      </Show>
    </Show>
  );
};

/** Where a value stands on its scale, in percent from the start. */
const share = (value: number, min: number, max: number) => ((Math.min(Math.max(value, min), max) - min) / (max - min)) * 100;

/** The one figure, with its sign, a line of words, a range on its scale (coloured along the range) and a quiet foot. */
const FigureDrawing = (props: { block: Leaf<"Figure"> }) => {
  const span = () => {
    const range = props.block.range;
    if (!range) return undefined;
    const low = share(Math.min(range.low, range.high), range.min, range.max);
    const high = share(Math.max(range.low, range.high), range.min, range.max);
    const width = Math.max(high - low, 0.0001);
    const stops = (range.stops ?? []).map((stop) => `${stop.color} ${((share(stop.at, range.min, range.max) - low) / width) * 100}%`);
    return {
      left: `${low}%`,
      right: `${100 - high}%`,
      ...(stops.length > 1 ? { background: `linear-gradient(90deg, ${stops.join(", ")})` } : {}),
    };
  };
  return (
    <div class="cb-port cb-figure">
      <div class="fig">
        <Show when={props.block.icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>
        {props.block.value}
      </div>
      <Show when={props.block.text}>{(line) => <div class="sline">{line()}</div>}</Show>
      <Show when={props.block.range}>
        {(range) => (
          <div class="wrange" role="img" aria-label={range().label}>
            <i style={span()} />
          </div>
        )}
      </Show>
      <Show when={props.block.foot}>{(foot) => <div class="small-foot">{foot()}</div>}</Show>
    </div>
  );
};

/** A line of places, each with its sign tinted in its colour. */
const LinksDrawing = (props: { block: Leaf<"Links"> }) => (
  <nav class="cb-port cb-short" aria-label={props.block.label}>
    <For each={props.block.items}>
      {(item) => (
        <span class="cb-place">
          <a href={item.href}>
            <span class="cb-mark" style={dataColor(item.color)} aria-hidden="true">
              <i class={item.icon ?? "ti ti-link"} />
            </span>
            {item.label}
          </a>
        </span>
      )}
    </For>
  </nav>
);

const tone = { ok: "ok", warning: "warn", error: "bad" } as const;

/** One of the v2 block kinds; `accent` is the answering app's colour for marks and ticks without a colour of their own. */
export function V2Block(props: { block: Leaf<V2BlockKind>; accent?: string; locale: string }): JSX.Element {
  const block = props.block;
  switch (block.kind) {
    case "Timeline":
      return <DayBar label={block.label} from={block.from} to={block.to} now={block.now} spans={block.spans} />;
    case "List":
      return <ListBlock block={block} accent={props.accent} locale={props.locale} />;
    case "Figure":
      return (
        <Canvas label={block.text ? `${block.value} ${block.text}` : block.value}>
          <FigureDrawing block={block} />
        </Canvas>
      );
    case "Ticks":
      return (
        <>
          <Ticks stretch color={props.accent} slots={block.slots} label={block.label} />
          <Show when={block.foot}>{(foot) => <Text type="meta">{foot()}</Text>}</Show>
        </>
      );
    case "Status":
      return (
        <For each={block.items}>
          {(item) => (
            <Inline>
              <Show when={item.tone !== "neutral"} fallback={<Text>{item.text}</Text>}>
                <Chip status={tone[item.tone as keyof typeof tone]} quiet>
                  {item.text}
                </Chip>
              </Show>
            </Inline>
          )}
        </For>
      );
    case "Links":
      return (
        <Canvas label={block.label}>
          <LinksDrawing block={block} />
        </Canvas>
      );
  }
}
