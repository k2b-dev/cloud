import { linkClick, listenPopState, navigate, refreshCurrentPath, replaceUrl, swapPage } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { HISTORY_NOW, historyAddressOf, historyOf, withHistory, withoutHistory } from "../../../../lib/history-address";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import { inheritPresentationMode } from "../../../../lib/presentation-url";
import type { HistoryView as HistoryViewData } from "../../../../service/note-history";
import { buildNoteUrl } from "../../../params";
import { notebookWorkspaceMessages } from "../../messages";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import HistoryView, { type OpenedInPlace } from "./HistoryView";
import { HISTORY_OPENS_EVENT, type HistoryOpensEventDetail } from "./history-events";
import { readLine } from "./reading-line";
import { sayRestored } from "./restore";

/** The history as the address asks for it, and what the server read for it: null when that failed. */
export type HistoryOnArrival = { at: string; view: HistoryViewData | null };

export type NoteHistoryProps = {
  notebookId: string;
  /** The note that is open. */
  noteId: string | null;
  mode: PresentationMode;
  dateConfig: DateContext;
  now: string;
  /** The page arrived with the history open. */
  history: HistoryOnArrival | null;
};

type Open = { noteId: string; at: string; view: HistoryViewData | null; opened: OpenedInPlace | null };

/** Turning pages writes the address once the person rests: a browser refuses many writes in a row. */
const WRITE_MS = 400;
/** Back leads here within this time, or not at all. */
const BACK_MS = 1000;

/** Whether the caret stands in `text` and in `view`. */
const caretInView = (text: HTMLElement, view: Element | null | undefined): boolean => {
  const { focusNode: node, focusOffset } = window.getSelection() ?? {};
  // A caret far away has no line of its own: the editor draws only what is near the view.
  if (!view || !node || node === text || !text.contains(node)) return false;
  const range = document.createRange();
  range.setStart(node, focusOffset ?? 0);
  const element = node instanceof Element ? node : node.parentElement!;
  const caret = range.getBoundingClientRect();
  const { top, bottom } = caret.height ? caret : element.getBoundingClientRect();
  const port = view.getBoundingClientRect();
  return bottom > port.top && top < port.bottom;
};

/**
 * The place of the note's history: over the note, which stays below as it was, with its cursor, its undo steps and its
 * line. The address says whether it is open: links, Back, Forward and a reload all lead through it.
 */
export default function NoteHistory(props: NoteHistoryProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal<Open | null>(
    props.history && props.noteId ? { noteId: props.noteId, at: props.history.at, view: props.history.view, opened: null } : null,
  );
  const [drawn, setDrawn] = createSignal(false);
  let mark: HTMLSpanElement | undefined;
  /** The time the address names, as this view wrote it. */
  let written: string | null = props.history?.at ?? null;
  let writing: { at: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let back: Promise<void> | undefined;
  /** What holds the note and its history: the page's column. Islands in between have no box of their own. */
  const column = () => {
    let parent = mark?.parentElement;
    while (parent?.localName === "solid-island") parent = parent.parentElement;
    return parent;
  };
  /** What had the focus before the history took it. */
  let before: HTMLElement | null = null;
  /** The text the person wrote in last: the menu that opens the history has the focus by then. */
  let text: HTMLElement | null = null;
  const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

  const write = () => {
    if (!writing) return;
    clearTimeout(writing.timer);
    const { at } = writing;
    writing = undefined;
    const asked = historyOf(window.location.href, props.notebookId);
    if (!open() || asked?.noteId !== open()!.noteId || asked.value === at) return;
    written = at;
    replaceUrl(withHistory(here(), at));
  };
  const show = (at: string, opened: OpenedInPlace | null) => {
    if (!props.noteId) return;
    written = at;
    setDrawn(false);
    setOpen({ noteId: props.noteId, at, view: null, opened });
  };
  const hide = () => {
    clearTimeout(writing?.timer);
    writing = undefined;
    setOpen(null);
    if (before?.isConnected) before.focus({ preventScroll: true });
    before = null;
  };
  /** Opens the history over the note, with an entry of its own that Back closes. */
  const openHere = async (at: string) => {
    await back;
    if (!props.noteId) return;
    const sent: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent<HistoryOpensEventDetail>(HISTORY_OPENS_EVENT, { detail: { after: (one) => sent.push(one) } }));
    const view = column()?.querySelector(".notebook-document-surface");
    const line = view ? readLine(view) : null;
    const focused = document.activeElement;
    if (!open()) {
      // Back in the text a person writes on at once. On a phone it would bring up the keyboard, and WebKit would leave the
      // line being read for a caret out of view, also when it is told not to scroll.
      const writes = text?.isConnected && !window.matchMedia("(pointer: coarse)").matches && caretInView(text, view);
      before = writes ? text : focused instanceof HTMLElement && focused !== document.body ? focused : null;
    }
    navigate(withHistory(here(), at), { replace: !!open(), scroll: "manual", viewTransition: false });
    show(at, { line, sent: Promise.allSettled(sent) });
  };
  /** Closes the history and leads back to the entry it was opened from. */
  const close = async () => {
    const was = open();
    if (!was) return;
    hide();
    if (!was.opened) return replaceUrl(withoutHistory(here()));
    back = new Promise<void>((resolve) => {
      const stop = listenPopState(() => done());
      const timer = setTimeout(() => done(), BACK_MS);
      const done = () => {
        stop();
        clearTimeout(timer);
        back = undefined;
        resolve();
      };
    });
    window.history.back();
    await back;
  };
  /** The address moved by itself: with Back and Forward, or with another note. */
  const sync = () => {
    const asked = historyOf(window.location.href, props.notebookId);
    if (!asked || asked.noteId !== props.noteId) {
      if (open()) hide();
    } else if (!open() || open()!.noteId !== asked.noteId || asked.value !== written) show(asked.value, null);
  };

  const restored = async (noteId: string, undoVersionId: string | null) => {
    await close();
    // Writing and Book show the change as it arrives; Read-only is a page of the server.
    const refresh = props.mode === "readonly" ? () => void refreshCurrentPath() : undefined;
    refresh?.();
    sayRestored({ notebookId: props.notebookId, noteId }, undoVersionId, t(), refresh);
  };
  const copied = (noteId: string) => swapPage(buildNoteUrl(props.notebookId, noteId), { replace: !!open()?.opened });

  // Another note is open now: its address says whether its history is, too.
  createEffect(on(() => props.noteId, sync, { defer: true }));
  /** Sets `name` on everything else in the note's place while this effect holds. */
  const markCovered = (name: string) => {
    const covered = [...(column()?.children ?? [])].filter(
      (one) => !one.contains(mark!) && one !== mark && !one.matches(".nb-history, [data-slot=head]"),
    );
    for (const one of covered) one.setAttribute(name, "");
    onCleanup(() => {
      for (const one of covered) one.removeAttribute(name);
    });
  };
  // The note keeps still below the history, and once a version hides it, the browser leaves it out of its work.
  createEffect(() => {
    if (open()) markCovered("inert");
  });
  createEffect(() => {
    if (open() && drawn()) markCovered("data-nb-covered");
  });
  onMount(() => {
    const onClick = (event: MouseEvent) => {
      const link = linkClick(event);
      if (!link) return;
      const asked = historyOf(link.href, props.notebookId);
      if (asked) {
        event.preventDefault();
        if (asked.noteId === props.noteId) void openHere(asked.value || HISTORY_NOW);
        else void swapPage(inheritPresentationMode(link.href, window.location.href));
        return;
      }
      write();
      // The open note's own row in the sidebar leads back to the note.
      const url = new URL(link.href);
      const own = open() && url.pathname === window.location.pathname && !link.closest(".nb-history");
      if (own && !url.hash && (url.searchParams.get("mode") ?? props.mode) === props.mode) {
        event.preventDefault();
        void close();
      }
    };
    const onFocus = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && target.isContentEditable && column()?.contains(target)) text = target;
    };
    const onWorkspaceEvent = (raw: Event) => {
      const { event } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      // The note's own view says that it is gone.
      if (event.type === "note.deleted" && open()?.noteId === event.noteId) void close();
    };
    // Before every other listener of the page: the editor and Book would open the link as a note of its own.
    window.addEventListener("click", onClick, true);
    window.addEventListener("focusin", onFocus);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.isContentEditable && column()?.contains(focused)) text = focused;
    window.addEventListener("pagehide", write);
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    const stop = listenPopState(sync);
    onCleanup(() => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("pagehide", write);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      stop();
      clearTimeout(writing?.timer);
    });
  });

  return (
    <>
      <span ref={mark} hidden />
      <Show when={open()} keyed>
        {(shown) => (
          <HistoryView
            notebookId={props.notebookId}
            noteId={shown.noteId}
            mode={props.mode}
            dateConfig={props.dateConfig}
            now={props.now}
            at={shown.at}
            initial={shown.view}
            opened={shown.opened}
            onDrawn={() => setDrawn(true)}
            onSelect={(row, gone) => {
              clearTimeout(writing?.timer);
              // The address keeps the time that was asked for until the person turns a page.
              writing = gone ? undefined : { at: historyAddressOf(row), timer: setTimeout(write, WRITE_MS) };
            }}
            onClose={() => void close()}
            onRestored={(undo) => void restored(shown.noteId, undo)}
            onCopied={(noteId) => void copied(noteId)}
          />
        )}
      </Show>
    </>
  );
}
