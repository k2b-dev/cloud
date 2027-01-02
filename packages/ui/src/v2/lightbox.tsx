import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { FileViewContent } from "../content/FileView";
import type { FileViewFile } from "../content/file-view-preview";
import type { LightboxRenderers } from "../content/lightbox-renderer-loader";
import { standAbove } from "../internal/open-layers";
import { Button } from "./button";
import { Failed } from "./failed";
import { useLightboxShellMessages } from "./lightbox-messages";

export type { LightboxRenderers } from "../content/lightbox-renderer-loader";

/** One more command for the shown file, in the viewer's "…" menu. Give it a short label and a Tabler icon class. */
export type LightboxAction = {
  label: string;
  icon: string;
  onClick: () => void;
  /** For a command that destroys something, such as deleting the file: red, at the end of the menu after a line. */
  danger?: boolean;
};

/**
 * One more fact about a file, for the details of the viewer, such as who changed it, when, or its folder. Give the words
 * in the person's language and time zone, and only what this person may see.
 */
export type LightboxFact = {
  /** What the value says, such as "Changed by". */
  label: string;
  /**
   * Text, or a function that draws the value, such as a link with `Text`. Leave it out while it is unknown: the viewer
   * then shows no line. A getter can supply a value that arrives later.
   */
  value?: string | (() => JSX.Element);
  /** A Tabler icon class before the value, such as `ti ti-pencil`. */
  icon?: string;
  /**
   * Where the fact stands. `heading`: first, without its icon, the value semibold and the label below. `foot`: at the lower edge of
   * the panel, below a line, outside what scrolls. One fact of a file for each; a second one stays a row. Without it
   * the fact is a row.
   */
  place?: "heading" | "foot";
};

/**
 * A file or an existing view. Use `src` for files the browser can read directly and `load` for
 * content the caller supplies. Use `preview` for a converted PDF. Pass `file` when the name
 * alone does not identify the format.
 */
export type LightboxItem = {
  /** The name in the head and in the dialog's accessible name. It stays on one line and shortens there. */
  name: string;
  /** Quiet facts such as "PDF · 5.1 MB": the hint of the name, and the text of a file without a preview. */
  meta?: string;
  /** Facts of your own in the details, in this order and before the viewer's: its kind, size, and pages or pixels. */
  facts?: readonly LightboxFact[];
  /**
   * Path, media type and size help choose the renderer. The name supplies the default path. For a picture made of the
   * file the path is the name with one more ending (`Plan.pdf.webp`), and the size stays the one of the file.
   */
  file?: FileViewFile;
  /**
   * Which file this item is a state of, for a file that is made again while it shows, such as a draft: an identity of
   * your own that stays the same through all its states and that no other file has, such as `invoice:42`. When a new item
   * with the same identity takes the place of the shown one, the viewer keeps the shown state, its page, place, scale
   * and turn until the newer one is drawn. Without it a new item is another file, also with the same name or address.
   */
  stateOf?: string;
  /**
   * An address for an image, video, audio file, PDF or spreadsheet. A function resolves the address
   * when the file opens. A retry, an expired video address and a new tab request a fresh one. Loaders
   * receive a signal that aborts when the person changes files or closes the viewer; a new tab keeps its own.
   */
  src?: string | ((signal: AbortSignal) => Promise<string>);
  /** Loads text, Markdown, code, or the original bytes of a PDF or spreadsheet. */
  load?: (signal: AbortSignal) => Promise<FileViewContent>;
  /** Loads a preview PDF, such as one converted from an Office file. A rejection shows "Preview not possible". */
  preview?: (signal: AbortSignal) => Promise<Blob>;
  /** The page a PDF opens on at first, from 1, such as the page a smaller view of the same file shows. */
  page?: number;
  /** A small image for the film strip; without it the strip shows the file's type icon. */
  thumbnail?: string;
  /** Adds Download to the header. */
  downloadUrl?: string;
  /** Adds Download for a file the app hands out itself, such as through a short-lived lease. */
  onDownload?: () => void;
  /** Adds an Open command, in the menu on a phone. The caller chooses where it leads. */
  open?: { label?: string; onOpen: () => void };
  /** More commands for this file, in the menu. One with an external-link icon takes the place of Open in new tab. */
  actions?: readonly LightboxAction[];
  /** `false` leaves out Open in new tab, for a file whose server only offers it as a download. */
  newTab?: false;
  /**
   * `false` leaves out Print, and Ctrl+P or ⌘P no longer prints the file for the viewer: the browser prints the page as it
   * is. It only takes away a command and protects nothing: a person who can see a file can still save or print it, so it
   * does not replace a permission check.
   */
  print?: false;
  /**
   * Anything else shown large, such as a chart or table the page already holds: drawn on a surface on the stage,
   * instead of a file. The caller passes what it already has, so nothing loads again.
   */
  content?: () => JSX.Element;
};

type Overlay = {
  embedded?: false;
  compact?: never;
  onOpen?: never;
  /** The caller owns the position so it can also update a selection behind the viewer. */
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
};

type Embedded = {
  /** The parent supplies a height. The file stays mounted across expansion and restoration. */
  embedded: true;
  /**
   * For a place that already names the file and holds its commands, such as a details column: the file and, where it has
   * a scale, one strip of tools below it, without the head. The place offers its own way to open the file large.
   */
  compact?: boolean;
  /** Runs on a press on a picture that is no larger than its place, such as to open it large. */
  onOpen?: () => void;
  /** Omit both index props to let the embedded view manage its own position. */
  index?: number;
  onIndexChange?: (index: number) => void;
  onClose?: never;
};

export type LightboxProps = (Overlay | Embedded) & {
  items: readonly LightboxItem[];
  /** The page of a PDF in view, from 1, so another view of the file can go on there (`LightboxItem.page`). */
  onPageChange?: (page: number) => void;
  /**
   * The item that stands on the stage now, of every kind: also one with `content`, and a file without a preview, which
   * stands there with its details. It is `undefined` once an item could not be shown, and while another file or a state
   * of another kind loads, because the item before is gone by then.
   */
  onShown?: (item: LightboxItem | undefined) => void;
  /** A control before the viewer's own commands, such as a Select button in a file chooser. */
  actions?: (item: LightboxItem) => JSX.Element;
  /**
   * The panel on the right with the pages of a PDF, the sheets or settings of a table, and the details of every file.
   * `open` shows it at first, `closed` does not. The default, `auto`, opens it in a viewer wider than 1120 px. An
   * `embedded` viewer starts with it closed. From then on the person's choice holds for all files until the viewer closes.
   * Up to 880 px the panel comes from below. `compact` has none.
   */
  initialPages?: "auto" | "closed" | "open";
  /** The initial PDF scale. Without a choice it fits the widest page up to actual size. */
  initialFit?: "page" | "width";
  /**
   * For text, Markdown and code, pass `lightboxRenderers` from `@k2b/ui` with its full stylesheet.
   * With only `v2.css`, pass `null`. These files then show their details and a download action.
   * Pictures, PDFs, media, spreadsheets and existing content work with either choice.
   */
  renderers: (() => Promise<LightboxRenderers>) | null;
};

/*
 * The frame loads when a Lightbox opens: a page that offers one carries only this shell (a guard in
 * v2-only.bundle.test.ts holds both measures). A frame that cannot load says so in a small dialog of its own with
 * "Try again" and Close, and the next try asks the network again.
 */
let frame: Promise<typeof import("./lightbox-frame")> | undefined;
const loadFrame = () =>
  (frame ??= import("./lightbox-frame").catch((error: unknown) => {
    frame = undefined;
    throw error;
  }));

/**
 * Preview files in place or over the whole screen. For an overlay, mount the component to open it and
 * remove it in `onClose`. Inside a pane, use `embedded` and give the parent a height. The same viewer
 * expands from there and returns without reopening the document. `compact` leaves out its head, for a column that
 * names the file itself.
 *
 * Pass a stable item per file so returning to it restores the PDF position, zoom and rotation. For a file that is made
 * again while it shows, pass one item per state with the same `stateOf`. Use `src`
 * for pictures, media, PDF or original CSV, TSV and XLSX bytes. Use `load` for text or in-memory bytes
 * and `preview` for a converted PDF. Pass each loader's abort signal through to the underlying request.
 * `content` displays an existing view. Other files show details and any download action.
 */
export const Lightbox = (props: LightboxProps): JSX.Element => {
  const t = useLightboxShellMessages();
  const [loaded, setLoaded] = createSignal<typeof import("./lightbox-frame")["LightboxFrame"]>();
  const [failed, setFailed] = createSignal(false);
  let notice: HTMLDialogElement | undefined;
  // closing the notice gives the focus back to the opener before the frame takes it as its own
  const load = () => {
    notice?.close();
    setFailed(false);
    loadFrame().then(
      (module) => setLoaded(() => module.LightboxFrame),
      () => setFailed(true),
    );
  };
  onMount(load);
  return (
    <div class="k2-ui" style={{ display: "contents" }}>
      <Show when={loaded()}>{(Frame) => <Dynamic component={Frame()} {...props} />}</Show>
      <Show when={failed() && props.embedded}>
        <Failed text={t().failed} onRetry={load} />
      </Show>
      <Show when={failed() && !props.embedded}>
        <dialog
          ref={(element) => {
            notice = element;
            let leave = () => {};
            queueMicrotask(() => {
              if (!element.isConnected || element.open) return;
              element.showModal();
              leave = standAbove(element, () => element.open);
            });
            onCleanup(() => leave());
          }}
          class="k2-lightbox-failed"
          onCancel={(event) => {
            event.preventDefault();
            notice?.close();
            if (!props.embedded) props.onClose();
          }}
        >
          <Failed text={t().failed} onRetry={load} />
          <Button
            variant="ghost"
            onClick={() => {
              notice?.close();
              if (!props.embedded) props.onClose();
            }}
          >
            {t().close}
          </Button>
        </dialog>
      </Show>
    </div>
  );
};
