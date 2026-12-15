import { fileIcons } from "@k2b/stdlib";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  DEV,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import type { FileViewContent } from "../content/FileView";
import { getFileViewPreviewKind } from "../content/file-view-preview";
import type { LightboxItem } from "../content/Lightbox";
import { useLightboxMessages } from "../content/lightbox-messages";
import { returnFocus, ringOnReturn } from "../internal/focus-return";
import { showTruncatedTitle } from "../internal/truncated-title";
import { createDelayedLoading } from "../surfaces/Skeleton";
import { Button } from "./button";
import { Icon } from "./icon";
import type { LightboxProps } from "./lightbox";
import { Menu } from "./menu";

/*
 * The frame of the v2 Lightbox, loaded by its shell (lightbox.tsx) when one opens. Pictures, video, audio, content and
 * files without a preview are drawn here; PDFs and preview PDFs by the pages of lightbox-pdf.tsx, loaded when one opens
 * (#6153). Text is drawn by the `FileView` of @k2b/ui that the caller's `renderers` loads, on a page with its full
 * stylesheet; without either a text file shows its icon, facts and Download (#6121). The frame names no v1 renderer
 * itself: an island of v2 alone never reaches them, not even lazily, which would move the v1 helpers v2 shares with
 * them into its first script at their full size.
 */
type Views = typeof import("../content/lightbox-renderers");
/** The renderers load with the first file that needs them; a failed load is tried again with the file's next attempt. */
const viewsOf = (load: NonNullable<LightboxProps["renderers"]>) => {
  let views: Promise<Views> | undefined;
  return () =>
    (views ??= load().catch((error: unknown) => {
      views = undefined;
      throw error;
    }));
};
// the PDF pages load with the first PDF; a failed load is tried again with the file's next attempt
type PdfView = typeof import("./lightbox-pdf")["default"];
let pdfView: Promise<PdfView> | undefined;
const loadPdfView = () =>
  (pdfView ??= import("./lightbox-pdf").then(
    (module) => module.default,
    (error: unknown) => {
      pdfView = undefined;
      throw error;
    },
  ));

type Kind = "image" | "pdf" | "office" | "video" | "audio" | "text" | "content" | "none";
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
const SWIPE = 60;
const PULL_CLOSE = 110;
/** Seconds the arrows seek in a video or audio file. */
const MEDIA_SEEK = 5;
/** A renewed video address that held this long may be renewed again when it runs out (as in `VideoPlayer`). */
const RENEWED_GRACE_MS = 10_000;
const SPREADSHEET = /\.(xlsx?|ods|csv)$/i;
/** The boxes around a file that fills the stage; a press on them is a press beside the file. */
const BESIDE = ".k2-lightbox-content, .k2-lightbox-pdf, .k2-lightbox-pdf-stack";

/** The text renderer needs the full stylesheet of @k2b/ui, whose tokens stand on its `.k2b-ui` scope. */
const fullSheet = (inside: Element) => getComputedStyle(inside).getPropertyValue("--k2b-surface").trim() !== "";

const kindOf = (item: LightboxItem, full: boolean): Kind => {
  if (item.content) return "content";
  if (item.preview) return "office";
  const kind = getFileViewPreviewKind(item.file ?? { path: item.name });
  if (kind === "image" || kind === "video" || kind === "audio") return item.src ? kind : "none";
  if (kind === "pdf") return item.src || item.load ? "pdf" : "none";
  if (kind && item.load) return full ? "text" : "none";
  return "none";
};
const zoomable = (kind: Kind) => kind === "image" || kind === "pdf" || kind === "office" || kind === "text";
/** Keys inside these keep their own meaning. */
const interactive = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest("button, a[href], input, textarea, select, video, audio, [contenteditable=''], [contenteditable=true]"));
/** A field keeps every key but Escape: typing in a view's search never steps to the next item or zooms. */
const field = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable=true]"));
/** A focused video or audio file keeps its keys: the arrows seek there instead of stepping to the next file. */
const media = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("video, audio"));
const bytes = (content: FileViewContent) =>
  content.encoding === "base64"
    ? new Blob([Uint8Array.from(atob(content.content), (character) => character.charCodeAt(0))], { type: "application/pdf" })
    : new Blob([content.content], { type: "application/pdf" });
/** The Tabler name in a class such as "ti ti-pencil", as v2's `icon` takes it. */
const tabler = (icon: string): string | undefined =>
  icon
    .split(/\s+/)
    .find((token) => token.startsWith("ti-"))
    ?.slice(3);
/** The glyph of a file's type, by its name and media type (`fileIcons` adds colour classes; only the glyph is kept). */
const fileGlyph = (item: LightboxItem): string => {
  const found: unknown = fileIcons.getFileIcon({ name: item.file?.path ?? item.name, type: "file", mimeType: item.file?.mediaType });
  return (typeof found === "string" ? tabler(found) : undefined) ?? "file";
};

/** The frame of `Lightbox` (lightbox.tsx); see there. */
export const LightboxFrame = (props: LightboxProps): JSX.Element => {
  const t = useLightboxMessages();
  const [zoom, setZoom] = createSignal(1);
  const [pages, setPages] = createSignal(0);
  const [page, setPage] = createSignal(0);
  const [title, setTitle] = createSignal<string | null>(null);
  // a file that could not load has nothing to zoom or page through; its stage says so
  const [failed, setFailed] = createSignal(false);
  const [pull, setPull] = createSignal(0);
  // the renderers, read once as the Lightbox opens; they draw only where the page has the full stylesheet, read before
  // the first file mounts from the page and confirmed by the dialog once it stands in the page
  const load = props.renderers;
  const views = load ? viewsOf(load) : undefined;
  const [full, setFull] = createSignal(views !== undefined && fullSheet(document.body));
  let dialog!: HTMLDialogElement;
  let stage!: HTMLDivElement;
  let strip: HTMLDivElement | undefined;
  let opener: HTMLElement | null = null;
  let openerRing = true;

  const index = () => Math.max(0, Math.min(props.index, props.items.length - 1));
  const item = () => props.items[index()];
  const kind = createMemo((): Kind => {
    const shown = item();
    if (!shown) return "none";
    const found = kindOf(shown, full());
    // a file that could show its preview and does not tells the developer why
    if (DEV && found === "none" && kindOf(shown, true) !== "none")
      console.warn(
        `Lightbox: "${shown.name}" shows no preview: ${views ? "its view needs the stylesheet of @k2b/ui with a .k2b-ui ancestor" : "pass renderers={lightboxRenderers} from @k2b/ui"}.`,
      );
    return found;
  });
  /** The shown video or audio element, once the file plays on the stage. */
  const playing = () =>
    kind() === "video" || kind() === "audio" ? (stage?.querySelector<HTMLMediaElement>("video, audio") ?? null) : null;
  createEffect(
    on(item, () => {
      setZoom(1);
      setPages(0);
      setPage(0);
      setTitle(null);
      setFailed(false);
    }),
  );
  /** Zoom and the page counter serve a file that is drawn or still loading, never one that failed. */
  const zooms = () => zoomable(kind()) && !failed();
  const paged = () => pages() > 1 && !failed();
  // the film strip keeps the shown file in its middle
  createEffect(
    on(index, (shown) => {
      const thumb = strip?.children[shown];
      if (strip && thumb instanceof HTMLElement) strip.scrollLeft = thumb.offsetLeft - (strip.clientWidth - thumb.offsetWidth) / 2;
    }),
  );
  /*
   * The film strip is one stop for Tab, on the shown file; ←, →, Home and End move the focus along it, and Enter or a
   * press shows the focused file, as in the strip of @k2b/ui. A native listener, so the Lightbox's own arrow keys do not
   * also step.
   */
  const stripKeys = (event: KeyboardEvent) => {
    const thumbs = [...(strip?.querySelectorAll<HTMLButtonElement>(".k2-lightbox-thumb") ?? [])];
    const at = thumbs.findIndex((thumb) => thumb === document.activeElement);
    const to = { ArrowRight: Math.min(thumbs.length - 1, at + 1), ArrowLeft: Math.max(0, at - 1), Home: 0, End: thumbs.length - 1 }[
      event.key
    ];
    if (at < 0 || to === undefined || !strip) return;
    event.preventDefault();
    event.stopPropagation();
    thumbs.forEach((thumb, position) => {
      thumb.tabIndex = position === to ? 0 : -1;
    });
    const target = thumbs[to];
    if (!target) return;
    target.focus({ preventScroll: true });
    if (target.offsetLeft < strip.scrollLeft) strip.scrollLeft = target.offsetLeft;
    else if (target.offsetLeft + target.offsetWidth > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = target.offsetLeft + target.offsetWidth - strip.clientWidth;
  };

  const step = (direction: 1 | -1) => {
    const next = index() + direction;
    if (next >= 0 && next < props.items.length) props.onIndexChange(next);
  };
  const zoomBy = (direction: 1 | -1) => {
    if (!zooms()) return;
    const value = zoom();
    const next =
      direction > 0
        ? ZOOM_STEPS.find((candidate) => candidate > value + 0.001)
        : [...ZOOM_STEPS].reverse().find((candidate) => candidate < value - 0.001);
    if (next !== undefined) setZoom(next);
  };
  // The owner mounts and removes the Lightbox, so it learns at once and can open the next file right away. It fades in
  // like every large surface; it leaves without a fade, because a fade would keep the owner's state open meanwhile.
  const close = () => {
    if (dialog.open) dialog.close();
    returnFocus(opener, openerRing);
    props.onClose();
  };

  // A key belongs to the Lightbox while focus is inside it, or on the page with no other dialog open above it.
  const ownsKey = (target: EventTarget | null) =>
    target instanceof Node &&
    (dialog.contains(target) ||
      (target === document.body && Array.from(document.querySelectorAll("dialog[open]")).every((open) => open === dialog)));
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !ownsKey(event.target)) return;
    if (event.key !== "Escape" && field(event.target)) return;
    // a key inside an open menu of the head is the menu's
    if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
    const handled = (() => {
      switch (event.key) {
        case "Escape":
          close();
          return true;
        case " ": {
          if (interactive(event.target)) return false;
          // Space plays and pauses a video or audio file; elsewhere it closes, as it opened the Lightbox in a list.
          const shown = playing();
          if (!shown) {
            close();
            return true;
          }
          if (shown.paused) void shown.play().catch(() => {});
          else shown.pause();
          return true;
        }
        case "ArrowLeft":
        case "ArrowRight": {
          if (media(event.target)) return false;
          const direction = event.key === "ArrowRight" ? 1 : -1;
          // A video or audio file keeps the arrows wherever the focus is: they seek in it, as its own controls do. The
          // edge buttons and the film strip still step to the next file.
          const shown = playing();
          if (shown) {
            const end = Number.isFinite(shown.duration) ? shown.duration : shown.currentTime + MEDIA_SEEK;
            shown.currentTime = Math.min(end, Math.max(0, shown.currentTime + direction * MEDIA_SEEK));
            return true;
          }
          step(direction);
          return true;
        }
        case "+":
        case "=":
          zoomBy(1);
          return true;
        case "-":
          zoomBy(-1);
          return true;
        case "0":
          setZoom(1);
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  };

  // Touch: a sideways swipe steps, a pull down closes. A zoomed picture keeps its own drag.
  let touch: { x: number; y: number; top: boolean } | null = null;
  /** Nothing under the finger is scrolled down, such as a PDF's pages; otherwise a pull down scrolls back up. */
  const atTop = (target: EventTarget | null) => {
    for (let node = target instanceof Element ? target : null; node && node !== dialog; node = node.parentElement)
      if (node.scrollTop > 0) return false;
    return true;
  };
  const touchStart = (event: TouchEvent) => {
    const first = event.touches.length === 1 ? event.touches[0] : undefined;
    // the film strip and the controls keep their own touches
    const own = event.target instanceof Element && event.target.closest(".k2-lightbox-strip, .k2-floatbar");
    touch = first && zoom() === 1 && !own ? { x: first.clientX, y: first.clientY, top: atTop(event.target) } : null;
  };
  const touchMove = (event: TouchEvent) => {
    const first = event.touches[0];
    if (!touch || !first) return;
    const dy = first.clientY - touch.y;
    setPull(dy > 0 && dy > Math.abs(first.clientX - touch.x) && touch.top ? dy : 0);
  };
  const touchEnd = (event: TouchEvent) => {
    const last = event.changedTouches[0];
    const start = touch;
    touch = null;
    const pulled = pull();
    setPull(0);
    if (!start || !last) return;
    if (pulled > PULL_CLOSE) return close();
    const dx = last.clientX - start.x;
    if (Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(last.clientY - start.y)) step(dx < 0 ? 1 : -1);
  };
  /*
   * A press beside the file closes, like a press beside a dialog. The file fills the whole stage, so beside it is the
   * stage, the file's own box, or a PDF's ground beside its pages, but never the gap between two pages, where a text
   * selection may start, nor a scroll bar of that ground.
   */
  const stagePress = (event: MouseEvent) => {
    const target = event.target;
    if (target === stage || target === dialog) return close();
    if (!(target instanceof HTMLElement) || !target.matches(BESIDE)) return;
    const box = target.getBoundingClientRect();
    if (event.clientX - box.left >= target.clientWidth || event.clientY - box.top >= target.clientHeight) return;
    const column = target.querySelector("[data-pdf-page]")?.getBoundingClientRect();
    if (column && event.clientX >= column.left && event.clientX <= column.right) return;
    close();
  };

  // Registration and teardown both live in onMount: onCleanup also runs when an SSR render is disposed.
  onMount(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRing = ringOnReturn(opener);
    opener?.blur();
    setFull(views !== undefined && fullSheet(dialog));
    dialog.showModal();
    // The file has the focus, not the first command: the keys step and zoom at once, and no ring lands on Open.
    stage.focus({ preventScroll: true });
    document.addEventListener("keydown", keys);
    onCleanup(() => document.removeEventListener("keydown", keys));
  });

  const shownName = () => title() ?? item()?.name ?? "";
  const meta = () => {
    const current = item();
    if (!current) return "";
    const facts = title() ? [current.name, current.meta] : [current.meta];
    if (kind() === "office") facts.push(t().viewOnly);
    return facts.filter(Boolean).join(" · ");
  };
  const pageLabel = () =>
    SPREADSHEET.test(item()?.name ?? "")
      ? t().sheet({ number: page() + 1, total: pages() })
      : t().page({ number: page() + 1, total: pages() });
  const download = () => {
    const current = item();
    if (current?.downloadUrl) return <Button variant="ghost" icon="download" label={t().download} href={current.downloadUrl} download />;
    const run = current?.onDownload;
    return run ? <Button variant="ghost" icon="download" label={t().download} onClick={() => run()} /> : null;
  };

  return (
    <dialog
      ref={dialog}
      class="k2-lightbox"
      aria-label={shownName()}
      data-kind={kind()}
      style={pull() ? { "--k2-lightbox-pull": String(Math.min(1, pull() / (PULL_CLOSE * 2))) } : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onMouseDown={stagePress}
      onTouchStart={touchStart}
      onTouchMove={touchMove}
      onTouchEnd={touchEnd}
    >
      <div class="k2-lightbox-main">
        <div ref={stage} class="k2-lightbox-stage" tabIndex={-1} data-zoomed={zoom() !== 1 ? "" : undefined}>
          {/* Keyed by position and item: each file mounts its own stage and starts its own loading. */}
          <Show keyed when={item()}>
            {(shown) => (
              <Show
                when={shown.content}
                fallback={
                  <Show keyed when={kind()}>
                    {(shownKind) => (
                      <LightboxStage
                        item={shown}
                        kind={shownKind}
                        views={views}
                        zoom={zoom}
                        onPages={setPages}
                        onPage={setPage}
                        onTitle={setTitle}
                        onFailed={setFailed}
                      />
                    )}
                  </Show>
                }
              >
                {(content) => <div class="k2-lightbox-view">{content()()}</div>}
              </Show>
            )}
          </Show>
        </div>
        <Show when={props.items.length > 1}>
          <button
            type="button"
            class="k2-lightbox-edge"
            data-direction="previous"
            aria-label={t().previous}
            title={`${t().previous} (←)`}
            style={{ visibility: index() > 0 ? "visible" : "hidden" }}
            onClick={() => step(-1)}
          >
            <Icon name="chevron-left" />
          </button>
          <button
            type="button"
            class="k2-lightbox-edge"
            data-direction="next"
            aria-label={t().next}
            title={`${t().next} (→)`}
            style={{ visibility: index() < props.items.length - 1 ? "visible" : "hidden" }}
            onClick={() => step(1)}
          >
            <Icon name="chevron-right" />
          </button>
        </Show>
      </div>
      <div class="k2-lightbox-head">
        <p class="k2-lightbox-name">
          <b onPointerEnter={showTruncatedTitle}>{shownName()}</b>
          <Show when={meta()}>
            <span>{meta()}</span>
          </Show>
        </p>
        <div
          class="k2-lightbox-actions k2-floatbar k2-floatbar-plain"
          data-k2-part="Lightbox.Actions"
          role="group"
          aria-label={t().actions}
        >
          <Show when={item()?.open}>
            {(open) => (
              <Button variant="ghost" icon="external-link" onClick={() => open().onOpen()}>
                {open().label ?? t().open}
              </Button>
            )}
          </Show>
          <Show when={item()}>{(shown) => props.actions?.(shown())}</Show>
          {/* the item's own commands: with their words on a wide screen, in the "…" menu on a narrow one */}
          <For each={item()?.actions ?? []}>
            {(action) => (
              <span class="k2-lightbox-wide">
                <Button variant="ghost" icon={tabler(action.icon)} onClick={() => action.onClick()}>
                  {action.label}
                </Button>
              </span>
            )}
          </For>
          <Show when={item()?.actions?.length}>
            <span class="k2-lightbox-narrow">
              <Menu
                items={(item()?.actions ?? []).map((action) => ({
                  label: action.label,
                  icon: tabler(action.icon),
                  onClick: action.onClick,
                }))}
              />
            </span>
          </Show>
          {download()}
          <span class="k2-lightbox-separator" aria-hidden="true" />
          <Button variant="ghost" icon="x" label={t().close} onClick={close} />
        </div>
      </div>
      {/* The pill keeps its place for every file, so nothing moves; files without zoom or pages, and files that could
          not load, leave it hidden. */}
      <div class="k2-lightbox-bar" style={{ visibility: zooms() || paged() ? "visible" : "hidden" }}>
        <div class="k2-lightbox-tools k2-floatbar k2-floatbar-plain" data-k2-part="Lightbox.Tools" role="group" aria-label={t().view}>
          <Button
            variant="ghost"
            icon="minus"
            label={t().zoomOut}
            disabled={!zooms() || zoom() <= ZOOM_STEPS[0]}
            onClick={() => zoomBy(-1)}
          />
          <span class="k2-lightbox-percent" aria-live="polite">
            {zooms() ? t().percent({ value: Math.round(zoom() * 100) }) : ""}
          </span>
          <Button
            variant="ghost"
            icon="plus"
            label={t().zoomIn}
            disabled={!zooms() || zoom() >= ZOOM_STEPS[ZOOM_STEPS.length - 1]!}
            onClick={() => zoomBy(1)}
          />
          <Show when={paged()}>
            <span class="k2-lightbox-separator" aria-hidden="true" />
            <span class="k2-lightbox-page">{pageLabel()}</span>
          </Show>
        </div>
      </div>
      <Show when={props.items.length > 1}>
        <nav
          ref={strip}
          class="k2-lightbox-strip k2-floatbar k2-floatbar-plain"
          data-k2-part="Lightbox.Strip"
          aria-label={t().files}
          on:keydown={stripKeys}
        >
          <For each={props.items}>
            {(entry, position) => {
              const current = () => position() === index();
              return (
                <button
                  type="button"
                  class="k2-lightbox-thumb"
                  aria-label={current() ? `${entry.name}, ${t().current}` : entry.name}
                  title={entry.name}
                  aria-current={current() ? "true" : undefined}
                  tabIndex={current() ? 0 : -1}
                  onClick={() => props.onIndexChange(position())}
                >
                  <Show when={entry.thumbnail} fallback={<Icon name={fileGlyph(entry)} />}>
                    {(src) => <img src={src()} alt="" draggable={false} />}
                  </Show>
                </button>
              );
            }}
          </For>
        </nav>
      </Show>
    </dialog>
  );
};

/** One file on the stage: it loads, and shows a placeholder after a short wait, a failure with retry, or the file. */
const LightboxStage = (props: {
  item: LightboxItem;
  kind: Kind;
  /** Loads the text renderer; a text file is "none" without it. */
  views: (() => Promise<Views>) | undefined;
  zoom: Accessor<number>;
  onPages: (pages: number) => void;
  onPage: (page: number) => void;
  onTitle: (title: string | null) => void;
  /** The file could not load (true), or loads again or is drawn (false). */
  onFailed: (failed: boolean) => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  // Each attempt mounts the content anew; "Try again" starts the next one.
  const [attempt, setAttempt] = createSignal(0);
  const [views, setViews] = createSignal<Views | null>(null);
  const [state, setState] = createSignal<"loading" | "ready" | "failed">(props.kind === "none" ? "ready" : "loading");
  const placeholder = createDelayedLoading(() => state() === "loading");
  createEffect(() => props.onFailed(state() === "failed"));
  const [document_, setDocument] = createSignal<Blob | null>(null);
  const [Pdf, setPdf] = createSignal<PdfView | null>(null);
  // The address the browser reads; a resolver runs once per attempt, so a retry asks for a fresh signed address.
  const [source, setSource] = createSignal<string | null>(null);
  const failed = () => setState("failed");
  const ready = () => setState("ready");
  const downloadable = () => Boolean(props.item.downloadUrl || props.item.onDownload);
  const download = (variant: "primary" | "secondary") => {
    if (props.item.downloadUrl)
      return (
        <Button variant={variant} icon="download" href={props.item.downloadUrl} download>
          {t().download}
        </Button>
      );
    const run = props.item.onDownload;
    return run ? (
      <Button variant={variant} icon="download" onClick={() => run()}>
        {t().download}
      </Button>
    ) : null;
  };

  // Each attempt owns a signal: moving on, closing, or trying again stops what the previous one still loads.
  let loading: AbortController | undefined;
  onCleanup(() => loading?.abort());
  const signal = () => loading?.signal ?? new AbortController().signal;
  const settle =
    <T,>(then: (value: T) => void) =>
    (value: T) => {
      if (!signal().aborted) then(value);
    };
  const fail = () => {
    if (!signal().aborted) failed();
  };
  const resolveSource = (): Promise<string | null> => {
    const src = props.item.src;
    return typeof src === "function" ? src(signal()) : Promise.resolve(src ?? null);
  };

  // Addresses, PDFs from bytes and preview PDFs load here; the viewers then draw them.
  createEffect(
    on(attempt, () => {
      loading?.abort();
      loading = new AbortController();
      setState(props.kind === "none" ? "ready" : "loading");
      setDocument(null);
      setSource(null);
      if (props.kind === "none") return;
      if (props.kind === "text" && props.views)
        props.views().then(
          settle((loaded: Views) => setViews(() => loaded)),
          fail,
        );
      if (props.kind === "pdf" || props.kind === "office")
        loadPdfView().then(
          settle((view: PdfView) => setPdf(() => view)),
          fail,
        );
      if (props.kind === "office" && props.item.preview) props.item.preview(signal()).then(settle(setDocument), fail);
      else if (props.kind === "pdf" && !props.item.src)
        props.item.load?.(signal()).then(
          settle((content: FileViewContent) => setDocument(bytes(content))),
          fail,
        );
      else if (props.item.src)
        resolveSource().then(
          settle((value: string | null) => {
            if (!value) return failed();
            setSource(value);
            // a PDF's address is read here, with the page's credentials, and its pages drawn from the bytes
            if (props.kind === "pdf")
              fetch(value, { credentials: "same-origin", signal: signal() })
                .then((response) => (response.ok ? response.blob() : Promise.reject(new Error(String(response.status)))))
                .then(settle(setDocument), fail);
            // the video shows its own loading; the frame is ready as soon as it has an address
            if (props.kind === "video") ready();
          }),
          fail,
        );
    }),
  );

  /*
   * A video or audio file takes the focus once it is there, so its own keys and the screen reader start on it. The
   * focus moves only while it still rests on the stage or the page, never away from a control the person chose.
   */
  const focusMedia = (shown: HTMLMediaElement) =>
    queueMicrotask(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.classList.contains("k2-lightbox-stage")) shown.focus({ preventScroll: true });
    });

  return (
    <div class="k2-lightbox-content" data-state={state()}>
      <Show when={state() === "failed"}>
        <div class="k2-lightbox-notice" role="alert">
          <Icon name="file-alert" />
          <b>{props.kind === "office" ? t().notPossible : t().failed}</b>
          <Show when={props.kind === "office"}>
            <span>{t().notPossibleHint}</span>
          </Show>
          <div class="k2-lightbox-notice-actions">
            <Show when={props.kind === "office" && props.item.open}>
              {(open) => <Button onClick={() => open().onOpen()}>{open().label ?? t().open}</Button>}
            </Show>
            <Show when={props.kind !== "office"}>
              <Button variant="secondary" icon="refresh" onClick={() => setAttempt((value) => value + 1)}>
                {t().retry}
              </Button>
            </Show>
            {download("secondary")}
          </div>
        </div>
      </Show>
      <Show when={placeholder()}>
        <div class="k2-lightbox-placeholder" data-kind={props.kind} role="status" aria-label={t().loading}>
          <Show when={props.kind === "office"}>
            <span>{t().converting}</span>
          </Show>
        </div>
      </Show>
      <Show keyed when={state() !== "failed" && attempt() + 1}>
        <Switch>
          <Match when={props.kind === "image" && source()}>
            {(src) => <LightboxImage src={src()} name={props.item.name} zoom={props.zoom} onReady={ready} onError={failed} />}
          </Match>
          <Match when={(props.kind === "pdf" || props.kind === "office") && document_()}>
            {(data) => (
              <Show when={Pdf()}>
                {(View) => (
                  <Dynamic
                    component={View()}
                    data={data()}
                    title={props.item.name}
                    scale={props.zoom()}
                    onReady={(drawn: { pages: number }) => {
                      props.onPages(drawn.pages);
                      ready();
                    }}
                    onPage={props.onPage}
                    onError={failed}
                  />
                )}
              </Show>
            )}
          </Match>
          <Match when={props.kind === "video" && source()}>
            {(src) => (
              <LightboxVideo
                src={src()}
                name={props.item.name}
                renew={typeof props.item.src === "function" ? resolveSource : undefined}
                onShown={focusMedia}
                onError={failed}
              />
            )}
          </Match>
          <Match when={props.kind === "audio" && source()}>
            {(src) => (
              <div class="k2-lightbox-audio">
                <span class="k2-lightbox-tile">
                  <Icon name={fileGlyph(props.item)} />
                </span>
                <audio
                  ref={focusMedia}
                  src={src()}
                  controls
                  preload="metadata"
                  aria-label={props.item.name}
                  onLoadedMetadata={ready}
                  onError={failed}
                />
              </div>
            )}
          </Match>
          <Match when={props.kind === "text" && views()}>
            {(loaded) => {
              const FileView = loaded().FileView;
              return (
                <article class="k2-lightbox-text" style={{ "--k2-lightbox-text-scale": String(props.zoom()) }}>
                  <FileView
                    variant="plain"
                    file={props.item.file ?? { path: props.item.name }}
                    load={() =>
                      props.item.load!(signal()).then(
                        (content) => {
                          ready();
                          return content;
                        },
                        (error: unknown) => {
                          failed();
                          throw error;
                        },
                      )
                    }
                    onDocumentTitle={props.onTitle}
                  />
                </article>
              );
            }}
          </Match>
          <Match when={props.kind === "none"}>
            <div class="k2-lightbox-notice">
              <span class="k2-lightbox-tile">
                <Icon name={fileGlyph(props.item)} />
              </span>
              <b>{t().noPreview}</b>
              <span>{downloadable() ? t().noPreviewHint : props.item.meta}</span>
              <Show when={downloadable()}>
                {/* the one main deed on the screen: Open in the head stays neutral */}
                <div class="k2-lightbox-notice-actions">{download("primary")}</div>
              </Show>
            </div>
          </Match>
        </Switch>
      </Show>
    </div>
  );
};

/**
 * A video with the browser's controls. A short-lived address that runs out while it plays (`renew`) is asked for
 * anew and the video goes on where it stood, as often as each renewed address held for a while (the rule of
 * `VideoPlayer` in @k2b/ui); a video that still cannot play fails with "Try again". The keys of `VideoPlayer` work on
 * the focused video in every engine, also in WebKit, whose own controls have none: Space and k play and pause, ← and
 * → seek, m mutes and f goes full screen.
 */
const LightboxVideo = (props: {
  src: string;
  name: string;
  renew?: () => Promise<string | null>;
  onShown: (video: HTMLMediaElement) => void;
  onError: () => void;
}): JSX.Element => {
  const [src, setSrc] = createSignal(props.src);
  // the last renewal: where the video goes on, whether it played, and when the renewed address showed that point
  let renewal: { at: number; play: boolean; resumed: boolean; readyAt: number | null } | null = null;
  /** The renewed address holds once the video shows the point where it goes on. */
  const ready = (event: Event & { currentTarget: HTMLVideoElement }) => {
    const element = event.currentTarget;
    if (renewal?.resumed && renewal.readyAt === null && !element.seeking && element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
      renewal.readyAt = performance.now();
  };
  const toggle = (element: HTMLVideoElement) => {
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  };
  const fullscreen = (element: HTMLVideoElement) => {
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    if (element.requestFullscreen) return void element.requestFullscreen().catch(() => {});
    // Safari on iOS has no element fullscreen for video, only its own player.
    if ("webkitEnterFullscreen" in element && typeof element.webkitEnterFullscreen === "function") element.webkitEnterFullscreen();
  };
  /** Whether the video was paused when Space went down; null while no Space press is open. */
  let spacePaused: boolean | null = null;
  // Native listeners on the video itself, so the Lightbox's own keys see them as handled.
  const keyDown = (event: KeyboardEvent) => {
    const element = event.currentTarget;
    if (event.altKey || event.ctrlKey || event.metaKey || !(element instanceof HTMLVideoElement)) return;
    switch (event.key) {
      case " ":
        // Chromium toggles on release whatever the page does, so Space waits for it and toggles only if it did not.
        if (!event.repeat) spacePaused = element.paused;
        break;
      case "k":
        toggle(element);
        break;
      case "ArrowLeft":
        element.currentTime = Math.max(0, element.currentTime - MEDIA_SEEK);
        break;
      case "ArrowRight":
        element.currentTime = Number.isFinite(element.duration)
          ? Math.min(element.duration, element.currentTime + MEDIA_SEEK)
          : element.currentTime + MEDIA_SEEK;
        break;
      case "m":
        element.muted = !element.muted;
        break;
      case "f":
        fullscreen(element);
        break;
      default:
        return;
    }
    event.preventDefault();
  };
  const keyUp = (event: KeyboardEvent) => {
    const element = event.currentTarget;
    if (event.key !== " " || spacePaused === null || !(element instanceof HTMLVideoElement)) return;
    const paused = spacePaused;
    spacePaused = null;
    setTimeout(() => {
      if (element.paused === paused) toggle(element);
    });
  };
  return (
    <video
      ref={props.onShown}
      class="k2-lightbox-video"
      src={src()}
      controls
      playsinline
      preload="metadata"
      aria-label={props.name}
      on:keydown={keyDown}
      on:keyup={keyUp}
      onLoadedMetadata={(event) => {
        if (!renewal || renewal.resumed) return;
        renewal.resumed = true;
        event.currentTarget.currentTime = renewal.at;
        if (renewal.play) void event.currentTarget.play().catch(() => {});
      }}
      onLoadedData={ready}
      onSeeked={ready}
      onError={(event) => {
        const renew = props.renew;
        // a renewed address that failed again before it held for a while is no expiry: the video cannot play
        const recent = renewal && (renewal.readyAt === null || performance.now() - renewal.readyAt < RENEWED_GRACE_MS);
        if (!renew || recent) return props.onError();
        renewal = { at: event.currentTarget.currentTime, play: !event.currentTarget.paused, resumed: false, readyAt: null };
        renew().then((fresh) => (fresh ? setSrc(fresh) : props.onError()), props.onError);
      }}
    />
  );
};

/** A picture fitted to the stage; zoomed in, it follows the pointer while dragged. */
const LightboxImage = (props: { src: string; name: string; zoom: Accessor<number>; onReady: () => void; onError: () => void }) => {
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  const [dragging, setDragging] = createSignal(false);
  createEffect(
    on(props.zoom, (value) => {
      if (value <= 1) setPan({ x: 0, y: 0 });
    }),
  );
  let start: { x: number; y: number; panX: number; panY: number } | null = null;
  const stop = () => {
    start = null;
    setDragging(false);
  };
  return (
    <img
      class="k2-lightbox-image"
      src={props.src}
      alt={props.name}
      draggable={false}
      data-dragging={dragging() ? "" : undefined}
      style={{ transform: `translate(${pan().x}px, ${pan().y}px) scale(${props.zoom()})` }}
      onLoad={props.onReady}
      onError={props.onError}
      onPointerDown={(event) => {
        if (props.zoom() <= 1) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        start = { x: event.clientX, y: event.clientY, panX: pan().x, panY: pan().y };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!start) return;
        setPan({ x: start.panX + event.clientX - start.x, y: start.panY + event.clientY - start.y });
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
    />
  );
};
