import { isComposingKey } from "@k2b/stdlib/browser";
import {
  type Accessor,
  batch,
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
import { coveredForEscape, standAbove } from "../internal/open-layers";
import { resumeVideo } from "../internal/resume-video";
import { createDelayedLoading } from "../surfaces/Skeleton";
import { swipeDirection } from "./behavior/swipe";
import { Button } from "./button";
import { Icon } from "./icon";
import type { LightboxItem, LightboxProps, LightboxRenderers } from "./lightbox";
import { crowdedPlaces, LightboxFacts, LightboxFoot, type LightboxMeasure } from "./lightbox-facts";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { watchGestures } from "./lightbox-gestures";
import { LightboxImage } from "./lightbox-image";
import { LightboxPanel, LightboxSheet, type PanelTab } from "./lightbox-panel";
import { printSurface } from "./lightbox-paper";
import type { PdfControls, PdfFacts, PdfFailure } from "./lightbox-pdf";
import { fileSign, standIn, tabler } from "./lightbox-sign";
import type { TableMeasure, TableSettings } from "./lightbox-table";
import {
  clampZoom,
  type FitMode,
  type Grab,
  type LightboxGesture,
  MAX_ZOOM,
  MIN_ZOOM,
  outgrows,
  type ReadingPlace,
  ZOOM_CHOICES,
  ZOOM_STEP,
} from "./lightbox-zoom";
import { Menu, type MenuEntry } from "./menu";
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

/** Inputs that Enter presses, like a button. In any other input, and in a select, it submits the form. */
const PRESSED = /^(?:button|submit|reset|image|file|color)$/;

/** The buttons of the library that stand for a native radio, checkbox or switch. */
const CHOICE = '[role="radio"], [role="checkbox"], [role="switch"]';

type Kind = "image" | "pdf" | "office" | "video" | "audio" | "text" | "content" | "table" | "none";
/** What loads, what is drawn, and what could not load. */
type StageState = "loading" | "ready" | "failed";
const SWIPE = 60;
const PULL_CLOSE = 110;
/** Seconds the arrows seek in a video or audio file. */
const MEDIA_SEEK = 5;
/** A video shows without the facts of its picture after this wait. */
const VIDEO_FACTS_MS = 1000;
/** A newer state that takes longer than this shows a thin line meanwhile, as in `PdfViewer`. */
const NEWER_QUIET_MS = 400;
/** A renewed video address that held this long may be renewed again when it runs out (as in `VideoPlayer`). */
const RENEWED_GRACE_MS = 10_000;
const SPREADSHEET = /\.(xlsx?|ods|csv)$/i;
/** The boxes around a file that fills the stage; a press on them is a press beside the file. */
const BESIDE = ".k2-lightbox-content, .k2-lightbox-picture, .k2-lightbox-picture-stack, .k2-lightbox-pdf, .k2-lightbox-pdf-stack";
/** Up to this width of the viewer the panel comes from below; without a choice it opens at first from `ROOMY` on. */
const NARROW = 880;
const ROOMY = 1120;
/** With the focus in the panel these keys scroll it, not the document. */
const SCROLLS = /^(?:ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/;
/** From this many files on, each small picture on the strip carries its number: more files than the strip shows. */
const NUMBERED = 10;

/** The text renderer needs the full stylesheet of @k2b/ui, whose tokens stand on its `.k2b-ui` scope. */
const fullSheet = (inside: Element) => getComputedStyle(inside).getPropertyValue("--k2b-surface").trim() !== "";

// A workbook can be larger than plain text. Match the 64 MiB input budget of the workbook reader.
const workbookBytes = 64 * 1024 * 1024;
const workbook = (item: LightboxItem) =>
  fileViewExtension(item.file?.path ?? item.name) === "xlsx" ||
  item.file?.mediaType?.split(";")[0]?.toLowerCase() === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const kindOf = (item: LightboxItem, full: boolean): Kind => {
  if (item.content) return "content";
  if (item.file?.size === 0) return "none";
  const file = item.file ?? { path: item.name };
  const { path, mediaType } = file;
  // a video streams, and the size of a file says nothing about a picture that stands in for it
  const unbounded = standIn(item) || getFileViewPreviewKind({ path, mediaType }) === "video";
  const kind = getFileViewPreviewKind(unbounded ? { path, mediaType } : file);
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
/** These keep the shown state of a file until a newer one is drawn; the others start anew with it. */
const LASTING: readonly Kind[] = ["image", "pdf", "office", "table", "text"];
/** Two items in a row are states of one file only when the application says so; an equal name or address says nothing. */
const sameFile = (one: LightboxItem | undefined, other: LightboxItem) => Boolean(other.stateOf) && one?.stateOf === other.stateOf;
/** The file on the stage, through all its states. */
type StagedFile = {
  position: number;
  kind: Kind;
  place: ReadingPlace;
  /** The state a person sees, which every command takes; a newer one takes its place once it is drawn. */
  item: Accessor<LightboxItem>;
  show: (item: LightboxItem) => void;
};
/** A PDF or a file shown as one has pages. */
const paged = (kind: Kind) => kind === "pdf" || kind === "office";
/** These say how large, long or many they are once they are read. */
const MEASURED: readonly Kind[] = ["image", "pdf", "office", "video", "audio", "table"];
/** Pictures and pages have tools for their scale. A text scales by the keys alone; tables and media fit the view. */
const zoomable = (kind: Kind) => kind === "image" || paged(kind);
/** A drawing of lines has no pixels of its own. */
const vector = (item: LightboxItem) =>
  fileViewExtension(item.file?.path ?? item.name) === "svg" || /^\s*image\/svg/i.test(item.file?.mediaType ?? "");
/**
 * An SVG opened as a page of its own could run scripts, so it gets no "Open in new tab". A "#" or "?" is part of a name or
 * begins what follows an address, and nobody can tell which: "drawing.svg#a.png" counts as an SVG here, whatever it ends in.
 */
const scripted = (item: LightboxItem) => vector(item) || /\.svg[?#]/i.test(item.file?.path ?? item.name);
const DATA = /^data:/i;
/** A picture, video or sound in a data address. The type has no "+", so an SVG is none of them. */
const MEDIA_DATA = /^data:((?:image|video|audio)\/[\w.-]+);base64,/i;
/**
 * Whether a tab may show the address. A copy of the bytes (`data:`, `blob:`) runs with the rights of the page, so only
 * a type that brings no scripts opens; for any other address its server decides.
 */
const opens = (address: string, item: LightboxItem) =>
  DATA.test(address)
    ? MEDIA_DATA.test(address)
    : !/^blob:/i.test(address) || /^(?:image|video|audio)\/[\w.-]+$/i.test(item.file?.mediaType ?? "");
/** Keys inside these keep their own meaning. */
const interactive = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest("button, a[href], input, textarea, select, video, audio, [contenteditable=''], [contenteditable=true]"));
/** A field keeps every key but Escape: typing in a view's search never steps to the next item or zooms. */
const field = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable=true]"));
/** A focused video or audio file keeps its keys: the arrows seek there instead of stepping to the next file. */
const media = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("video, audio"));
/** A stream has no length. */
const lengthOf = ({ duration }: HTMLMediaElement) => (Number.isFinite(duration) ? duration : undefined);
const bytesOf = (base64: string) => {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let n = 0; n < text.length; n++) bytes[n] = text.charCodeAt(n);
  return bytes;
};
// Stop at the byte limit even on chunked responses or a missing/incorrect size in the file list. `size` is the file's
// own; words that were decoded before they came here have another one, so then the application's counts.
const readFile = async (item: LightboxItem, signal: AbortSignal, table: boolean): Promise<{ blob: Blob; size: number }> => {
  const limit = table ? (workbook(item) ? workbookBytes : maxPreviewBytes["delimited-text"]) : maxPreviewBytes.pdf;
  const type = table ? "application/octet-stream" : "application/pdf";
  const over = () => new RangeError("File exceeds the preview budget");
  if (!item.src && item.load) {
    const data = await item.load(signal);
    signal.throwIfAborted();
    if (data.content.length > (data.encoding === "base64" ? 4 * Math.ceil(limit / 3) : limit)) throw over();
    const blob = new Blob([data.encoding === "base64" ? bytesOf(data.content) : data.content], { type });
    if (blob.size > limit) throw over();
    return { blob, size: data.encoding === "base64" ? blob.size : (item.file?.size ?? blob.size) };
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
    return { blob: new Blob(chunks, { type }), size };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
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
  const turn = () => {
    endGesture();
    setAngle((value) => (value + 90) % 360);
  };
  const [zoom, setZoom] = createSignal(1);
  const [pages, setPages] = createSignal(0);
  const [page, setPage] = createSignal(0);
  // a file that could not load has nothing to zoom or page through; its stage says so
  const [state, setState] = createSignal<StageState>("loading");
  /** The address of the shown picture, video or audio file, for a tab of its own. */
  const [source, setSource] = createSignal<string>();
  const [pull, setPull] = createSignal(0);
  // the renderers, read once as the Lightbox opens; they draw only where the page has the full stylesheet, read before
  // the first file mounts from the page and confirmed by the dialog once it stands in the page
  const load = props.renderers;
  const views = load ? viewsOf(load) : undefined;
  const [full, setFull] = createSignal(views !== undefined && fullSheet(document.body));
  /** Why the last command did not work, until the next press or the next file. */
  const [problem, setProblem] = createSignal("");
  let dialog!: HTMLDialogElement;
  let stage!: HTMLDivElement;
  let strip: HTMLDivElement | undefined;
  let tools: HTMLDivElement | undefined;
  let fitImage: ((mode: FitMode) => void) | undefined;
  let grab: Grab | undefined;
  const [gesturing, setGesturing] = createSignal(false);
  /** What waits for the end of the gesture. */
  const held: (() => void)[] = [];
  const gesture: LightboxGesture = {
    running: gesturing,
    still: () => new Promise((settled) => (gesturing() ? held.push(settled) : settled())),
  };
  /** Takes the file out of the fingers. */
  let endGesture = () => {};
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
  /** What the caller passes for this place now. */
  const newest = () => props.items[index()];
  let latest: LightboxItem | undefined;
  // A new file mounts its own stage. A newer state of the shown file keeps the stage, the scale and the place.
  const file = createMemo((before: StagedFile | undefined): StagedFile | undefined => {
    const next = newest();
    const previous = latest;
    latest = next;
    if (!next) return;
    const position = index();
    const nextKind = kindOf(next, full());
    const newer = before?.position === position && LASTING.includes(nextKind) && sameFile(previous, next);
    if (before?.kind === nextKind && (next === previous || newer)) {
      before.position = position;
      places.set(next, before.place);
      return before;
    }
    const [item, setItem] = createSignal(next);
    return { position, kind: nextKind, place: place(next), item, show: (state) => setItem(() => state) };
  });
  const item = () => file()?.item();
  const kind = () => file()?.kind ?? "none";
  /** What `onShown` named last. */
  let named: LightboxItem | undefined;
  const name = (drawn: LightboxItem | undefined) => {
    named = drawn;
    props.onShown?.(drawn);
  };
  const [waiting, setWaiting] = createSignal(false);
  const late = createDelayedLoading(waiting, { delay: NEWER_QUIET_MS, minimum: 0 });
  /** The shown video or audio element, once the file plays on the stage. */
  const playing = () =>
    kind() === "video" || kind() === "audio" ? (stage?.querySelector<HTMLMediaElement>("video, audio") ?? null) : null;
  createEffect(
    on(file, (active, previous) => {
      if (previous && state() === "ready") Object.assign(previous.place, { zoom: zoom(), angle: angle() });
      const saved = active?.place;
      endGesture();
      setWaiting(false);
      setPdf(undefined);
      setSettings(undefined);
      setMeasure({});
      fitImage = undefined;
      grab = undefined;
      setSource(undefined);
      setProblem("");
      // a text scrolls in the stage; the next one starts at its first line
      stage.scrollTop = 0;
      setAngle(saved?.angle ?? 0);
      setZoom(saved?.zoom ?? 1);
      setPages(0);
      setPage(0);
      setState("loading");
      // the tools of the file before leave with it; the keys stay with the viewer
      if (tools?.contains(document.activeElement)) stage?.focus({ preventScroll: true });
    }),
  );
  const printable = () => state() === "ready" && (kind() === "image" || kind() === "text") && item()?.print !== false;
  /** What the shown file says about itself once it is read. */
  const [measure, setMeasure] = createSignal<LightboxMeasure>({});
  /** The sheets or the settings of a table, for the panel. */
  const [settings, setSettings] = createSignal<TableSettings>();
  // The panel: the width decides until the person opens or closes it. That choice, and the chosen tab, hold for every
  // file until the viewer closes. In a narrow viewer the panel comes from below, each time a person asks for it.
  const initialPages = () => props.initialPages ?? (props.embedded ? "closed" : "auto");
  const [choice, setChoice] = createSignal<boolean>();
  const [tab, setTab] = createSignal<PanelTab>("pages");
  const [sheet, setSheet] = createSignal(false);
  const narrow = () => !props.compact && width() > 0 && width() <= NARROW;
  const beside = () =>
    !props.compact && width() > NARROW && (choice() ?? (initialPages() === "open" || (initialPages() === "auto" && width() > ROOMY)));
  // the sheet belongs to the narrow viewer; the first width is no change
  createEffect(
    on(width, (now, before) => {
      if (before && before <= NARROW !== now <= NARROW) setSheet(false);
    }),
  );
  /** While a PDF loads, nobody knows how many pages it has; its tabs stand there already. */
  const listsPages = () => paged(kind()) && (state() === "loading" || (state() === "ready" && pages() > 1));
  const shownTab = () => (listsPages() ? tab() : undefined);
  let panel: HTMLElement | undefined;
  /** Holds the button of the panel in the head. */
  let panelButton: HTMLSpanElement | undefined;
  const togglePanel = () => {
    if (narrow()) return void setSheet(!sheet());
    const held = panel?.contains(document.activeElement);
    setChoice(!beside());
    if (held && !beside()) panelButton?.querySelector("button")?.focus({ preventScroll: true });
  };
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
  /** A picture or pages, drawn or still loading; never a file that failed. */
  const scaled = () => zoomable(kind()) && state() !== "failed";
  /** The scale can change: the file is drawn. */
  const zooms = () => scaled() && state() === "ready";
  const fit = (mode: "width" | "page") => {
    endGesture();
    return kind() === "image" ? fitImage?.(mode) : pdf()?.fit(mode);
  };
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
  /** The keys and two fingers scale a text too. */
  const scalable = () => zooms() || (kind() === "text" && state() === "ready");
  /** Sets the scale the person chose with a button or a key. */
  const zoomTo = (value: number) => {
    if (!scalable()) return;
    endGesture();
    setZoom(clampZoom(value));
  };
  const zoomBy = (direction: 1 | -1) => zoomTo(direction > 0 ? zoom() * ZOOM_STEP : zoom() / ZOOM_STEP);
  let leave = () => {};
  /** Covers the page, above a dialog that is open below. */
  const cover = () => {
    dialog.showModal();
    leave = standAbove(dialog, () => dialog.open);
  };
  // The owner mounts and removes the Lightbox, so it learns at once and can open the next file right away. It fades in
  // like every large surface; it leaves without a fade, because a fade would keep the owner's state open meanwhile.
  const toggleSize = () => {
    const active = document.activeElement;
    leave();
    dialog.close();
    if (!expanded()) cover();
    setExpanded(!expanded());
    if (active instanceof HTMLElement && dialog.contains(active)) active.focus({ preventScroll: true });
  };
  const close = () => {
    if (props.embedded) {
      if (expanded()) toggleSize();
      return;
    }
    leave();
    if (dialog.open) dialog.close();
    returnFocus(opener, openerRing);
    props.onClose();
  };

  /**
   * The dialog stands where the caller put it, so inside an application's form the fields in here belong to that form.
   * It gets no Enter from them: every field, also one added later, keeps its own work and submits nothing.
   */
  const keepFromOuterForm = (event: KeyboardEvent) => {
    const { target, key } = event;
    const submits = target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && !PRESSED.test(target.type));
    if (key === "Enter" && submits && target.form?.contains(dialog)) event.preventDefault();
  };
  /** The buttons that stand for a radio, a checkbox or a switch submit by themselves on Enter, so they never hear it. */
  const keepChoiceFromOuterForm = (event: KeyboardEvent) => {
    const { target, key } = event;
    if (key !== "Enter" || !(target instanceof HTMLButtonElement) || !target.matches(CHOICE) || !target.form?.contains(dialog)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // A key belongs to the Lightbox while focus is inside it, or on the page with no other dialog open above it.
  const ownsKey = (target: EventTarget | null) =>
    target instanceof Node &&
    (dialog.contains(target) ||
      (expanded() && target === document.body && Array.from(document.querySelectorAll("dialog[open]")).every((open) => open === dialog)));
  // An open menu of the viewer has the keys, also in the moment before the focus reaches it: the key then still lands on
  // the button that opened the menu, and an Escape would close the viewer along with it.
  const menuOpen = (target: EventTarget | null) =>
    (target instanceof Element && target.closest('[role="menu"]')) || dialog.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !ownsKey(event.target)) return;
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    if (plain && menuOpen(event.target)) return;
    // over the viewer the panel has the keys; core closes it on Escape
    if (sheet()) {
      if (!plain || event.key !== "i" || field(event.target)) return;
      event.preventDefault();
      return void setSheet(false);
    }
    if (plain && SCROLLS.test(event.key) && panel?.contains(document.activeElement)) return;
    if (pdf()?.key(event)) return;
    if (printable() && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      window.print();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && ((props.embedded && !expanded()) || coveredForEscape(dialog))) return;
    if (event.key !== "Escape" && field(event.target)) return;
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
          zoomTo(1);
          return true;
        case "r":
          if (!zooms()) return false;
          turn();
          return true;
        case "i":
          if (props.compact) return false;
          togglePanel();
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  };

  // Touch: a sideways swipe steps, a pull down closes. What scrolls sideways keeps its own drag.
  let touch: { x: number; y: number; top: boolean } | null = null;
  const inside = (target: EventTarget | null, found: (element: Element) => boolean) => {
    for (let node = target instanceof Element ? target : null; node && node !== dialog; node = node.parentElement)
      if (found(node)) return true;
    return false;
  };
  /** A box under the finger that is larger than its view, such as an enlarged picture, a wide table or a line of code. */
  const larger = (side: "Width" | "Height") => (element: Element) =>
    outgrows(element, side) && /auto|scroll/.test(getComputedStyle(element)[side === "Width" ? "overflowX" : "overflowY"]);
  const touchStart = (event: TouchEvent) => {
    const first = event.touches.length === 1 ? event.touches[0] : undefined;
    // the film strip, the controls and the panel keep their own touches
    const own =
      sheet() || (event.target instanceof Element && event.target.closest(".k2-lightbox-strip, .k2-lightbox-head, .k2-lightbox-panel"));
    touch =
      first && expanded() && kind() !== "table" && !own && !inside(event.target, larger("Width"))
        ? // a pull down first scrolls back up what is scrolled down, such as a PDF's pages
          {
            x: first.clientX,
            y: first.clientY,
            top: !inside(event.target, (element) => element.scrollTop > 0 && larger("Height")(element)),
          }
        : null;
    if (!first) setPull(0);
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
    createEffect(() => {
      // over the whole window everything belongs to the viewer, also what stands at the end of the page, such as a tip
      endGesture = watchGestures(expanded() ? document : dialog, {
        over: (target): target is GlobalEventHandlers & Element =>
          target instanceof Element && stage.contains(target) && !target.closest(".k2-lightbox-search"),
        scales: scalable,
        zoom,
        grab: (at) => {
          const put = grab?.(at);
          return (value, to) => {
            setZoom(clampZoom(value));
            put?.(to);
          };
        },
        onRunning: (running) => {
          setGesturing(running);
          if (!running) for (const settled of held.splice(0)) settled();
        },
      });
    });
    stage.addEventListener(
      "touchmove",
      (event) => {
        // Let the viewer finish its own swipe. Otherwise the next tap can be
        // consumed by Chromium to stop inertial scrolling. An enlarged picture
        // keeps the finger: the browser moves it.
        if (!gallery() || !event.cancelable || event.touches.length !== 1) return;
        if (!inside(event.target, larger("Width")) && !inside(event.target, larger("Height"))) event.preventDefault();
      },
      { passive: false, signal: scope.signal },
    );
    dialog.addEventListener("keydown", keepChoiceFromOuterForm, { capture: true, signal: scope.signal });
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
    onCleanup(() => {
      scope.abort();
      leave();
    });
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
    if (DEV)
      createEffect(() => {
        const shown = item();
        for (const place of shown ? crowdedPlaces(shown) : [])
          console.warn(`Lightbox: "${shown!.name}" has two facts for the ${place}; the first stands there, the others stay rows.`);
      });
    // In a pane it shows without being open: the browser gives an open dialog, also one that is no layer, the next
    // Escape, so a viewer that arrives under a dialog would take the key that closes it.
    if (!props.embedded) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openerRing = ringOnReturn(opener);
      opener?.blur();
      cover();
      stage.focus({ preventScroll: true });
    }
    const size = new ResizeObserver(() => setWidth(dialog.clientWidth));
    size.observe(dialog);
    setWidth(dialog.clientWidth);
    // a viewer in a page never takes the page by itself
    if (narrow() && !props.embedded && initialPages() === "open") setSheet(true);
    onCleanup(() => size.disconnect());
    document.addEventListener("keydown", keys);
    onCleanup(() => document.removeEventListener("keydown", keys));
  });

  const shownName = () => item()?.name ?? "";
  /** The name in full with its facts, as the hint of the name in the head. */
  const hint = () => [shownName(), item()?.meta, kind() === "office" ? t().viewOnly : undefined].filter(Boolean).join(" · ");
  const sign = () => {
    const current = item();
    return current && !current.content ? fileSign(current) : undefined;
  };
  const pageLabel = () =>
    SPREADSHEET.test(item()?.file?.path ?? item()?.name ?? "")
      ? t().sheet({ number: page() + 1, total: pages() })
      : t().page({ number: page() + 1, total: pages() });
  const downloadable = () => Boolean(item()?.downloadUrl || item()?.onDownload);
  const download = () => {
    const current = item();
    if (!current?.downloadUrl) return current?.onDownload?.();
    const link = document.createElement("a");
    link.href = current.downloadUrl;
    link.download = "";
    link.click();
  };
  /** The item's own way to a new tab, which takes the place of the viewer's. */
  const ownTab = () => item()?.actions?.find((action) => tabler(action.icon) === "external-link");
  /** Browsers open no data address in a tab, so its bytes get an address of their own until the viewer closes. */
  const copies = new Map<string, string>();
  onCleanup(() => {
    for (const copy of copies.values()) URL.revokeObjectURL(copy);
  });
  const tabAddress = (address: string, current: LightboxItem) => {
    if (!opens(address, current)) throw new Error("No tab for this type");
    const type = MEDIA_DATA.exec(address)?.[1];
    if (!type) return address;
    const copy = copies.get(address) ?? URL.createObjectURL(new Blob([bytesOf(address.slice(address.indexOf(",") + 1))], { type }));
    copies.set(address, copy);
    return copy;
  };
  const openTab = async (current: LightboxItem, address: string) => {
    const { src } = current;
    let tab: Window | null = null;
    setProblem("");
    try {
      // bytes the page holds stay valid, and so does an address the item names itself
      if (typeof src !== "function" || /^(?:data|blob):/i.test(address)) {
        window.open(tabAddress(address, current), "_blank", "noopener");
        return;
      }
      // A resolved address may have run out since the file opened, so the tab asks for a new one. It opens with the
      // press, before the address is there, because a browser blocks a tab that opens later.
      tab = window.open("", "_blank");
      if (!tab) return void setProblem(t().tabBlocked);
      tab.opener = null;
      tab.location.replace(tabAddress(await src(new AbortController().signal), current));
    } catch {
      tab?.close();
      if (item() === current) setProblem(t().tabFailed);
    }
  };
  const newTab = (): { label: string; run?: () => void } | undefined => {
    const own = ownTab();
    if (own) return { label: own.label, run: () => own.onClick() };
    const current = item();
    if (!current || current.newTab === false || gallery()) return;
    const address = source();
    if (paged(kind()))
      return { label: t().newTab, run: pdf()?.open ?? (address ? () => window.open(address, "_blank", "noopener") : undefined) };
    if ((kind() !== "image" && kind() !== "video" && kind() !== "audio") || scripted(current)) return;
    if (typeof current.src === "string" && !opens(current.src, current)) return;
    return { label: t().newTab, run: address && opens(address, current) ? () => void openTab(current, address) : undefined };
  };
  /** Every command with its words, also those a narrow head shows no button for. */
  const more = (): MenuEntry[] => {
    const current = item();
    if (!current || gallery()) return [];
    const own = ownTab();
    const tab = newTab();
    const document = pdf();
    const { open } = current;
    const deeds = (danger: boolean) =>
      (current.actions ?? [])
        .filter((action) => Boolean(action.danger) === danger)
        .map((action) => ({ label: action.label, icon: tabler(action.icon), danger, onClick: () => action.onClick() }));
    return [
      ...(open ? [{ label: open.label ?? t().open, icon: "file-arrow-right", onClick: () => open.onOpen() }] : []),
      ...deeds(false),
      ...(downloadable() ? [{ label: t().download, icon: "download", onClick: download }] : []),
      ...(tab?.run && !own ? [{ label: tab.label, icon: "external-link", onClick: tab.run }] : []),
      ...(document
        ? [
            "separator" as const,
            { label: t().first, icon: "arrow-bar-to-up", onClick: () => document.jump(0) },
            { label: t().last, icon: "arrow-bar-to-down", onClick: () => document.jump(pages() - 1) },
          ]
        : []),
      // what destroys stands last, after a line of the menu
      ...deeds(true),
    ];
  };
  const fileList = (): MenuEntry[] => [
    {
      title: "",
      choice: String(index()),
      onChoose: (value) => choose(Number(value)),
      items: props.items.map((file, n) => {
        const { icon, color } = fileSign(file);
        return { label: file.name, icon, color, value: String(n) };
      }),
    },
  ];
  /** The offered scales: the one the file has now carries the tick, none does between two of them. */
  const scales = (): MenuEntry => ({
    title: "",
    choice: String(ZOOM_CHOICES.find((value) => Math.abs(zoom() * 100 - value) < 0.1) ?? ""),
    onChoose: (value) => zoomTo(Number(value) / 100),
    items: ZOOM_CHOICES.map((value) => ({ label: t().percent({ value }), icon: "zoom", value: String(value) })),
  });
  /** The size of a picture, the pages, the length or the rows still come with the file. */
  const measureAwaited = () => {
    const current = item();
    return state() === "loading" && !!current && MEASURED.includes(kind()) && !vector(current);
  };
  /** The pages or the details; `onChosen` runs once a person has chosen a page or a sheet. */
  const panelBody = (onChosen?: () => void) => (
    <Show
      when={shownTab() === "pages"}
      fallback={
        <>
          <div class="k2-lightbox-details">
            <Show when={item()}>
              {(shown) => <LightboxFacts item={shown()} sign={sign()} awaited={measureAwaited()} measure={measure()} />}
            </Show>
            <Show when={settings()}>{(Settings) => <Dynamic component={Settings()} onChosen={onChosen} />}</Show>
          </div>
          <Show when={item()}>{(shown) => <LightboxFoot item={shown()} />}</Show>
        </>
      }
    >
      <Show when={pdf()} fallback={<div class="k2-lightbox-pages" />}>
        {(document) => <Dynamic component={document().Pages} onChosen={onChosen} />}
      </Show>
    </Show>
  );
  const nameParts = () => (
    <>
      <Show when={sign()}>{(shown) => <Icon name={shown().icon} color={shown().color} />}</Show>
      <b>{shownName()}</b>
    </>
  );

  return (
    <dialog
      ref={dialog}
      class="k2-lightbox"
      // in a pane it is a part of the page, a dialog only over the whole screen
      role={expanded() ? undefined : "group"}
      aria-label={shownName()}
      data-kind={kind()}
      data-tools={scaled() ? "" : undefined}
      data-strip={props.items.length >= NUMBERED ? "numbered" : props.items.length > 1 ? "" : undefined}
      data-touch-gallery={gallery() ? "" : undefined}
      data-inline={!expanded() ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
      data-panel={beside() ? "" : undefined}
      style={pull() ? { "--k2-lightbox-pull": String(Math.min(1, pull() / (PULL_CLOSE * 2))) } : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onPointerDown={(event) => {
        // a press on the message leaves it, or the press would land beside the file and close the viewer
        if (event.target instanceof Element && !event.target.matches(".k2-lightbox-status")) setProblem("");
      }}
      onKeyDown={keepFromOuterForm}
      onMouseDown={stagePress}
      onTouchStart={touchStart}
      onTouchMove={touchMove}
      onTouchEnd={touchEnd}
      onTouchCancel={() => {
        touch = null;
        setPull(0);
      }}
    >
      <div class="k2-lightbox-head">
        <Show when={!props.compact}>
          <div class="k2-lightbox-start">
            <Show
              when={props.items.length > 1}
              fallback={
                <p class="k2-lightbox-name" title={hint()}>
                  {nameParts()}
                </p>
              }
            >
              <div class="k2-lightbox-name" title={hint()}>
                <Menu variant="ghost" name={t().switch} items={fileList()}>
                  {nameParts()}
                </Menu>
              </div>
            </Show>
          </div>
        </Show>
        {/* One set of tools: in the middle of a wide head, a strip of its own under the file in a narrow one. Their place
            is there while the file loads, so nothing moves when they appear. */}
        <Show when={scaled()}>
          <div
            ref={tools}
            class="k2-lightbox-tools"
            data-k2-part="Lightbox.Tools"
            data-ready={zooms() ? "" : undefined}
            role="group"
            aria-label={t().view}
          >
            <Show when={paged(kind())}>
              <span class="k2-lightbox-page" aria-live="polite">
                {pages() ? pageLabel() : ""}
              </span>
              <input
                class="k2-lightbox-jump"
                aria-label={t().goPage}
                inputmode="numeric"
                value={page() + 1}
                style={{ width: `${Math.max(32, 13 + String(pages()).length * 9)}px` }}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (isComposingKey(e)) return;
                  if (e.key === "Enter") pdf()?.jump(Number(e.currentTarget.value) - 1);
                  else if (e.key !== "Escape") return;
                  // Escape leaves the field first; the next one closes
                  e.preventDefault();
                  e.currentTarget.blur();
                  stage.focus({ preventScroll: true });
                }}
                onBlur={(e) => {
                  e.currentTarget.value = String(page() + 1);
                }}
              />
              <span class="k2-lightbox-total">/ {pages()}</span>
              <span class="k2-lightbox-separator" aria-hidden="true" />
            </Show>
            <Button variant="ghost" icon="minus" label={t().zoomOut} disabled={zoom() <= MIN_ZOOM} onClick={() => zoomBy(-1)} />
            <div class="k2-lightbox-scale">
              <Menu
                variant="ghost"
                name={t().scale}
                items={[
                  { label: t().whole, icon: "arrows-minimize", onClick: () => fit("page") },
                  { label: t().width, icon: "arrows-horizontal", onClick: () => fit("width") },
                  scales(),
                ]}
              >
                <span class="k2-lightbox-percent" aria-live="polite">
                  {zooms() ? t().percent({ value: Math.round(zoom() * 100) }) : ""}
                </span>
              </Menu>
            </div>
            <Button variant="ghost" icon="plus" label={t().zoomIn} disabled={zoom() >= MAX_ZOOM} onClick={() => zoomBy(1)} />
            <span class="k2-lightbox-separator" aria-hidden="true" />
            <span class="k2-lightbox-fit">
              <Button variant="ghost" icon="arrows-horizontal" label={t().width} onClick={() => fit("width")} />
            </span>
            <Button variant="ghost" icon="rotate-clockwise" label={t().rotate} onClick={turn} />
          </div>
        </Show>
        <Show when={!props.compact}>
          <div class="k2-lightbox-actions" data-k2-part="Lightbox.Actions" role="group" aria-label={t().actions}>
            <Show when={item()}>{(shown) => props.actions?.(shown())}</Show>
            <Show when={paged(kind())}>
              <Button variant="ghost" icon="search" label={t().search} disabled={!pdf()} onClick={() => pdf()?.find()} />
            </Show>
            <Show when={item()?.open}>
              {(open) => (
                <span class="k2-lightbox-open">
                  <Button variant="ghost" icon="file-arrow-right" label={open().label ?? t().open} onClick={() => open().onOpen()} />
                </span>
              )}
            </Show>
            <Show when={newTab()}>
              {(tab) => (
                <span class="k2-lightbox-tab">
                  <Button variant="ghost" icon="external-link" label={tab().label} disabled={!tab().run} onClick={() => tab().run?.()} />
                </span>
              )}
            </Show>
            <Show when={props.embedded}>
              <Button
                variant="ghost"
                icon={expanded() ? "arrows-minimize" : "arrows-maximize"}
                label={expanded() ? t().shrink : t().expand}
                onClick={toggleSize}
              />
            </Show>
            <Show when={(paged(kind()) || kind() === "image" || kind() === "text") && !gallery() && item()?.print !== false}>
              <Button
                variant="ghost"
                icon="printer"
                label={t().print}
                disabled={!pdf() && !printable()}
                onClick={() => (paged(kind()) ? pdf()?.print() : window.print())}
              />
            </Show>
            <Show when={downloadable()}>
              <span class="k2-lightbox-download">
                <Show
                  when={item()?.downloadUrl}
                  fallback={<Button variant="ghost" icon="download" label={t().download} onClick={download} />}
                >
                  {(url) => <Button variant="ghost" icon="download" label={t().download} href={url()} download />}
                </Show>
              </span>
            </Show>
            <Show when={more().length > 0 || paged(kind())}>
              <Menu items={more()} disabled={more().length === 0} />
            </Show>
            <span ref={panelButton} class="k2-lightbox-info">
              <Button
                variant="ghost"
                icon="info-circle"
                label={t().details}
                pressed={narrow() ? undefined : beside()}
                // the sheet from below answers its button itself
                onClick={() => !narrow() && togglePanel()}
              />
            </span>
            <Show when={!props.embedded}>
              <span class="k2-lightbox-separator" aria-hidden="true" />
              <Button variant="ghost" icon="x" label={t().close} onClick={close} />
            </Show>
          </div>
        </Show>
      </div>
      <div class="k2-lightbox-body">
        <div class="k2-lightbox-main">
          <div ref={stage} class="k2-lightbox-stage" tabIndex={-1}>
            {/* Each file mounts its own stage and starts its own loading; its newer states stay on it. */}
            <Show keyed when={file()}>
              {(staged) => (
                <Show
                  when={staged.item().content}
                  fallback={
                    <LightboxStage
                      item={newest() ?? staged.item()}
                      shown={staged.item()}
                      kind={staged.kind}
                      compact={props.compact}
                      views={views}
                      zoom={zoom}
                      angle={angle()}
                      place={staged.place}
                      initialFit={props.initialFit}
                      gesture={gesture}
                      onGrab={(next) => {
                        grab = next;
                      }}
                      onOpen={props.onOpen && !expanded() ? () => props.onOpen?.() : undefined}
                      onScale={setZoom}
                      onFit={(fit) => {
                        fitImage = fit;
                      }}
                      onPdf={setPdf}
                      onSettings={(next) => setSettings(() => next)}
                      onMeasure={setMeasure}
                      onPages={setPages}
                      onPage={(index) => {
                        setPage(index);
                        props.onPageChange?.(index + 1);
                      }}
                      onSource={setSource}
                      onShown={staged.show}
                      onSettled={name}
                      onWaiting={setWaiting}
                      onState={(next) => {
                        // the state after a failure shows again as the person left the file
                        if (next === "failed" && state() === "ready") Object.assign(staged.place, { zoom: zoom(), angle: angle() });
                        setState(next);
                        // a state of another kind has nothing to stand on while it loads: the one before is gone
                        if (next === "loading" && named) name(undefined);
                        if (next === "failed" && expanded() && document.activeElement === document.body && dialog.open)
                          stage.focus({ preventScroll: true });
                      }}
                    />
                  }
                >
                  {(content) => {
                    onMount(() => name(staged.item()));
                    return <div class="k2-lightbox-view">{content()()}</div>;
                  }}
                </Show>
              )}
            </Show>
          </div>
          <Show when={late()}>
            <span class="k2-lightbox-newer" aria-hidden="true" />
          </Show>
          <Show when={problem()}>
            <span class="k2-lightbox-status" role="alert">
              {problem()}
            </span>
          </Show>
        </div>
        <Show when={beside()}>
          <LightboxPanel
            ref={(element) => {
              panel = element;
            }}
            file={item()}
            tab={shownTab()}
            onTab={setTab}
            onClose={togglePanel}
          >
            {panelBody()}
          </LightboxPanel>
        </Show>
      </div>
      <Show when={props.items.length > 1}>
        <nav ref={strip} class="k2-lightbox-strip" data-k2-part="Lightbox.Strip" aria-label={t().files} on:keydown={stripKeys}>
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
          <div class="k2-lightbox-film">
            <For each={stripWindow()}>
              {(position) => {
                const entry = () => props.items[position]!;
                const look = () => fileSign(entry());
                const current = () => position === index();
                return (
                  <button
                    type="button"
                    class="k2-lightbox-thumb"
                    data-picture={look().icon === "photo" ? "" : undefined}
                    aria-label={current() ? `${entry().name}, ${t().current}` : entry().name}
                    data-k2-tip={tipText(entry().name)}
                    aria-current={current() ? "true" : undefined}
                    tabIndex={position === pointer() ? 0 : -1}
                    onClick={() => {
                      setRoving(undefined);
                      choose(position);
                    }}
                  >
                    <Show when={entry().thumbnail} fallback={<Icon name={look().icon} color={look().color} />}>
                      {(src) => <img src={src()} alt="" draggable={false} />}
                    </Show>
                    <Show when={props.items.length >= NUMBERED}>
                      <small aria-hidden="true">{position + 1}</small>
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>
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
          <div class="k2-lightbox-count">
            <Menu variant="ghost" name={t().files} items={fileList()}>
              {index() + 1} / {props.items.length}
            </Menu>
          </div>
        </nav>
      </Show>
      <Show when={narrow() && panelButton?.querySelector("button")}>
        {(button) => (
          <LightboxSheet
            open={sheet()}
            onOpenChange={setSheet}
            button={button()}
            tab={shownTab()}
            onTab={setTab}
            onClose={() => setSheet(false)}
          >
            {panelBody(() => setSheet(false))}
          </LightboxSheet>
        )}
      </Show>
    </dialog>
  );
};

/** One attempt to load one state of the file; `stop` ends its requests and releases its addresses. */
type Load = { item: LightboxItem; stop: AbortController; value?: Blob | string; size?: number };

/**
 * One file on the stage: it loads, and shows a placeholder after a short wait, a failure with retry, or the file. A newer
 * `item` is a newer state of the file: it loads behind the shown one, which stays until the newer one is drawn.
 */
const LightboxStage = (props: {
  item: LightboxItem;
  /** The state on the stage; `item` while a file loads for the first time. */
  shown: LightboxItem;
  kind: Kind;
  compact?: boolean;
  /** Loads the text renderer; a text file is "none" without it. */
  views: (() => Promise<LightboxRenderers>) | undefined;
  zoom: Accessor<number>;
  angle: number;
  place: ReadingPlace;
  initialFit?: "width" | "page";
  gesture: LightboxGesture;
  onGrab: (grab: Grab) => void;
  onOpen?: () => void;
  onScale: (value: number) => void;
  onFit: (fit: (mode: FitMode) => void) => void;
  onPdf: (tools: PdfControls | undefined) => void;
  onSettings: (settings: TableSettings | undefined) => void;
  /** What the shown state says about itself; after a failure only its size is known. */
  onMeasure: (measure: LightboxMeasure) => void;
  onPages: (pages: number) => void;
  onPage: (page: number) => void;
  /** The address the browser reads for a picture, video or audio file, and for a PDF that only the browser opens. */
  onSource: (address: string | undefined) => void;
  /** This state shows now, drawn or with its failure. */
  onShown: (item: LightboxItem) => void;
  /** This state is drawn; `undefined` for a failure. */
  onSettled?: (item: LightboxItem | undefined) => void;
  /** A newer state is on its way behind the shown one. */
  onWaiting: (waiting: boolean) => void;
  onState: (state: StageState) => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  // Each attempt mounts the content anew; "Try again" starts the next one.
  const [attempt, setAttempt] = createSignal(0);
  const [views, setViews] = createSignal<LightboxRenderers | null>(null);
  const [state, setState] = createSignal<StageState>(props.kind === "none" ? "ready" : "loading");
  const placeholder = createDelayedLoading(() => state() === "loading");
  createEffect(() => props.onState(state()));
  const [table, setTable] = createSignal<typeof import("./lightbox-table")>();
  const [text, setText] = createSignal<typeof import("./lightbox-text")>();
  /** The PDF for the browser's own viewer: it draws what is too large here and asks for the password of a protected one. */
  const [original, setOriginal] = createSignal<{ url: string; why: "too-large" | "protected" }>();
  const [Pdf, setPdf] = createSignal<PdfView | null>(null);
  /** What is drawn, or a newer state that a view below draws behind it. The shown load again stops that. */
  const [given, setGiven] = createSignal<Load>();
  const document_ = () => {
    const value = given()?.value;
    return value instanceof Blob ? value : null;
  };
  // The address the browser reads; a resolver runs once per attempt, so a retry asks for a fresh signed address.
  const source = () => {
    const value = given()?.value;
    return typeof value === "string" ? value : null;
  };
  let content!: HTMLDivElement;
  let shown: Load | undefined;
  /** The newest load while it is not shown: it is under way, or it failed. */
  let next: Load | undefined;
  /** How far down a text was read, for its newer states. */
  const reading = { top: 0 };
  const settle = (load: Load, end: StageState, before: Load | undefined, measure: LightboxMeasure = {}) => {
    const held = content.closest("dialog")?.contains(document.activeElement);
    batch(() => {
      props.onShown(load.item);
      props.onSource(typeof load.value === "string" ? load.value : undefined);
      props.onWaiting(false);
      props.onMeasure({ ...measure, bytes: load.size });
      setState(end);
    });
    if (before !== load) before?.stop.abort();
    // a failure takes the pages and the tools away, but not the keys
    if (held && document.activeElement === document.body) content.parentElement?.focus({ preventScroll: true });
    props.onSettled?.(end === "ready" ? load.item : undefined);
  };
  const failed = () => {
    const load = next ?? shown;
    if (!load) return;
    // two fingers hold the shown state
    if (shown && props.gesture.running()) return void props.gesture.still().then(() => load === (next ?? shown) && failed());
    const before = shown;
    next = load;
    shown = undefined;
    settle(load, "failed", before);
  };
  // A view reports about what it was given last. While a newer state still loads, the shown one has nothing to say.
  const drawn = (measure?: LightboxMeasure) => {
    const load = next;
    if (!load || given() !== load) return;
    const before = shown;
    shown = load;
    next = undefined;
    settle(load, "ready", before, measure);
  };
  const broken = () => {
    if (!next || given() === next) failed();
  };
  const sign = () => fileSign(props.item);
  const download = () => {
    if (props.item.downloadUrl)
      return (
        <Button variant="secondary" icon="download" href={props.item.downloadUrl} download>
          {t().download}
        </Button>
      );
    const run = props.item.onDownload;
    return run ? (
      <Button variant="secondary" icon="download" onClick={() => run()}>
        {t().download}
      </Button>
    ) : null;
  };
  /** Why the file is not drawn, in the words of the viewer, and what the person can do about it. */
  const failure = (): { title: string; hint?: string } => {
    const why = original()?.why;
    if (why === "protected") return { title: t().protected, hint: t().protectedHint };
    if (why === "too-large") return { title: t().pdfTooLarge };
    if (props.kind === "office") return { title: t().notPossible, hint: t().notPossibleHint };
    return { title: t().failed, hint: !props.compact && (props.item.downloadUrl || props.item.onDownload) ? t().failedHint : undefined };
  };

  // Each attempt owns a signal: moving on, closing, trying again, or a newer state stops what the previous one still loads.
  // A video or sound that left still answers, and has nothing to say about the file that shows now.
  onCleanup(() => {
    shown?.stop.abort();
    next?.stop.abort();
    shown = undefined;
    next = undefined;
  });
  const pdfFailed = (reason: PdfFailure) => {
    const load = given();
    const data = document_();
    if (reason === "failed" || props.kind !== "pdf" || !load || !data || (next && next !== load)) return broken();
    const url = URL.createObjectURL(data);
    load.stop.signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
    setOriginal({ url, why: reason });
    failed();
    props.onSource(url);
  };
  const resolveSource = ({ item: { src }, stop }: Load): Promise<string | null> =>
    typeof src === "function" ? src(stop.signal) : Promise.resolve(src ?? null);
  const renewSource = async () => (shown ? resolveSource(shown) : null);

  // Addresses, PDFs from bytes and preview PDFs load here; the viewers then draw them.
  createEffect(
    on(
      () => [props.item, attempt()] as const,
      ([item]) => {
        next?.stop.abort();
        next = undefined;
        if (shown) setGiven(shown);
        props.onWaiting(Boolean(shown) && shown?.item !== item);
        if (shown?.item === item) return;
        const load: Load = { item, stop: new AbortController() };
        next = load;
        const request = load.stop.signal;
        const settled =
          <T,>(then: (value: T) => void) =>
          (value: T) => {
            if (!request.aborted) then(value);
          };
        const fail = () => {
          if (!request.aborted) failed();
        };
        const give = settled((value: Blob | string) => {
          load.value = value;
          setGiven(load);
        });
        const giveFile = ({ blob, size }: { blob: Blob; size: number }) => {
          load.size = size;
          give(blob);
        };
        if (!shown) {
          setViews(null);
          setState(props.kind === "none" ? "ready" : "loading");
          setGiven(undefined);
          setOriginal(undefined);
          props.onShown(item);
          props.onSource(undefined);
        }
        // its details are all there is to show
        if (props.kind === "none") return props.onSettled?.(item);
        if (props.kind === "table") {
          import("./lightbox-table").then(
            settled((module) => setTable(module)),
            fail,
          );
          readFile(item, request, true).then(giveFile, fail);
          return;
        }
        if (props.kind === "text") {
          setGiven(load);
          props.views?.().then(
            settled((loaded: LightboxRenderers) => setViews(() => loaded)),
            fail,
          );
          import("./lightbox-text").then(settled(setText), fail);
        }
        if (props.kind === "pdf" || props.kind === "office")
          loadPdfView().then(
            settled((view: PdfView) => setPdf(() => view)),
            fail,
          );
        if (props.kind === "office" && item.preview) item.preview(request).then(give, fail);
        else if (props.kind === "pdf") readFile(item, request, false).then(giveFile, fail);
        else if (item.src)
          resolveSource(load).then(
            settled((value: string | null) => {
              if (!value) return failed();
              give(value);
              if (!shown) props.onSource(value);
              // the video shows its own loading; the frame is ready as soon as it has an address
              if (props.kind === "video") drawn();
            }),
            fail,
          );
      },
    ),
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
    <div ref={content} class="k2-lightbox-content" data-state={state()}>
      <Show when={state() === "failed"}>
        <div class="k2-lightbox-notice" role="alert">
          <Icon name={sign().icon} color={sign().color} />
          <b>{failure().title}</b>
          <Show when={failure().hint}>{(hint) => <span>{hint()}</span>}</Show>
          <div class="k2-lightbox-notice-actions">
            <Show when={props.kind === "office" && props.item.open}>
              {(open) => <Button onClick={() => open().onOpen()}>{open().label ?? t().open}</Button>}
            </Show>
            <Show when={original()}>
              {(file) => (
                <Button variant="secondary" icon="external-link" onClick={() => window.open(file().url, "_blank", "noopener")}>
                  {t().newTab}
                </Button>
              )}
            </Show>
            <Show when={props.kind !== "office" && !original()}>
              <Button
                variant="secondary"
                icon="refresh"
                onClick={() => {
                  // the button leaves with the error, and the keys stay in the viewer
                  content.parentElement?.focus({ preventScroll: true });
                  setAttempt((value) => value + 1);
                }}
              >
                {t().retry}
              </Button>
            </Show>
            <Show when={!props.compact}>{download()}</Show>
          </div>
        </div>
      </Show>
      <Show when={placeholder()}>
        <div class="k2-lightbox-notice k2-lightbox-placeholder" role="status">
          <Icon name={sign().icon} color={sign().color} />
          <b>{props.kind === "office" ? t().converting : t().loading}</b>
        </div>
      </Show>
      <Show keyed when={state() !== "failed" && attempt() + 1}>
        <Switch>
          <Match when={props.kind === "image" && source()}>
            {(src) => (
              <LightboxImage
                src={src()}
                state={given()}
                name={props.shown.name}
                zoom={props.zoom}
                angle={props.angle}
                place={props.place}
                gesture={props.gesture}
                onGrab={props.onGrab}
                onOpen={props.onOpen}
                onScale={props.onScale}
                onFit={props.onFit}
                onReady={(picture) => drawn(vector(props.item) ? {} : picture)}
                onError={broken}
              />
            )}
          </Match>
          <Match when={(props.kind === "pdf" || props.kind === "office") && document_()}>
            {(data) => (
              <Show when={Pdf()}>
                {(View) => (
                  <Dynamic
                    component={View()}
                    data={data()}
                    title={props.shown.name}
                    print={props.shown.print}
                    scale={props.zoom()}
                    gesture={props.gesture}
                    onGrab={props.onGrab}
                    angle={props.angle}
                    place={props.place}
                    initialFit={props.initialFit}
                    initialPage={props.item.page}
                    onScale={props.onScale}
                    onPdf={props.onPdf}
                    onReady={(facts: PdfFacts) => {
                      props.onPages(facts.pages);
                      drawn(facts);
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
                renew={typeof props.item.src === "function" ? renewSource : undefined}
                onShown={focusMedia}
                onMeasure={(measure) => shown && props.onMeasure(measure)}
                onError={broken}
              />
            )}
          </Match>
          <Match when={props.kind === "audio" && source()}>
            {(src) => (
              <div class="k2-lightbox-audio">
                <Icon name={sign().icon} color={sign().color} />
                <span>{props.item.name}</span>
                <audio
                  ref={focusMedia}
                  src={src()}
                  controls
                  preload="metadata"
                  aria-label={props.item.name}
                  onLoadedMetadata={(event) => drawn({ seconds: lengthOf(event.currentTarget) })}
                  onError={broken}
                />
              </div>
            )}
          </Match>
          <Match when={props.kind === "table" && document_() && table()}>
            {(loaded) => (
              <Dynamic
                component={loaded().default}
                menu={Menu}
                compact={props.compact}
                workbook={workbook(given()?.item ?? props.item)}
                data={document_()!}
                name={props.shown.name}
                onReady={() => drawn()}
                onMeasure={(measure: TableMeasure) => props.onMeasure({ ...measure, bytes: shown?.size })}
                onSettings={props.onSettings}
                onError={broken}
              />
            )}
          </Match>
          <Match when={props.kind === "text" && text() && views()}>
            {(loaded) => (
              <Dynamic
                component={text()!.default}
                view={loaded().FileView}
                load={given()!}
                scale={props.zoom()}
                reading={reading}
                gesture={props.gesture}
                onGrab={props.onGrab}
                onReady={() => drawn()}
                onError={failed}
              />
            )}
          </Match>
          <Match when={props.kind === "none"}>
            <div class="k2-lightbox-notice">
              <Icon name={sign().icon} color={sign().color} />
              <Show when={!props.compact}>
                <b>{props.item.name}</b>
              </Show>
              <span>{props.item.file?.size === 0 ? t().emptyFile : t().noPreview}</span>
              <Show when={!props.compact && props.item.meta}>{(meta) => <span>{meta()}</span>}</Show>
              <Show when={props.item.downloadUrl || props.item.onDownload}>
                <div class="k2-lightbox-notice-actions">{download()}</div>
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
  onMeasure: (measure: LightboxMeasure) => void;
  onError: () => void;
}): JSX.Element => {
  const [src, setSrc] = createSignal(props.src);
  /** Width by height of the picture, once its first facts are there. */
  const [ratio, setRatio] = createSignal<number>();
  // a browser that saves data reads no facts before Play, so the player shows in any case after a moment
  const [late, setLate] = createSignal(false);
  onMount(() => {
    const timer = setTimeout(() => setLate(true), VIDEO_FACTS_MS);
    onCleanup(() => clearTimeout(timer));
  });
  // the last renewal: where the video goes on, and when the renewed address showed that point
  let renewal: { at: number; resumed: boolean; readyAt: number | null } | null = null;
  /** Playing as the person meant it: a failing address and a new one stop the video too. */
  let playing = false;
  /** The renewed address holds once the video shows the point where it goes on, and only then a video that played does. */
  const ready = (event: Event & { currentTarget: HTMLVideoElement }) => {
    const element = event.currentTarget;
    if (!renewal?.resumed || renewal.readyAt !== null) return;
    if (element.seeking || element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    renewal.readyAt = performance.now();
    if (playing) resumeVideo(element);
  };
  const toggle = (element: HTMLVideoElement) => {
    if (element.paused) return void element.play().catch(() => {});
    // the person's own pause counts also while the address is being renewed
    playing = false;
    element.pause();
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
      data-sized={ratio() || late() ? "" : undefined}
      style={ratio() ? { "--k2-lightbox-ratio": String(ratio()) } : undefined}
      on:keydown={keyDown}
      on:keyup={keyUp}
      onLoadedMetadata={(event) => {
        const { videoWidth, videoHeight } = event.currentTarget;
        const picture = videoWidth && videoHeight ? { width: videoWidth, height: videoHeight } : undefined;
        if (picture) setRatio(videoWidth / videoHeight);
        props.onMeasure({ pixels: picture, seconds: lengthOf(event.currentTarget) });
        if (!renewal || renewal.resumed) return;
        renewal.resumed = true;
        event.currentTarget.currentTime = renewal.at;
      }}
      onLoadedData={ready}
      onSeeked={ready}
      onCanPlay={ready}
      onPlay={() => {
        playing = true;
      }}
      onPause={(event) => {
        // a video that stops because its address failed has not been paused by the person
        if (!event.currentTarget.error) playing = false;
      }}
      onError={(event) => {
        const element = event.currentTarget;
        const renew = props.renew;
        // a renewed address that failed again before it held for a while is no expiry: the video cannot play
        const recent = renewal && (renewal.readyAt === null || performance.now() - renewal.readyAt < RENEWED_GRACE_MS);
        if (!renew || recent) return props.onError();
        // a video that was started a moment ago has not reported it yet
        playing ||= !element.paused;
        renewal = { at: element.currentTime, resumed: false, readyAt: null };
        renew().then((fresh) => {
          if (!fresh) return props.onError();
          // the same address again loads only when it is asked to
          if (fresh === src()) element.load();
          else setSrc(fresh);
        }, props.onError);
      }}
    />
  );
};
