import { children, createMemo, For, type JSX, Show, splitProps } from "solid-js";
import { dialogToneIcon, dialogToneLabel } from "../feedback/dialog-tone";
import { useUiMessages } from "../intl/messages";
import { NOTICE_CARD_CLASSES, type NoticeTone } from "./notice-card-classes";

export { NOTICE_CARD_CLASSES, type NoticeTone };

type NoticeCardContentProps =
  | { title: JSX.Element; detail?: JSX.Element; meta?: JSX.Element; eyebrow?: NoticeEyebrow; children?: JSX.Element }
  | { title?: never; detail?: never; meta?: never; eyebrow?: never; children: JSX.Element };

/** A quiet line above the title: what kind of notice it is and from where, and an optional fact at its end. */
export type NoticeEyebrow = { label: string; end?: string };

export type NoticeCardProps = Omit<JSX.HTMLAttributes<HTMLElement>, "children" | "class" | "title"> &
  NoticeCardContentProps & {
    tone?: NoticeTone;
    /**
     * A Tabler icon class. By default it turns the notice into a compact status line whose icon and text take the tone
     * colour; `layout="card"` keeps the card instead. `true`
     * takes the tone's own icon, the one a toned dialog shows, and names the tone for screen readers.
     */
    icon?: string | true;
    /**
     * Where an icon goes. `line`, the default, is the compact status line above. `card` keeps the calm card and sets the
     * icon in the tone colour beside the title, text, and actions, which share one text edge.
     */
    layout?: "line" | "card";
    /**
     * The direct next step: one or two `Button`s or `ButtonLink`s (`size="sm"`) in one row below the text. The primary
     * action takes the tone's button variant; a second one is `secondary`. In a `NoticeCard.Grid` row the actions of all
     * cards share the bottom edge.
     */
    actions?: JSX.Element;
    class?: string;
    bodyClass?: string;
  };

/** Whether resolved children render something; a Show whose condition is false, or a boolean, renders nothing. */
const rendersSomething = (nodes: unknown[]) => nodes.some((node) => node != null && typeof node !== "boolean" && node !== "");
function NoticeCardComponent(props: NoticeCardProps): JSX.Element {
  const [local, articleProps] = splitProps(props, [
    "tone",
    "icon",
    "layout",
    "title",
    "detail",
    "meta",
    "eyebrow",
    "children",
    "actions",
    "class",
    "bodyClass",
  ]);
  // Children that render nothing, such as a Show whose condition is false, add no body and no gap.
  const body = children(() => local.children);
  const hasBody = () => rendersSomething(body.toArray());
  const actions = children(() => local.actions);
  const hasActions = () => rendersSomething(actions.toArray());
  // Each slot is read once: every read of a JSX prop builds it again, and on the server a `Show` reads its condition twice.
  const title = createMemo(() => local.title);
  const detail = createMemo(() => local.detail);
  const messages = useUiMessages();
  /** The tone a dialog also knows, so `icon` true shows the same icon and word; info and neutral have no word. */
  const dialogTone = () => (local.tone === "success" || local.tone === "warning" || local.tone === "danger" ? local.tone : undefined);
  const icon = () => {
    if (local.icon !== true) return local.icon;
    const tone = dialogTone();
    return tone ? dialogToneIcon(tone) : "ti ti-info-circle";
  };
  const toneWord = () => {
    const tone = local.icon === true ? dialogTone() : undefined;
    return tone ? `${dialogToneLabel(messages(), tone)}: ` : undefined;
  };
  return (
    <article
      {...articleProps}
      class={`${NOTICE_CARD_CLASSES.root} ${local.class ?? ""}`}
      data-tone={local.tone ?? "neutral"}
      {...(local.icon ? { [local.layout === "card" ? "data-card-icon" : "data-icon"]: "" } : {})}
      // A spread, not `data-actions={… : undefined}`: SSR writes an absent attribute as a stray space before `>`.
      {...(hasActions() ? { "data-actions": "" } : {})}
    >
      <Show when={icon()}>
        {(icon) => (
          <>
            <i class={`${icon()} ${NOTICE_CARD_CLASSES.icon}`} aria-hidden="true" />
            {/* Inside the icon's branch, so a notice without one keeps its markup. */}
            {toneWord() ? <span class="k2b-sr-only">{toneWord()}</span> : null}
          </>
        )}
      </Show>
      <div class={NOTICE_CARD_CLASSES.content}>
        <Show when={title()}>
          {(title) => {
            // Made here, so the title's branch owns it: without a title it is not built, and it goes with the title.
            const meta = createMemo(() => local.meta);
            const metaLine = () => <Show when={meta()}>{(meta) => <span class={NOTICE_CARD_CLASSES.meta}>{meta()}</span>}</Show>;
            // The eyebrow is chosen once, like the row's form: a notice without one keeps its markup exactly.
            return local.eyebrow ? (
              <div class={NOTICE_CARD_CLASSES.head}>
                <span class={NOTICE_CARD_CLASSES.eyebrow}>
                  <span>{local.eyebrow?.label}</span>
                  <Show when={local.eyebrow?.end}>{(end) => <span>{end()}</span>}</Show>
                </span>
                <p class={NOTICE_CARD_CLASSES.title}>{title()}</p>
                {metaLine()}
              </div>
            ) : (
              <div class={NOTICE_CARD_CLASSES.head}>
                <p class={NOTICE_CARD_CLASSES.title}>{title()}</p>
                {metaLine()}
              </div>
            );
          }}
        </Show>
        <Show when={detail()}>{(detail) => <p class={NOTICE_CARD_CLASSES.description}>{detail()}</p>}</Show>
        <Show when={hasBody()}>
          <div class={`${NOTICE_CARD_CLASSES.body} ${local.bodyClass ?? ""}`}>{body()}</div>
        </Show>
        <Show when={hasActions()}>
          <div class={NOTICE_CARD_CLASSES.actions}>{actions()}</div>
        </Show>
      </div>
    </article>
  );
}

export type NoticeGridProps<T> = {
  items: readonly T[];
  children: (item: T) => JSX.Element;
  class?: string;
};

function NoticeGrid<T>(props: NoticeGridProps<T>): JSX.Element {
  const columns = () => (props.items.length <= 1 ? "one" : props.items.length === 2 ? "two" : "three");
  return (
    <Show when={props.items.length > 0}>
      <div class={`k2b-notice-grid ${props.class ?? ""}`} data-columns={columns()}>
        <For each={props.items}>{(item) => props.children(item)}</For>
      </div>
    </Show>
  );
}

export const NoticeCard = Object.assign(NoticeCardComponent, { Grid: NoticeGrid });
export default NoticeCard;
