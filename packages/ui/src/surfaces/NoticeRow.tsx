import { createMemo, createSignal, type JSX, onCleanup, onMount, Show, splitProps } from "solid-js";
import { cssColor } from "../internal/color";
import { NoticeCard, type NoticeEyebrow, type NoticeTone } from "./NoticeCard";

export type NoticeRowProps = Omit<JSX.HTMLAttributes<HTMLElement>, "children" | "class"> & {
  tone?: NoticeTone;
  /**
   * A Tabler icon class on a soft square tile at the start of the row, for the subject the notice is about, such as
   * images. The tile is decorative; the text names the state.
   */
  tile?: string;
  /** The tile's colour as a CSS colour, such as a subject token; defaults to the tone's ink. */
  tileColor?: string;
  /** A decorative icon; true resolves the tone's icon and its screen-reader word. */
  icon?: string | true;
  /**
   * A quiet line above the sentence, in the two-line form: what kind of notice it is and from where ("Approval · Grids"),
   * and an optional fact at its end, such as when it expires. The row grows by that line and keeps it in every state.
   */
  eyebrow?: NoticeEyebrow;
  /** A quiet second line opts into the responsive summary: desktop action column, phone actions below. */
  detail?: JSX.Element;
  detailTitle?: string;
  /** A quiet text action that remains visible when the detail is truncated. */
  detailAction?: JSX.Element;
  /**
   * Keep the height the row's text and controls reached, through its next states. Only a row that starts by loading
   * (`aria-busy`, no controls yet) keeps room for two title lines, two quiet lines and phone controls. `"lines"` keeps
   * that room in every state, for a row whose text changes without the person's click. `false` takes the content's
   * height at once, as a receipt after the person's answer.
   */
  reserve?: boolean | "lines";
  detailLines?: 1 | 2;
  /** One or two public controls. The renderer selects their variants and sizes for the container width. */
  actions?: JSX.Element | ((layout: { narrow: boolean }) => JSX.Element);
  /** One short sentence; truncate it rather than letting the row grow. */
  children: JSX.Element;
  /** The one next step at the end of the row, such as a `Button` or a `SplitButton`. It never wraps below the text. */
  action?: JSX.Element;
  class?: string;
};

const ROW_PROPS = [
  "tone",
  "tile",
  "tileColor",
  "children",
  "action",
  "class",
  "icon",
  "detail",
  "detailTitle",
  "detailAction",
  "reserve",
  "detailLines",
  "actions",
  "eyebrow",
] as const;

/**
 * A notice with an optional quiet line. Without it, one row of at least 48px: the tile, one line of text, then the action, all centred. It has the tint and
 * tones of `NoticeCard`, so a notice that changes state in place, such as blocked, loading, and failed, keeps its row and
 * the content below never moves.
 * The one- or two-line form is chosen once at mount. Keep that form stable across state changes.
 * In the two-line form use `actions`; `action` belongs to the original single-line form.
 */
export function NoticeRow(props: NoticeRowProps): JSX.Element {
  const [local, articleProps] = splitProps(props, ROW_PROPS);
  // Each slot is read once: every read of a JSX prop builds it again. The slots of the form that is not chosen are never
  // built: the single line leaves the others alone for good, and only it makes `action`.
  let twoLines = true;
  const detail = createMemo(() => (twoLines ? local.detail : undefined));
  const detailAction = createMemo(() => (twoLines ? local.detailAction : undefined));
  const actions = createMemo(() => (twoLines ? local.actions : undefined));
  if (!(detail() !== undefined || props.icon || props.reserve !== undefined || actions() !== undefined || detailAction() !== undefined)) {
    twoLines = false;
    const action = createMemo(() => local.action);
    return (
      <article {...articleProps} class={`k2b-notice-card ${local.class ?? ""}`} data-tone={local.tone ?? "neutral"} data-row="">
        <Show when={local.tile}>
          {(tile) => (
            <span class="k2b-notice-card__tile k2b-icon-tile" style={{ color: cssColor(local.tileColor) }} aria-hidden="true">
              <i class={tile()} />
            </span>
          )}
        </Show>
        <div class="k2b-notice-card__content">{local.children}</div>
        <Show when={action()}>{(action) => <div class="k2b-notice-card__action">{action()}</div>}</Show>
      </article>
    );
  }
  let host: HTMLDivElement | undefined;
  // Read once here: the observer below runs outside any owner, where a condition in the caller's JSX would leak.
  const reserve = createMemo(() => local.reserve);
  const [narrow, setNarrow] = createSignal(false);
  // The height a reserving row reached at its present width. Its CSS holds it as a minimum, so a state with less in it
  // (a running answer, a receipt) moves nothing below. It never changes the size it was measured at.
  const [held, setHeld] = createSignal(0);
  // The room a row that started by loading keeps for its unknown content, at the width it was drawn at.
  let floor = 0;
  // The text the held height was measured with. A font can only take back what was measured with this text: once the
  // row shows another state, such as an answer given elsewhere, it keeps the height its question needed.
  let heldFor = "";
  const hold = (height: number) => {
    heldFor = host?.textContent ?? "";
    setHeld(height);
  };
  const holdAnew = () => {
    setHeld(0);
    if (host && reserve() !== false) hold(Math.max(floor, host.getBoundingClientRect().height));
  };
  // It loads and shows no controls: its height is kept, not measured.
  const blind = () =>
    Boolean(host?.querySelector('.k2b-notice-card[aria-busy="true"]') && !host.querySelector(".k2b-notice-card__actions > *"));
  onMount(() => {
    if (!host) return;
    if (blind()) floor = host.getBoundingClientRect().height;
    const isNarrow = (width: number) => width <= 35 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    // Receipts size to their content: choose the controls before the first paint. Later changes must not resize the
    // observed box inside the observer's callback, which would create a resize loop.
    const width = host.getBoundingClientRect().width;
    if (host.isConnected && width > 0) setNarrow(isNarrow(width));
    let frame = 0;
    let seenWidth = width;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect ?? { width: 0, height: 0 };
      const next = isNarrow(box.width);
      cancelAnimationFrame(frame);
      if (next !== narrow() || box.width !== seenWidth) {
        // Another width wraps anew: what the row held belongs to the old one.
        frame = requestAnimationFrame(() => {
          seenWidth = box.width;
          floor = 0;
          setNarrow(next);
          holdAnew();
        });
      } else if (reserve() === false) setHeld(0);
      else if (box.height > held()) hold(box.height);
    });
    observer.observe(host);
    // The row holds what its first render needs from the start, not from its first frame: the observer reports a frame
    // later, and a state that arrives before that (data an island already has, resolved as it starts) would end the
    // question at the height of the end state. After the mount's updates, so the controls chosen above are measured.
    queueMicrotask(() => {
      if (!host?.isConnected || reserve() === false) return;
      const height = host.getBoundingClientRect().height;
      if (height > held()) hold(height);
    });
    // A fallback font can be wider than the font it stands for: what the row held for it goes when that font arrives.
    // Another font of the page says nothing about this row, and room kept for unknown content belongs to no font.
    const fontArrived = (event: Event) => {
      if (!host || blind() || host.textContent !== heldFor) return;
      const own = getComputedStyle(host)
        .fontFamily.replaceAll(/["']/g, "")
        .split(/\s*,\s*/);
      const arrived = (event as FontFaceSetLoadEvent).fontfaces ?? [];
      if (arrived.some((face) => own.includes(face.family.replaceAll(/["']/g, "")))) holdAnew();
    };
    document.fonts?.addEventListener("loadingdone", fontArrived);
    onCleanup(() => {
      document.fonts?.removeEventListener("loadingdone", fontArrived);
      cancelAnimationFrame(frame);
      observer.disconnect();
    });
  });
  return (
    <div
      class="k2b-notice-card-container"
      ref={host}
      style={{ "--k2b-notice-tile-color": cssColor(local.tileColor), "--k2b-notice-held": held() ? `${held()}px` : undefined }}
    >
      <NoticeCard
        {...articleProps}
        class={local.class}
        tone={local.tone}
        layout="card"
        icon={local.tile ?? local.icon}
        data-row=""
        data-detail=""
        data-detail-lines={local.detailLines === 2 ? "2" : undefined}
        data-row-tile={local.tile ? "" : undefined}
        data-eyebrow={local.eyebrow ? "" : undefined}
        eyebrow={local.eyebrow}
        data-reserve={reserve() === false ? undefined : reserve() === "lines" ? "lines" : ""}
        title={local.children}
        detail={
          <>
            <span class="k2b-notice-card__detail-text" title={local.detailTitle}>
              {detail()}
            </span>
            <Show when={detailAction()}>{(action) => <span class="k2b-notice-card__detail-action">{action()}</span>}</Show>
          </>
        }
        actions={(() => {
          const value = actions();
          return typeof value === "function" ? value({ narrow: narrow() }) : value;
        })()}
      />
    </div>
  );
}
