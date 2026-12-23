import { fileIcons } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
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
import { fileViewExtension, getFileViewPreviewKind, maxPreviewBytes } from "../content/file-view-preview";
import { returnFocus, ringOnReturn } from "../internal/focus-return";
import { showTruncatedTitle } from "../internal/truncated-title";
import { createDelayedLoading } from "../surfaces/Skeleton";
import { swipeDirection } from "./behavior/swipe";
import { Button } from "./button";
import { Icon } from "./icon";
import type { LightboxItem, LightboxProps, LightboxRenderers } from "./lightbox";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { printSurface } from "./lightbox-paper";
import type { PdfControls, ReadingPlace } from "./lightbox-pdf";
import { Menu } from "./menu";
import { tipText } from "./tips";

/*
 * The frame of the v2 Lightbox, loaded by its shell (lightbox.tsx) when one opens. Pictures, video, audio, content and
 * files without a preview are drawn here; PDFs and preview PDFs by the pages of lightbox-pdf.tsx, loaded when one opens
 * (#6153). Text is drawn by the `FileView` of @k2b/ui that the caller's `renderers` loads, on a page with its full
 * stylesheet; without either a text file shows its icon, facts and Download (#6121). The frame names no v1 renderer
 * itself: an island of v2 alone never reaches them, not even lazily, which would move the v1 helpers v2 shares with
 * them into its first script at their full size.
 */
/** The renderers load with the first file that needs them; a failed load is tried again with the file's next attempt. */
const viewsOf = (load: NonNullable<LightboxProps["renderers"]>) => {
  let views: Promise<LightboxRenderers> | undefined;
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

type Kind = "image" | "pdf" | "office" | "video" | "audio" | "text" | "content" | "table" | "none";
const ZOOM_STEPS = [0.025, 0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;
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

// A workbook can be larger than plain text. Match the 64 MiB input budget of the workbook reader.
const workbookBytes = 64 * 1024 * 1024;
const workbook = (item: LightboxItem) =>
  fileViewExtension(item.file?.path ?? item.name) === "xlsx" ||
  item.file?.mediaType?.split(";")[0]?.toLowerCase() === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const kindOf = (item: LightboxItem, full: boolean): Kind => {
  if (item.content) return "content";
  const file = item.file ?? { path: item.name };
  const kind = getFileViewPreviewKind(file);
  if (
    (item.src || item.load) &&
    (kind === "delimited-text" || (workbook(item) && (file.size ?? 0) >= 0 && (file.size ?? 0) <= workbookBytes))
  )
    return "table";
  if (item.preview) return "office";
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
// Stop at the byte limit even on chunked responses or a missing/incorrect size in the file list.
const readFile = async (item: LightboxItem, signal: AbortSignal, table: boolean) => {
  const limit = table ? (workbook(item) ? workbookBytes : maxPreviewBytes["delimited-text"]) : maxPreviewBytes.pdf;
  const type = table ? "application/octet-stream" : "application/pdf";
  const over = () => new RangeError("File exceeds the preview budget");
  if (!item.src && item.load) {
    const data = await item.load(signal);
    signal.throwIfAborted();
    if (data.content.length > (data.encoding === "base64" ? 4 * Math.ceil(limit / 3) : limit)) throw over();
    const blob = new Blob([data.encoding === "base64" ? Uint8Array.from(atob(data.content), (c) => c.charCodeAt(0)) : data.content], {
      type,
    });
    if (blob.size > limit) throw over();
    return blob;
  }
  const url = typeof item.src === "function" ? await item.src(signal) : item.src;
  if (!url) throw new Error("Missing file source");
  const response = await fetch(url, { signal, credentials: "same-origin", redirect: table ? "error" : "follow" });
  if (!response.ok || !response.body) throw new Error(String(response.status));
  const reader = response.body.getReader();
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit) throw over();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw over();
      chunks.push(chunk.value);
    }
    return new Blob(chunks, { type });
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
};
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
  const [localIndex, setLocalIndex] = createSignal(0);
  const [expanded, setExpanded] = createSignal(!props.embedded);
  const [width, setWidth] = createSignal(0);
  const [pdf, setPdf] = createSignal<PdfControls>();
  const places = new WeakMap<LightboxItem, ReadingPlace>();
  const place = (entry: LightboxItem) => {
    const saved = places.get(entry) ?? { angle: 0 };
    places.set(entry, saved);
    return saved;
  };
  const [angle, setAngle] = createSignal(0);
  const turn = () => setAngle((value) => (value + 90) % 360);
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

  const index = () => Math.max(0, Math.min(props.index ?? localIndex(), props.items.length - 1));
  const choose = (n: number) => {
    if (!props.items.length) return;
    const next = (n + props.items.length) % props.items.length;
    if (next === index()) return;
    if (props.embedded && props.index === undefined) setLocalIndex(next);
    props.onIndexChange?.(next);
  };
  const item = () => props.items[index()];
  const kind = createMemo((): Kind => {
    const shown = item();
    return shown ? kindOf(shown, full()) : "none";
  });
  /** The shown video or audio element, once the file plays on the stage. */
  const playing = () =>
    kind() === "video" || kind() === "audio" ? (stage?.querySelector<HTMLMediaElement>("video, audio") ?? null) : null;
  createEffect(
    on(item, (active, previous) => {
      if (previous) Object.assign(place(previous), { zoom: zoom(), angle: angle(), scroll: stage?.scrollTop });
      const saved = active && place(active);
      setPdf(undefined);
      setAngle(saved?.angle ?? 0);
      setZoom(saved?.zoom ?? 1);
      if (stage) stage.scrollTop = saved?.scroll ?? 0;
      setPages(0);
      setPage(0);
      setTitle(null);
      setFailed(false);
    }),
  );
  /** Zoom and the page counter serve a file that is drawn or still loading, never one that failed. */
  const printable = () => !failed() && (kind() === "image" || kind() === "text");
  const [touchWorkspace, setTouchWorkspace] = createSignal(false);
  // Keep the full file header if it owns a command or metadata.
  const gallery = () => {
    const file = item();
    return (
      touchWorkspace() &&
      !props.embedded &&
      kind() === "image" &&
      !props.actions &&
      !file?.meta &&
      !file?.actions?.length &&
      !file?.open &&
      !file?.onDownload &&
      !file?.downloadUrl
    );
  };
  const fitImage = (mode: "page" | "width") => {
    const image = stage.querySelector<HTMLImageElement>(".k2-lightbox-image");
    if (!image?.naturalWidth) return;
    const rotated = angle() % 180 !== 0;
    const frame = image.parentElement;
    if (!frame) return;
    const width = frame.clientWidth / (rotated ? image.offsetHeight : image.offsetWidth);
    const height = frame.clientHeight / (rotated ? image.offsetWidth : image.offsetHeight);
    setZoom(Math.max(ZOOM_STEPS[0], Math.min(mode === "page" ? Math.min(width, height) : width, 5)));
  };
  const zooms = () => zoomable(kind()) && !failed();
  const paged = () => pages() > 0 && !failed();
  const [roving, setRoving] = createSignal<number>();
  const pointer = () => roving() ?? index();
  createEffect(on(index, () => setRoving(undefined)));
  const stripWindow = createMemo(() => {
    const count = props.items.length;
    const size = Math.min(count, width() < 380 ? 3 : width() < 621 ? 5 : width() < 880 ? 7 : 9);
    const start = count === size ? 0 : pointer() - Math.floor(size / 2);
    return Array.from({ length: size }, (_, i) => (start + i + count) % count);
  });
  const stripKeys = (event: KeyboardEvent) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest(".k2-lightbox-thumb")) return;
    const next = { ArrowLeft: pointer() - 1, ArrowRight: pointer() + 1, Home: 0, End: props.items.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setRoving((next + props.items.length) % props.items.length);
    strip?.querySelector<HTMLButtonElement>('.k2-lightbox-thumb[tabindex="0"]')?.focus({ preventScroll: true });
  };
  const step = (direction: 1 | -1) => choose(index() + direction);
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
  const toggleSize = () => {
    const active = document.activeElement;
    dialog.close();
    if (expanded()) dialog.open = true;
    else dialog.showModal();
    setExpanded(!expanded());
    if (active instanceof HTMLElement && dialog.contains(active)) active.focus({ preventScroll: true });
  };
  const close = () => {
    if (props.embedded) {
      if (expanded()) toggleSize();
      return;
    }
    if (dialog.open) dialog.close();
    returnFocus(opener, openerRing);
    props.onClose();
  };

  // A key belongs to the Lightbox while focus is inside it, or on the page with no other dialog open above it.
  const ownsKey = (target: EventTarget | null) =>
    target instanceof Node &&
    (dialog.contains(target) ||
      (expanded() && target === document.body && Array.from(document.querySelectorAll("dialog[open]")).every((open) => open === dialog)));
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !ownsKey(event.target)) return;
    if (pdf()?.key(event)) return;
    if (printable() && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      window.print();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (props.embedded && !expanded() && event.key === "Escape") return;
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
    touch =
      first && expanded() && kind() !== "table" && zoom() <= 1 && !own
        ? { x: first.clientX, y: first.clientY, top: atTop(event.target) }
        : null;
  };
  const touchMove = (event: TouchEvent) => {
    const first = event.touches[0];
    if (!touch || !first) return;
    const dy = first.clientY - touch.y;
    setPull(touch.top && swipeDirection(first.clientX - touch.x, dy) === "down" ? dy : 0);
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
    if (Math.abs(dx) <= SWIPE) return;
    const direction = swipeDirection(dx, last.clientY - start.y);
    if (direction === "left" || direction === "right") step(direction === "left" ? 1 : -1);
  };
  /*
   * A press beside the file closes, like a press beside a dialog. The file fills the whole stage, so beside it is the
   * stage, the file's own box, or a PDF's ground beside its pages, but never the gap between two pages, where a text
   * selection may start, nor a scroll bar of that ground.
   */
  const stagePress = (event: MouseEvent) => {
    if (props.embedded || kind() === "table") return;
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
    const scope = new AbortController();
    setTouchWorkspace(!!dialog.closest(".k2-ws[data-k2-touch]"));
    // Let the viewer finish its own swipe. Otherwise the next tap can be
    // consumed by Chromium to stop inertial scrolling.
    if (touchWorkspace())
      stage.addEventListener(
        "touchmove",
        (event) => {
          if (gallery() && event.cancelable && event.touches.length === 1) event.preventDefault();
        },
        { passive: false, signal: scope.signal },
      );
    printSurface(dialog, scope.signal, (paper) => {
      paper.replaceChildren();
      if (!printable()) return;
      const image = stage.querySelector<HTMLImageElement>(".k2-lightbox-image");
      if (image?.complete) {
        const copy = new Image();
        copy.src = image.currentSrc;
        paper.append(copy);
      }
      const text = stage.querySelector<HTMLElement>(".k2-lightbox-text");
      if (text) {
        const copy = document.createElement("pre");
        copy.textContent = text.innerText;
        paper.append(copy);
      }
    });
    onCleanup(() => scope.abort());
    setFull(views !== undefined && (fullSheet(document.body) || fullSheet(dialog)));
    // Only the mounted dialog can see a stylesheet scoped to a local .k2b-ui container.
    if (DEV)
      createEffect(() => {
        const shown = item();
        if (shown && kind() === "none" && kindOf(shown, true) !== "none")
          console.warn(
            `Lightbox: "${shown.name}" shows no preview: ${views ? "its view needs the stylesheet of @k2b/ui with a .k2b-ui ancestor" : "pass renderers={lightboxRenderers} from @k2b/ui"}.`,
          );
      });
    if (props.embedded) dialog.open = true;
    else {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openerRing = ringOnReturn(opener);
      opener?.blur();
      dialog.showModal();
      stage.focus({ preventScroll: true });
    }
    const size = new ResizeObserver(() => setWidth(dialog.clientWidth));
    size.observe(dialog);
    setWidth(dialog.clientWidth);
    onCleanup(() => size.disconnect());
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
      data-touch-gallery={gallery() ? "" : undefined}
      data-inline={!expanded() ? "" : undefined}
      style={pull() ? { "--k2-lightbox-pull": String(Math.min(1, pull() / (PULL_CLOSE * 2))) } : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onMouseDown={stagePress}
      onTouchStart={touchStart}
      onTouchMove={touchMove}
      onTouchEnd={touchEnd}
      onTouchCancel={() => {
        touch = null;
        setPull(0);
      }}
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
                        angle={angle()}
                        place={place(shown)}
                        initialFit={props.initialFit}
                        initialPages={props.initialPages ?? (props.embedded ? "closed" : "auto")}
                        onScale={setZoom}
                        onPdf={setPdf}
                        onPages={setPages}
                        onPage={setPage}
                        onTitle={setTitle}
                        onFailed={(failed) => {
                          setFailed(failed);
                          if (failed && expanded() && document.activeElement === document.body && dialog.open)
                            stage.focus({ preventScroll: true });
                        }}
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
      </div>
      <div class="k2-lightbox-head">
        <Show when={pdf()}>
          {(tools) => (
            <Button variant="ghost" icon="layout-sidebar" label={t().pages} pressed={tools().sidebar()} onClick={tools().toggle} />
          )}
        </Show>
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
          <Show when={pdf()}>
            {(tools) => (
              <>
                <Button variant="ghost" icon="search" label={t().search} onClick={tools().find} />
                <Button variant="ghost" icon="printer" label={t().print} onClick={tools().print} />
                <Show when={!item()?.actions?.some((a) => tabler(a.icon) === "external-link")}>
                  <Button variant="ghost" icon="external-link" label={t().newTab} onClick={tools().open} />
                </Show>
              </>
            )}
          </Show>
          <Show when={printable() && !gallery()}>
            <Button variant="ghost" icon="printer" label={t().print} onClick={() => window.print()} />
          </Show>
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
          <Show when={props.embedded} fallback={<Button variant="ghost" icon="x" label={t().close} onClick={close} />}>
            <Button
              variant="ghost"
              icon={expanded() ? "arrows-minimize" : "arrows-maximize"}
              label={expanded() ? t().shrink : t().expand}
              onClick={toggleSize}
            />
          </Show>
        </div>
      </div>
      {/* The pill keeps its place for every file, so nothing moves; files without zoom or pages, and files that could
          not load, leave it hidden. */}
      <div class="k2-lightbox-bar" style={{ visibility: zooms() || paged() ? "visible" : "hidden" }}>
        <div class="k2-lightbox-tools k2-floatbar k2-floatbar-plain" data-k2-part="Lightbox.Tools" role="group" aria-label={t().view}>
          <Show when={paged()}>
            <span class="k2-lightbox-page" aria-live="polite">
              {pageLabel()}
            </span>
            <input
              class="k2-lightbox-jump"
              aria-label={t().goPage}
              inputmode="numeric"
              value={page() + 1}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (isComposingKey(e)) return;
                if (e.key === "Enter") {
                  pdf()?.jump(Number(e.currentTarget.value) - 1);
                  e.currentTarget.blur();
                }
              }}
              onBlur={(e) => {
                e.currentTarget.value = String(page() + 1);
              }}
            />
            <span>/ {pages()}</span>
            <span class="k2-lightbox-separator" aria-hidden="true" />
          </Show>
          <Button
            variant="ghost"
            icon="minus"
            label={t().zoomOut}
            disabled={!zooms() || zoom() <= ZOOM_STEPS[0]}
            onClick={() => zoomBy(-1)}
          />
          <Menu
            variant="ghost"
            items={[
              ...(kind() === "image"
                ? [
                    { label: t().whole, icon: "arrows-minimize", onClick: () => fitImage("page") },
                    { label: t().width, icon: "arrows-horizontal", onClick: () => fitImage("width") },
                    "separator" as const,
                  ]
                : []),
              ...(pdf()
                ? [
                    { label: t().whole, icon: "arrows-minimize", onClick: () => pdf()?.fit("page") },
                    { label: t().width, icon: "arrows-horizontal", onClick: () => pdf()?.fit("width") },
                    { label: t().first, icon: "arrow-bar-to-up", onClick: () => pdf()?.jump(0) },
                    { label: t().last, icon: "arrow-bar-to-down", onClick: () => pdf()?.jump(pages() - 1) },
                    "separator" as const,
                  ]
                : []),
              ...ZOOM_STEPS.filter((n) => n >= 0.25).map((n) => ({
                label: t().percent({ value: n * 100 }),
                checked: Math.abs(zoom() - n) < 0.001,
                onClick: () => setZoom(n),
              })),
            ]}
          >
            <span class="k2-lightbox-percent" aria-live="polite">
              {zooms() ? t().percent({ value: Math.round(zoom() * 100) }) : ""}
            </span>
          </Menu>
          <Button
            variant="ghost"
            icon="plus"
            label={t().zoomIn}
            disabled={!zooms() || zoom() >= ZOOM_STEPS[ZOOM_STEPS.length - 1]!}
            onClick={() => zoomBy(1)}
          />
          <Show when={pdf() || kind() === "image"}>
            <Button
              variant="ghost"
              icon="arrows-horizontal"
              label={t().width}
              onClick={() => (kind() === "image" ? fitImage("width") : pdf()?.fit("width"))}
            />
          </Show>
          <Show when={pdf() || kind() === "image"}>
            <Button variant="ghost" icon="rotate-clockwise" label={t().rotate} onClick={turn} />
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
          <button
            type="button"
            class="k2-lightbox-edge"
            data-direction="previous"
            aria-label={t().previous}
            data-k2-tip={tipText(props.items[(index() + props.items.length - 1) % props.items.length]?.name)}
            onClick={() => step(-1)}
          >
            <Icon name="chevron-left" />
          </button>
          <For each={stripWindow()}>
            {(position) => {
              const entry = () => props.items[position]!;
              const current = () => position === index();
              return (
                <button
                  type="button"
                  class="k2-lightbox-thumb"
                  aria-label={current() ? `${entry().name}, ${t().current}` : entry().name}
                  data-k2-tip={tipText(entry().name)}
                  aria-current={current() ? "true" : undefined}
                  tabIndex={position === pointer() ? 0 : -1}
                  onClick={() => {
                    setRoving(undefined);
                    choose(position);
                  }}
                >
                  <Show when={entry().thumbnail} fallback={<Icon name={fileGlyph(entry())} />}>
                    {(src) => <img src={src()} alt="" draggable={false} />}
                  </Show>
                </button>
              );
            }}
          </For>
          <button
            type="button"
            class="k2-lightbox-edge"
            data-direction="next"
            aria-label={t().next}
            data-k2-tip={tipText(props.items[(index() + 1) % props.items.length]?.name)}
            onClick={() => step(1)}
          >
            <Icon name="chevron-right" />
          </button>
          <Menu
            variant="ghost"
            items={props.items.map((file, n) => ({
              label: file.name,
              icon: fileGlyph(file),
              checked: n === index(),
              onClick: () => choose(n),
            }))}
          >
            {index() + 1} / {props.items.length}
          </Menu>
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
  views: (() => Promise<LightboxRenderers>) | undefined;
  zoom: Accessor<number>;
  angle: number;
  place: ReadingPlace;
  initialFit?: "width" | "page";
  initialPages: "closed" | "open" | "auto";
  onScale: (value: number) => void;
  onPdf: (tools: PdfControls | undefined) => void;
  onPages: (pages: number) => void;
  onPage: (page: number) => void;
  onTitle: (title: string | null) => void;
  /** The file could not load (true), or loads again or is drawn (false). */
  onFailed: (failed: boolean) => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  // Each attempt mounts the content anew; "Try again" starts the next one.
  const [attempt, setAttempt] = createSignal(0);
  const [views, setViews] = createSignal<LightboxRenderers | null>(null);
  const [state, setState] = createSignal<"loading" | "ready" | "failed">(props.kind === "none" ? "ready" : "loading");
  const placeholder = createDelayedLoading(() => state() === "loading");
  createEffect(() => props.onFailed(state() === "failed"));
  const [table, setTable] = createSignal<typeof import("./lightbox-table")>();
  const [document_, setDocument] = createSignal<Blob | null>(null);
  const [largePdf, setLargePdf] = createSignal<string>();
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
  let loading = new AbortController();
  onCleanup(() => loading.abort());
  const signal = () => loading.signal;
  const pdfFailed = (reason: "too-large" | "failed") => {
    const data = document_();
    if (reason === "too-large" && props.kind === "pdf" && data) {
      // The browser can open the same PDF even when an embedded scan exceeds our decoding limit.
      const url = URL.createObjectURL(data);
      signal().addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
      setLargePdf(url);
    }
    failed();
  };
  const resolveSource = (): Promise<string | null> => {
    const src = props.item.src;
    return typeof src === "function" ? src(signal()) : Promise.resolve(src ?? null);
  };

  // Addresses, PDFs from bytes and preview PDFs load here; the viewers then draw them.
  createEffect(
    on(attempt, () => {
      loading.abort();
      loading = new AbortController();
      const request = loading.signal;
      const settle =
        <T,>(then: (value: T) => void) =>
        (value: T) => {
          if (!request.aborted) then(value);
        };
      const fail = () => {
        if (!request.aborted) failed();
      };
      setViews(null);
      setState(props.kind === "none" ? "ready" : "loading");
      setDocument(null);
      setLargePdf(undefined);
      setSource(null);
      if (props.kind === "none") return;
      if (props.kind === "table") {
        import("./lightbox-table").then(
          settle((module) => setTable(module)),
          fail,
        );
        readFile(props.item, request, true).then(settle(setDocument), fail);
        return;
      }
      if (props.kind === "text" && props.views)
        props.views().then(
          settle((loaded: LightboxRenderers) => setViews(() => loaded)),
          fail,
        );
      if (props.kind === "pdf" || props.kind === "office")
        loadPdfView().then(
          settle((view: PdfView) => setPdf(() => view)),
          fail,
        );
      if (props.kind === "office" && props.item.preview) props.item.preview(signal()).then(settle(setDocument), fail);
      else if (props.kind === "pdf") readFile(props.item, request, false).then(settle(setDocument), fail);
      else if (props.item.src)
        resolveSource().then(
          settle((value: string | null) => {
            if (!value) return failed();
            setSource(value);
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
      if (!shown.closest("[data-inline]") && (!active || active === document.body || active.classList.contains("k2-lightbox-stage")))
        shown.focus({ preventScroll: true });
    });

  return (
    <div class="k2-lightbox-content" data-state={state()}>
      <Show when={state() === "failed"}>
        <div class="k2-lightbox-notice" role="alert">
          <Icon name="file-alert" />
          <b>{largePdf() ? t().pdfTooLarge : props.kind === "office" ? t().notPossible : t().failed}</b>
          <Show when={props.kind === "office"}>
            <span>{t().notPossibleHint}</span>
          </Show>
          <div class="k2-lightbox-notice-actions">
            <Show when={props.kind === "office" && props.item.open}>
              {(open) => <Button onClick={() => open().onOpen()}>{open().label ?? t().open}</Button>}
            </Show>
            <Show when={largePdf()}>
              {(url) => (
                <Button variant="secondary" icon="external-link" onClick={() => window.open(url(), "_blank", "noopener")}>
                  {t().newTab}
                </Button>
              )}
            </Show>
            <Show when={props.kind !== "office" && !largePdf()}>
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
            {(src) => (
              <LightboxImage src={src()} name={props.item.name} zoom={props.zoom} angle={props.angle} onReady={ready} onError={failed} />
            )}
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
                    angle={props.angle}
                    place={props.place}
                    initialFit={props.initialFit}
                    initialPages={props.initialPages}
                    onScale={props.onScale}
                    onPdf={props.onPdf}
                    onReady={(drawn: { pages: number }) => {
                      props.onPages(drawn.pages);
                      ready();
                    }}
                    onPage={props.onPage}
                    onError={pdfFailed}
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
          <Match when={props.kind === "table" && document_() && table()}>
            {(loaded) => (
              <Dynamic
                component={loaded().default}
                menu={Menu}
                workbook={workbook(props.item)}
                data={document_()!}
                name={props.item.name}
                onReady={ready}
                onError={failed}
              />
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
                    load={() => {
                      const request = signal();
                      return props.item.load!(request).then(
                        (content) => {
                          if (!request.aborted) ready();
                          return content;
                        },
                        (error: unknown) => {
                          if (!request.aborted) failed();
                          throw error;
                        },
                      );
                    }}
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
const LightboxImage = (props: {
  src: string;
  name: string;
  zoom: Accessor<number>;
  angle: number;
  onReady: () => void;
  onError: () => void;
}) => {
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  const [dragging, setDragging] = createSignal(false);
  createEffect(
    on([props.zoom, () => props.angle], () => {
      setPan({ x: 0, y: 0 });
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
      data-sideways={props.angle % 180 ? "" : undefined}
      data-dragging={dragging() ? "" : undefined}
      style={{ transform: `translate(${pan().x}px, ${pan().y}px) scale(${props.zoom()}) rotate(${props.angle}deg)` }}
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
        const element = event.currentTarget,
          frame = element.parentElement;
        if (!frame) return;
        const bounds = element.getBoundingClientRect();
        const limit = (n: number, excess: number) => Math.sign(n) * Math.min(Math.abs(n), Math.max(0, excess / 2));
        setPan({
          x: limit(start.panX + event.clientX - start.x, bounds.width - frame.clientWidth),
          y: limit(start.panY + event.clientY - start.y, bounds.height - frame.clientHeight),
        });
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
    />
  );
};
