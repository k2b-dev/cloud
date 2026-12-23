import { Avatar, Canvas, Chip, DayBar, Inline, List, Row, Text, Ticks } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { blockWords } from "./messages";
import { blockDataAtPath } from "./path";
import type { Block } from "./schema";

/**
 * The block kinds drawn with @k2b/ui v2: a day as a bar (`Timeline`), rows of things (`List`), one figure (`Figure`), a
 * history of slots (`Ticks`), states as dots and words (`Status`) and a line of places (`Links`). Where v2 has no part
 * yet (agenda and shift rows, the figure, the places), the renderer draws the approved mockup's markup in a `Canvas`
 * (styles/blocks.port.css).
 *
 * A block is drawn once and never changes in place, so its values are read into constants and its rows are plain lists:
 * every page that draws views carries this code. The server checked the shape of every value (`validateBlocks`).
 */

type Leaf<K extends Block["kind"]> = Extract<Block, { kind: K }>;
export type V2BlockKind = "Timeline" | "List" | "Figure" | "Ticks" | "Status" | "Links";
export const V2_BLOCK_KINDS: ReadonlySet<string> = new Set<V2BlockKind>(["Timeline", "List", "Figure", "Ticks", "Status", "Links"]);
export const isV2Block = (block: Block): block is Leaf<V2BlockKind> => V2_BLOCK_KINDS.has(block.kind);

const dataColor = (color: string | undefined) => (color ? { "--cloud-blocks-color": color } : undefined);
/** Where a value stands on its scale, in percent from the start. */
const share = (value: number, min: number, max: number) => ((Math.min(Math.max(value, min), max) - min) / (max - min)) * 100;

/** Rows by what their mapping names: units read as filled places, a time as an agenda, everything else as v2 rows. */
const drawList = ({ title: name, items, row, empty }: Leaf<"List">, accent: string | undefined, locale: string): JSX.Element => {
  const words = blockWords(locale);
  if (!items.length) return <Text type="meta">{empty ?? words.noItems}</Text>;
  const rows = items.map((item) => {
    const read = (path?: readonly string[]) => path && blockDataAtPath(item, path);
    const text = (path?: readonly string[]) => {
      const value = read(path);
      return typeof value === "string" && value.trim() ? value : undefined;
    };
    const people = read(row.people);
    const units = read(row.units);
    const href = text(row.href);
    const deed = text(row.action?.href);
    const title = String(read(row.title));
    return {
      title,
      /** The title as a link where the row opens something; in a Canvas, so it draws its own. */
      link: (name?: string) =>
        href ? (
          <a class={name} href={href}>
            {title}
          </a>
        ) : (
          <span class={name}>{title}</span>
        ),
      href,
      subtitle: text(row.subtitle),
      meta: text(row.meta),
      time: text(row.time),
      icon: text(row.icon),
      color: text(row.color),
      state: text(row.state),
      person: text(row.person),
      stack: () => Array.isArray(people) && people.length > 0 && <Avatar.Stack people={people.map((name) => ({ name: String(name) }))} />,
      filled: Number(blockDataAtPath(units, ["filled"])),
      total: Number(blockDataAtPath(units, ["total"])),
      action: row.action && deed ? { label: row.action.label, href: deed } : undefined,
    };
  });
  const label = name ?? rows[0]?.title ?? "";
  // Filled units, such as the staff of a shift: a tick per place, open places outlined, the count amber when short.
  if (row.units)
    return (
      <Canvas label={label}>
        <div class="cb-port" role="list" style={dataColor(accent)}>
          {rows.map(({ link, meta, filled, total }) => {
            const spoken = words.unitsFilled({ filled, total });
            const short = filled < total ? "" : undefined;
            const ticks = Array.from({ length: total }, (_, index) => {
              const open = index < filled ? undefined : "";
              return <i data-open={open} />;
            });
            return (
              <div class="cb-shift" role="listitem">
                <span class="nm">
                  {link()}
                  {meta && <span class="t">{meta}</span>}
                </span>
                <span class="cb-ticks" role="img" aria-label={spoken}>
                  {ticks}
                </span>
                <span class="n" data-short={short} aria-hidden="true">
                  {filled}/{total}
                </span>
              </div>
            );
          })}
        </div>
      </Canvas>
    );
  // An agenda: each row leads with its time and a stroke in its colour; past rows are quieter, the running one tinted.
  if (row.time)
    return (
      <Canvas label={label}>
        <div class="cb-port" role="list">
          {rows.map(({ link, href, time, subtitle, color, state, stack }) => (
            <div class="cb-ev" role="listitem" data-state={state} style={dataColor(color)}>
              <span class="t">{time}</span>
              <span class="bar" aria-hidden="true" />
              <span>
                {link("nm")}
                {subtitle && <span class="sub">{subtitle}</span>}
              </span>
              <span>{stack()}</span>
              {href && <i class="ti ti-chevron-right" aria-hidden="true" />}
            </div>
          ))}
        </div>
      </Canvas>
    );
  return (
    <List label={name}>
      {rows.map(({ title, subtitle, meta, icon, color, person, stack, href, action }) => (
        <Row
          lines={subtitle ? [title, subtitle] : [title]}
          avatar={person ? { name: person } : undefined}
          // a block names Tabler classes (`ti ti-notebook`); v2 parts take the name (`notebook`)
          mark={!person && (icon || color) ? { icon: icon?.slice(6) ?? "point", color: color ?? accent } : undefined}
          // a person who is not the row's title is named, not only shown as a face
          meta={[person === title ? undefined : person, meta].filter(Boolean).join(" · ") || undefined}
          href={href}
          action={action}
          end={stack() || undefined}
        />
      ))}
    </List>
  );
};

/** The one figure, with its sign, a line of words, a range on its scale (coloured along the range) and a quiet foot. */
const drawFigure = ({ value, icon, text, range, foot }: Leaf<"Figure">): JSX.Element => {
  let bar: JSX.Element;
  if (range) {
    const { min, max, label } = range;
    const low = share(Math.min(range.low, range.high), min, max);
    const high = share(Math.max(range.low, range.high), min, max);
    const width = Math.max(high - low, 0.0001);
    const stops = (range.stops ?? []).map(({ at, color }) => `${color} ${((share(at, min, max) - low) / width) * 100}%`);
    const span = {
      left: `${low}%`,
      right: `${100 - high}%`,
      ...(stops.length > 1 ? { background: `linear-gradient(90deg, ${stops.join(", ")})` } : {}),
    };
    bar = (
      <div class="wrange" role="img" aria-label={label}>
        <i style={span} />
      </div>
    );
  }
  return (
    <div class="cb-port cb-figure">
      <div class="fig">
        {icon && <i class={icon} aria-hidden="true" />}
        {value}
      </div>
      {text && <div class="sline">{text}</div>}
      {bar}
      {foot && <div class="small-foot">{foot}</div>}
    </div>
  );
};

/** A line of places, each with its sign tinted in its colour. */
const drawLinks = ({ label, items }: Leaf<"Links">): JSX.Element => (
  <nav class="cb-port cb-short" aria-label={label}>
    {items.map(({ label: name, href, icon = "ti ti-link", color }) => (
      <span class="cb-place">
        <a href={href}>
          <span class="cb-mark" style={dataColor(color)} aria-hidden="true">
            <i class={icon} />
          </span>
          {name}
        </a>
      </span>
    ))}
  </nav>
);

const tones = { ok: "ok", warning: "warn", error: "bad" } as const;

/** One of the v2 block kinds; `accent` is the answering app's colour for marks and ticks without a colour of their own. */
export function V2Block({ block, accent, locale }: { block: Leaf<V2BlockKind>; accent?: string; locale: string }): JSX.Element {
  switch (block.kind) {
    case "Timeline":
      return <DayBar {...block} />;
    case "List":
      return drawList(block, accent, locale);
    case "Figure":
      return <Canvas label={block.text ? `${block.value} ${block.text}` : block.value}>{drawFigure(block)}</Canvas>;
    case "Ticks": {
      const { foot, slots, label } = block;
      return (
        <>
          <Ticks stretch color={accent} slots={slots} label={label} />
          {foot && <Text type="meta">{foot}</Text>}
        </>
      );
    }
    case "Status":
      return block.items.map(({ tone, text }) => (
        <Inline>
          {tone === "neutral" ? (
            <Text>{text}</Text>
          ) : (
            <Chip status={tones[tone]} quiet>
              {text}
            </Chip>
          )}
        </Inline>
      ));
    case "Links":
      return <Canvas label={block.label}>{drawLinks(block)}</Canvas>;
  }
}
