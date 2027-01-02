import { createMemo, createSignal, For, type JSX, children as resolveChildren, Show, untrack, useContext } from "solid-js";
import { Dynamic } from "solid-js/web";
import { useDisclosure } from "./behavior/files";
import { ActionButton } from "./button";
import { linkOr } from "./link";
import { custom, Icon } from "./marks";
import { noMemo } from "./no-memo";
import { safeProps } from "./safe-props";
import { SectionLevel } from "./section-level";
import { tipText } from "./tips";
import type { Action, TwoActions } from "./types";

// An action of a head is the same `Action` as anywhere: `ActionButton` gives it its menu (`items`), its progress
// (`busy`) and, with a symbol, its words as the hint. Each button keeps its action while the app rebuilds them (busy,
// then done; new words), so it keeps its focus: an action is the same one as before when it is the same object, else
// when it has the same words, else, while the head keeps its number of actions, when it stands in the same place. So
// removing one of two "Bearbeiten" disposes the removed one's button, and new words keep the button; when the number
// changes, an action that matches nothing gets a new button, so no button passes to another action.
const HeadActions = (props: { actions?: TwoActions }) => {
  let next = 0;
  let slots: { key: number; action: Action }[] = [];
  const keyed = createMemo(() => {
    const actions = props.actions ?? [];
    const free = [...slots];
    const take = (found: (slot: { key: number; action: Action }) => boolean) => {
      const at = free.findIndex(found);
      return at < 0 ? undefined : free.splice(at, 1)[0]!.key;
    };
    const keys: (number | undefined)[] = actions.map((action) => take((slot) => slot.action === action));
    actions.forEach((action, index) => {
      keys[index] ??= take((slot) => slot.action.label === action.label);
    });
    const same = actions.length === slots.length;
    actions.forEach((_, index) => {
      const place = same ? slots[index] : undefined;
      keys[index] ??= (place && take((slot) => slot === place)) ?? next++;
    });
    slots = actions.map((action, index) => ({ key: keys[index]!, action }));
    return slots;
  });
  return (
    <For each={keyed().map((slot) => slot.key)}>
      {(key) => {
        const action = createMemo<Action>(
          (previous) => keyed().find((slot) => slot.key === key)?.action ?? previous,
          untrack(() => keyed().find((slot) => slot.key === key)!.action),
        );
        // where the phone's head keeps only the symbol (beside another deed), the words stay the button's name and hint
        return <ActionButton action={action()} variant="text" titled={!!action().icon} />;
      }}
    </For>
  );
};

export type SectionProps = {
  /**
   * @deprecated A section's head carries no symbol (section heads A and B, without icon), so `icon` is not drawn. It
   * stays only so the screens that still pass one keep working, and goes with the next breaking release; leave it out.
   */
  icon?: string;
  /** @deprecated Not drawn, as `icon`: the colour of the tile a section's symbol once stood on. Leave it out. */
  color?: string;
  /** The title of the section. */
  title: string;
  /**
   * The level of its heading: 2 on a page by default, under the page's one `h1`, and 3 inside a `Dialog`, whose title
   * is the `h2`. Pass 3 where a pane's own head names its thing with an `h2`, such as a details panel.
   */
  level?: 2 | 3;
  /** A quiet count after the title. */
  count?: number | string;
  /**
   * A quiet note after the count, on the title's line, such as the day of a day list ("Mon 30 Nov"): the meta type in
   * the quiet ink; where the line has no room it is cut with "…" before the deeds, which keep their place.
   */
  meta?: string;
  /**
   * At most two text buttons in the head. On the phone one alone keeps its words: on the title's line while both fit,
   * else on a line of its own under the title, which keeps its words, and words longer than that line end in "…". Two,
   * or one beside a search or a fold, keep only their leading symbol. As any `Action`, one with `items`
   * opens them as its menu and one `busy` shows its progress.
   */
  actions?: TwoActions;
  /**
   * A search of the section's rows in its head: a `SectionSearch`, a magnifier at the start of the head's end whose
   * field opens in the head's row itself.
   */
  search?: JSX.Element;
  /** One sentence under the head that sums the section up. */
  summary?: JSX.Element;
  /**
   * Its head, its sentence and its rows stay at the reading measure of `Prose` (720 px of text), so in a wide pane a
   * short list stays together instead of its words standing at the left edge and its deeds at the right. The section's
   * line still reaches the edges of its column. Below the measure it changes nothing.
   */
  measure?: boolean;
  /**
   * The way to all of it ("All deliveries ›"): under the rows, its words on their text edge (after the rows' symbols
   * where they have one), never at the right. In a side column it is a row of its own. An `icon` replaces the chevron,
   * such as `chevron-up` for "Show fewer".
   */
  more?: Action;
  /** An anchor for a link to this section, such as `screen` for `/me#screen`; unique on the page. */
  id?: string;
  /** `Row`s, a `Digest`, `Facts` or `Group`s. */
  children?: JSX.Element;
  /**
   * Whether the section is open. With `onOpenChange` the section can fold: a chevron at the end of its head opens and
   * closes it (a button that says whether it is open), and the caller holds the state, so it can keep it (without
   * `open` the section starts open and keeps its own state, told by `onOpenChange`). Folded, only the head stands,
   * with the section's line below it.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/**
 * A section: a head with symbol, title, count and at most two text buttons. Rule 9: no line under the head, none
 * between the entries, one line at the end. A section that can fold keeps the same head, rhythm and lines; the
 * server and the first render show it as `open` says.
 */
export const Section = (incoming: SectionProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const context = useContext(SectionLevel);
  const heading = () => `h${props.level ?? context}` as const;
  const summary = resolveChildren(() => props.summary);
  // made once: read twice (whether the head has an end, and in it), the slot would make its search twice
  const search = resolveChildren(() => props.search);
  // a section folds only where the caller holds its state; the others stay as they were, without a toggle or a body
  const fold = props.onOpenChange
    ? useDisclosure(() => ({
        // with `open` the caller holds the state; without, the section starts open and keeps its own
        ...(props.open === undefined ? { defaultOpen: true } : { open: props.open }),
        onOpenChange: (open: boolean) => props.onOpenChange?.(open),
      }))
    : undefined;
  const body = () => (
    <>
      <Show when={summary() !== undefined}>
        <p class="k2-sec-summary">{summary()}</p>
      </Show>
      {props.children}
      <SectionMore more={props.more} />
    </>
  );
  return (
    <section class="k2-sec" data-k2-part="Section" id={props.id} aria-label={props.title} data-measure={props.measure ? "" : undefined}>
      {/* a section's head carries no symbol: its title stands on the text edge (section heads A and B) */}
      <div class="k2-sh">
        <Dynamic component={heading()}>{props.title}</Dynamic>
        <Show when={props.count !== undefined}>
          <span class="k2-sh-count">{props.count}</span>
        </Show>
        <Show when={props.meta}>
          <span class="k2-sh-meta" title={props.meta}>
            {props.meta}
          </span>
        </Show>
        <Show when={search() || props.actions?.length || fold}>
          {/* one deed alone keeps its words on the phone (v2.css): decided here, so the server draws what the phone shows */}
          <span class="k2-sh-end" data-alone={!search() && !fold && props.actions?.length === 1 ? "" : undefined}>
            {search()}
            <HeadActions actions={props.actions} />
            {fold && (
              <fold.Trigger
                class="k2-btn"
                data-k2-part="Button"
                data-variant="ghost"
                data-icon-only=""
                data-fold=""
                aria-label={props.title}
                data-k2-tip={tipText()}
              >
                <Icon name="chevron-down" />
              </fold.Trigger>
            )}
          </span>
        </Show>
      </div>
      {fold ? <fold.Panel class="k2-sec-body">{body()}</fold.Panel> : body()}
    </section>
  );
};

/** The way to all of a section, at its end: one quiet link. */
const SectionMore = (props: { more?: Action }) => (
  <Show when={props.more}>
    {(more) => (
      // One link: a quiet text button at the end of a section; a row with its summary in a side column. A disabled
      // link is an anchor without an address, as in `Button`.
      <Dynamic
        component={more().disabled && more().href !== undefined ? "a" : linkOr(more().href, "button")}
        type={more().href !== undefined ? undefined : "button"}
        class="k2-sec-link"
        href={noMemo(() => (more().disabled ? undefined : more().href))}
        onNavigate={noMemo(() => (more().href !== undefined && !more().disabled ? more().onNavigate : undefined))}
        disabled={noMemo(() => (more().href === undefined ? more().disabled : undefined))}
        aria-disabled={more().href !== undefined && more().disabled ? "true" : undefined}
        onClick={() => {
          if (!more().disabled) more().onClick?.();
        }}
      >
        <b>{more().label}</b>
        <Show when={more().meta}>
          <span class="k2-sec-link-meta">{more().meta}</span>
        </Show>
        <Icon name={more().icon ?? "chevron-right"} />
      </Dynamic>
    )}
  </Show>
);

export type GroupProps = {
  /** A Tabler icon before the title; without it, the title starts on the text edge of the group. */
  icon?: string;
  /** The data colour of the group's area. */
  color?: string;
  /** The title of the group, such as a number. */
  title: string;
  /** A quiet count after the title. */
  count?: number | string;
  /** A quiet line under the title; the head grows from 40 to 56 px. */
  meta?: JSX.Element;
  /** A state at the end of the head, such as `<Text weight="medium"><Icon name="gavel" /> Läuft</Text>` or an amount. */
  state?: JSX.Element;
  /** More deeds of the group behind one "…" button, after `actions`: its `items` open as its menu. */
  menu?: Action;
  /**
   * At most two text buttons at the end of the head; more deeds go into `menu`. As any `Action`, one with `items` opens
   * them as its menu and one `busy` shows its progress.
   */
  actions?: TwoActions;
  /**
   * Starts as only the head with its result; the content is hidden, and the chevron at the end opens and closes it
   * (a button that says whether the group is open).
   */
  folded?: boolean;
  /** What belongs together: text, `Steps`, a small `Table`, `Facts`, rows; never another group. */
  children?: JSX.Element;
};

/**
 * The one framed group: what belongs together (a delivery, the items of one consignor, a thread). A square frame of
 * one hairline, a tinted head, and no line inside: entries are told apart by spacing alone. Never nested.
 */
export const Group = (props: GroupProps) => {
  // parts passed as JSX are made once and read from here
  const meta = resolveChildren(() => props.meta);
  const state = resolveChildren(() => props.state);
  // a folded group opens and closes in place; one that is not folded has no toggle
  const [open, setOpen] = createSignal(!props.folded);
  const fold = useDisclosure(() => ({ defaultOpen: !props.folded, onOpenChange: setOpen }));
  return (
    <section class="k2-group" data-k2-part="Group" aria-label={props.title} data-folded={props.folded && !open() ? "" : undefined}>
      {/* the sign's column and its gap stand only with a sign, a second line only with meta (v2.css) */}
      <div class="k2-gh" data-icon={props.icon ? "" : undefined} data-meta={meta() !== undefined ? "" : undefined}>
        <Show when={props.icon}>
          {(name) => (
            <Show when={props.color} fallback={<Icon name={name()} />}>
              <span class="k2-stile" style={custom({ "--k2-c": props.color })}>
                <Icon name={name()} />
              </span>
            </Show>
          )}
        </Show>
        <span class="k2-gh-title">
          {props.title}
          <Show when={props.count !== undefined}>
            <span class="k2-gh-count">{props.count}</span>
          </Show>
        </span>
        <Show when={meta() !== undefined}>
          <span class="k2-gh-meta">{meta()}</span>
        </Show>
        <Show when={state() !== undefined || props.actions?.length || props.menu || props.folded}>
          <span class="k2-gh-end">
            {state()}
            <HeadActions actions={props.actions} />
            <Show when={props.menu}>
              {(menu) => <ActionButton action={{ ...menu(), icon: menu().icon ?? "dots" }} variant="ghost" iconOnly />}
            </Show>
            <Show when={props.folded}>
              <fold.Trigger
                class="k2-btn"
                data-k2-part="Button"
                data-variant="ghost"
                data-icon-only=""
                data-fold=""
                aria-label={props.title}
                data-k2-tip={tipText()}
              >
                <Icon name="chevron-down" />
              </fold.Trigger>
            </Show>
          </span>
        </Show>
      </div>
      <Show when={props.folded} fallback={props.children}>
        <fold.Panel class="k2-group-body">{props.children}</fold.Panel>
      </Show>
    </section>
  );
};

export type DisclosureProps = {
  /** Place the chevron next to a short heading, for optional groups in a form. */
  inline?: boolean;
  /** The question or the name of what is hidden; it is the button that opens and closes it. */
  title: string;
  /** Whether it is open. With `onOpenChange` the caller holds it; without, it starts so and keeps its own state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** What opens: `Text`, `Prose`, `Facts`, a few rows. */
  children: JSX.Element;
};

/**
 * Something that opens in place, such as the answer to a question: a row of 44 px with the title and a chevron at the
 * end, the content under it on the text edge, made only while it is open (as a folded `Group`), so the server and
 * the first render show the same. Several stand one under the other in a `Section`, without lines.
 */
export const Disclosure = (props: DisclosureProps) => <DisclosureFrame {...props} />;

/**
 * `Disclosure` with what only a part of v2 needs (not exported from the package): a `note` in its head, and `keep`, which
 * leaves the closed content in the page, so its fields keep what was typed and the browser's search finds them.
 */
export const DisclosureFrame = (incoming: DisclosureProps & { note?: string; keep?: boolean }) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const parts = useDisclosure(() => ({
    ...(props.onOpenChange ? { open: props.open === true } : { defaultOpen: props.open === true }),
    onOpenChange: (open: boolean) => props.onOpenChange?.(open),
  }));
  return (
    <parts.Root class="k2-disc" data-inline={props.inline ? "" : undefined} data-k2-part="Disclosure">
      <parts.Trigger class="k2-disc-head">
        <span class="k2-disc-title">{props.title}</span>
        <Show when={props.note}>
          <span class="k2-disc-note">{props.note}</span>
        </Show>
        <Icon name="chevron-down" />
      </parts.Trigger>
      <parts.Panel class="k2-disc-body" hiddenUntilFound={props.keep}>
        {props.children}
      </parts.Panel>
    </parts.Root>
  );
};
