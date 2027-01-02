import { linkClick } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { toast, useLocale } from "@k2b/ui";
import { Button, Failed, Loading } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import type { HistoryRow, HistoryView as HistoryViewData } from "../../../../service/note-history";
import { attachmentFromContentUrl } from "../../../lib/editor/attachment-url";
import { followNoteLinks } from "../../../lib/editor/link-preview";
import { dayAndTime } from "../../../lib/short-when";
import { notebookWorkspaceMessages } from "../../messages";
import { bookMessages } from "../book/messages";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { adoptDrawing, type Drawing } from "./drawing";
import { createDrawnVersions } from "./drawn-versions";
import { createFigures } from "./figures";
import { daysOf, drawnId, keepRows, nearestRow, rowsOf } from "./history-rows";
import { findLine, type ReadingLine } from "./reading-line";
import { noteFromVersion, restoreVersion } from "./restore";
import { createTurning } from "./turning";

/** What opens in place of the note on the same page. */
export type OpenedInPlace = {
  /** The line the person was reading. */
  line: ReadingLine | null;
  /** Settles once the note's last words are sent. */
  sent: Promise<unknown>;
};

export type HistoryViewProps = {
  notebookId: string;
  noteId: string;
  /** How the note is open; the links of a version keep it. */
  mode: PresentationMode;
  dateConfig: DateContext;
  /** The server's time, for the words of a day in another year. */
  now: string;
  /** What the address asks for. */
  at: string;
  /** What the server drew. */
  initial: HistoryViewData | null;
  opened: OpenedInPlace | null;
  onSelect: (row: HistoryRow, gone: boolean) => void;
  onClose: () => void;
  onRestored: (undoVersionId: string | null) => void;
  onCopied: (noteId: string) => void;
};

/** Rows left below the selected one before the next ones load. */
const ROWS_AHEAD = 6;
/** Versions drawn ahead on each side. */
const NEAR = 3;
/** A version that takes longer than this says that it is loading. */
const SAY_LOADING_MS = 150;
/** Air above a heading that a link leads to. */
const HEADING_TOP = 24;

class NoAccess extends Error {}

const calendarDay = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });

/** The history of one note: the note as it was, in the note's place, and the list of its versions beside it. */
export default function HistoryView(props: HistoryViewProps) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const { notebookId, noteId, initial, opened } = untrack(() => ({ ...props }));
  const place = { notebookId, noteId };
  const timeZone = () => props.dateConfig.timeZone ?? "UTC";

  // ── The rows ──

  const [ready, setReady] = createSignal(!opened);
  if (opened) void opened.sent.finally(() => setReady(true));
  /** The last row of the newest page: reading it anew reaches as far. */
  let reach = initial?.rows.at(-1)?.at;
  const [failedPart, setFailedPart] = createSignal<"start" | "more">("start");
  const load = async (query: { at?: string; after?: string; mode?: PresentationMode }, abortSignal: AbortSignal) => {
    const response = await apiClient[":id"].notes[":noteId"].history.$get(
      { param: { id: notebookId, noteId }, query },
      { init: { signal: abortSignal } },
    );
    if (response.ok) return response.json();
    throw [401, 403, 404].includes(response.status) ? new NoAccess() : new Error(String(response.status));
  };
  const list = query.createInfinite<string, HistoryViewData, string>({
    source: () => noteId,
    enabled: ready,
    initial: initial ? { source: noteId, pages: [initial] } : undefined,
    loadPage: async (_source, { cursor, abortSignal }) => {
      try {
        if (cursor) return await load({ after: cursor }, abortSignal);
        const page = await load(reach ? { at: reach } : { at: untrack(() => props.at), mode: untrack(() => props.mode) }, abortSignal);
        reach = page.rows.at(-1)?.at;
        return page;
      } catch (error) {
        if (!abortSignal.aborted) setFailedPart(cursor ? "more" : "start");
        throw error;
      }
    },
    getNextCursor: (page) => page.next,
    keepPages: keepRows,
  });
  /** A state that the person looks at and that the list does not hold any more. */
  const [held, setHeld] = createSignal<HistoryRow | null>(null);
  const rows = createMemo(() => rowsOf(list.pages(), held()));
  const newest = () => list.pages()[0];

  // ── The selected version and the one that shows ──

  const [selectedKey, setSelectedKey] = createSignal(initial?.shown?.key ?? null);
  const selected = createMemo(() => rows().find((row) => row.key === selectedKey()) ?? null);
  /** The time the person asked for, whose version is gone; the nearest one shows. */
  const [gone, setGone] = createSignal(initial?.shown?.gone ?? false);
  const [shownId, setShownId] = createSignal(initial?.drawn && selected() ? drawnId(selected()!) : null);
  const isShown = () => !!selected() && shownId() === drawnId(selected()!);
  const [slow, setSlow] = createSignal(false);
  createEffect(
    on([selectedKey, isShown], ([, here]) => {
      setSlow(false);
      if (here) return;
      const timer = setTimeout(() => setSlow(true), SAY_LOADING_MS);
      onCleanup(() => clearTimeout(timer));
    }),
  );

  const drawn = createDrawnVersions({
    load: async (keys, signal) => {
      const response = await apiClient[":id"].notes[":noteId"].history.drawn.$get(
        { param: { id: notebookId, noteId }, query: { keys: keys.join(","), mode: untrack(() => props.mode) } },
        { init: { signal } },
      );
      if (response.ok) return response.json();
      throw [401, 403, 404].includes(response.status) ? new NoAccess() : new Error(String(response.status));
    },
    wanted: () =>
      untrack(() => {
        const row = selected();
        if (!row) return null;
        const all = rows();
        const at = all.indexOf(row);
        const near = Array.from({ length: NEAR }, (_, step) => [all[at + step + 1], all[at - step - 1]]).flat();
        return { selected: row, near: near.filter((one) => one !== undefined) };
      }),
    onDrawn: () => show(),
    onGone: (row) => {
      // Another one took its place, or nothing holds it any more: the nearest one that is there.
      const nearest = nearestRow(
        rows().filter(({ key }) => key !== row.key),
        row.at,
      );
      setHeld(null);
      if (nearest) choose(nearest.key, true);
      void list.refresh();
    },
  });

  let article: HTMLElement | undefined;
  let note: HTMLDivElement | undefined;
  let scroller: HTMLDivElement | undefined;
  let rowList: HTMLDivElement | undefined;
  let turning: ReturnType<typeof createTurning> | undefined;
  let figures: ReturnType<typeof createFigures> | undefined;
  /** The version the page shows, for the next one to compare with. */
  let showing: Drawing | undefined;
  const [paper, setPaper] = createSignal(!!initial?.drawn);

  /** Draws the selected version if it is here; until then the one before it stays. */
  const show = () => {
    const row = untrack(selected);
    if (!row || !article || !scroller || !turning) return;
    const id = drawnId(row);
    if (untrack(shownId) !== id) {
      const next = drawn.read(id);
      if (next) {
        if (showing) turning.turn(showing, next);
        else {
          article.replaceChildren(next.cloneNode(true));
          setPaper(true);
          // At once, also inside a running effect: the line being read is found by its place.
          if (note) note.hidden = false;
          figures?.draw();
          const line = opened?.line;
          const found = line && findLine(article, line);
          if (found) turning.hold(found.element, line.top - found.into);
          else if (line) scroller.scrollTop = line.at * scroller.scrollHeight - line.top;
        }
        showing = next;
        setShownId(id);
      }
    }
    drawn.follow();
  };

  const choose = (key: string, isGone = false) => {
    setGone(isGone);
    setSelectedKey(key);
    const row = untrack(selected);
    if (!row) return;
    if (held() && held()!.key !== key) setHeld(null);
    show();
    props.onSelect(row, isGone);
  };

  let last: HistoryRow | null = untrack(selected);
  createEffect(() => {
    const first = newest();
    if (!first) return;
    untrack(() => {
      if (selectedKey() === null) {
        const key = first.shown?.key ?? first.rows[0]?.key;
        const row = first.rows.find((one) => one.key === key);
        if (!row) return;
        if (first.drawn) drawn.keep(drawnId(row), first.drawn.html);
        choose(row.key, first.shown?.gone ?? false);
        reveal(opened !== null);
      } else if (!selected() && last) {
        // The unsaved words the person looks at are a version now, or somebody typed over them.
        const saved = rows().find((row) => row.state === last!.key);
        const now = saved ?? { ...last, current: false };
        drawn.rename(drawnId(last), drawnId(now));
        if (shownId() === drawnId(last)) setShownId(drawnId(now));
        if (saved) setSelectedKey(saved.key);
        else setHeld(now);
      }
      show();
    });
  });
  createEffect(() => {
    last = selected() ?? last;
  });

  // ── Turning pages ──

  const index = () => rows().findIndex((row) => row.key === selectedKey());
  const older = () => rows()[index() + 1];
  const newer = () => (index() > 0 ? rows()[index() - 1] : undefined);
  const buttonOf = (key: string) => rowList?.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(key)}"]`);
  /** Keeps the selected row in view, and the focus on it where the person is in the list. */
  const reveal = (focus: boolean) => {
    const key = untrack(selectedKey);
    const button = key === null ? undefined : buttonOf(key);
    if (!button || !rowList) return;
    if (focus) button.focus({ preventScroll: true });
    if (untrack(index) === 0) rowList.scrollTop = 0;
    else button.scrollIntoView({ block: "nearest" });
  };
  const turnTo = (row: HistoryRow | undefined) => {
    if (!row || row.key === selectedKey()) return;
    const inList = !!rowList?.contains(document.activeElement);
    choose(row.key);
    reveal(inList);
  };
  // The next rows load before the person gets to them, by scrolling or by turning.
  const more = () => {
    if (list.hasMore() && !list.loadingMore() && !(list.error() && failedPart() === "more")) void list.loadMore();
  };
  createEffect(() => {
    if (ready() && rows().length > 0 && index() >= rows().length - ROWS_AHEAD) untrack(more);
  });

  const scrollNote = (by: number) => scroller?.scrollBy({ top: by * scroller.clientHeight * 0.9 });
  const keys: Record<string, () => void> = {
    ArrowDown: () => turnTo(older()),
    ArrowUp: () => turnTo(newer()),
    Home: () => turnTo(rows()[0]),
    End: () => turnTo(rows().at(-1)),
    PageDown: () => scrollNote(1),
    PageUp: () => scrollNote(-1),
    Escape: () => props.onClose(),
  };
  let root: HTMLElement | undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    const answer = keys[event.key];
    const target = event.target instanceof Element ? event.target : null;
    if (!answer || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (target && target !== document.body && !root?.contains(target)) return;
    // A chart, a map or a diagram answers its own keys.
    if (target?.closest("input, textarea, select, [role='application'], [role='slider'], .notebook-book-diagram-view, .notebook-map"))
      return;
    event.preventDefault();
    event.stopPropagation();
    answer();
  };

  /** A heading of the version that shows: of the note, or of one of its links. */
  const goTo = (hash: string): boolean => {
    let id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      /* A malformed anchor leads nowhere. */
    }
    const heading = id ? article?.querySelector(`[data-place="${CSS.escape(id)}"]`) : null;
    if (!heading || !scroller) return false;
    turning?.stop();
    scroller.scrollTop += heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - HEADING_TOP;
    return true;
  };
  let previewing = false;
  const onPaperClick = (event: MouseEvent) => {
    const link = linkClick(event);
    if (!link) return;
    const url = new URL(link.href);
    const sameNote = url.origin === window.location.origin && url.pathname === window.location.pathname;
    if (sameNote && url.hash) {
      event.preventDefault();
      event.stopPropagation();
      goTo(url.hash);
      return;
    }
    const attachment = attachmentFromContentUrl(link.href, window.location.href);
    if (!attachment) return;
    event.preventDefault();
    event.stopPropagation();
    if (previewing) return;
    previewing = true;
    const image = link.querySelector("img");
    import("../../../lib/attachment-preview")
      .then(
        (preview) => void preview.openAttachmentById(attachment.notebookId, attachment.attachmentId, image?.alt || link.textContent || ""),
      )
      .catch(() => window.open(link.href, "_blank", "noopener"))
      .finally(() => {
        previewing = false;
      });
  };

  onMount(() => {
    if (!article || !scroller) return;
    turning = createTurning({ article, scroller, redraw: () => figures?.draw() });
    figures = createFigures({
      article,
      locale,
      diagramError: () => bookMessages.resolve([locale()]).t.diagramError,
      onTheme: () => turning?.forget(),
    });
    const row = selected();
    if (initial?.drawn && row) {
      adoptDrawing(article);
      drawn.keep(drawnId(row), initial.drawn.html);
      showing = drawn.read(drawnId(row));
      figures.draw();
    }
    article.addEventListener("click", onPaperClick);
    const links = followNoteLinks(article, notebookId, locale());
    window.addEventListener("keydown", onKeyDown, true);
    const onWorkspaceEvent = (raw: Event) => {
      const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      if (event.notebookId !== notebookId) return;
      if (event.type === "note.updated" && event.note.id === noteId && reach) cover(list.invalidate());
    };
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    const end = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && more(), {
      root: rowList,
      rootMargin: "300px",
    });
    if (endMark) end.observe(endMark);
    show();
    if (row) {
      reveal(false);
      if (!gone()) props.onSelect(row, false);
    }
    onCleanup(() => {
      end.disconnect();
      article?.removeEventListener("click", onPaperClick);
      links.destroy();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      turning?.stop();
      figures?.end();
    });
  });
  let endMark: HTMLDivElement | undefined;

  // ── Words ──

  const dayKey = createMemo(() => calendarDay(timeZone()));
  const days = createMemo(() => daysOf(rows(), (at) => dayKey().format(new Date(at))));
  const dayName = (at: string) => {
    const sameYear = dayKey().format(new Date(at)).slice(0, 4) === dayKey().format(new Date(props.now)).slice(0, 4);
    return new Intl.DateTimeFormat(locale(), {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: sameYear ? undefined : "numeric",
      timeZone: timeZone(),
    }).format(new Date(at));
  };
  const time = (at: string) => dates.formatTime(at, { timeZone: timeZone() });
  const when = (at: string) => dayAndTime(at, { ...props.dateConfig, locale: locale(), base: props.now });
  const names = (row: HistoryRow) => row.people.map(({ displayName }) => displayName).join(", ") || t().automatic;
  const places = (row: HistoryRow): string => {
    if (row.current) return t().currentVersion;
    if (!row.changes) return row.first ? t().noteCreated : t().oldestVersion;
    const { title, start, headings, total } = row.changes;
    const all = [...(title ? [t().changedTitle] : []), ...(start ? [t().changedStart] : []), ...headings];
    const count = Number(title) + Number(start) + total;
    return count > 3 ? t().morePlaces({ places: all.slice(0, 2).join(", "), count: count - 2 }) : all.join(", ");
  };
  const loading = () => slow() && !isShown() && !drawn.failed();

  // ── Restore, and as a new note ──

  const [busy, setBusy] = createSignal<"restore" | "copy" | null>(null);
  const run = async (kind: "restore" | "copy", work: (versionId: string) => Promise<void>, title: string, failed: string) => {
    const versionId = selected()?.versionId;
    if (!versionId || busy()) return;
    setBusy(kind);
    try {
      await work(versionId);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : failed, { title });
    } finally {
      setBusy(null);
    }
  };
  const restore = () =>
    run(
      "restore",
      async (id) => props.onRestored((await restoreVersion(place, id, t().restoreFailedHint)).previousVersionId),
      t().restoreFailed,
      t().restoreFailedHint,
    );
  const copy = () =>
    run(
      "copy",
      async (id) => props.onCopied((await noteFromVersion(place, id, t().copyVersionFailedHint)).id),
      t().copyVersionFailed,
      t().copyVersionFailedHint,
    );
  const notYet = () => (!selected() || !isShown() ? t().versionNotHere : undefined);
  const noCopy = () => notYet() ?? (selected()!.versionId ? undefined : t().stateNotSaved);
  const noRestore = () =>
    newest()?.locked
      ? t().restoreLocked
      : (notYet() ?? (selected()!.current ? t().restoreIsCurrent : selected()!.versionId ? undefined : t().stateNotSaved));

  /** What did not work, in one place above the actions. */
  const problem = (): { text: string; retry: () => void } | null => {
    const refused = (error: unknown) => error instanceof NoAccess;
    const error = list.error();
    if (error && failedPart() === "start" && !list.loading() && !list.refreshing())
      return {
        text: refused(error) ? t().historyNotReadable : rows().length > 0 ? t().newVersionsFailed : t().historyFailed,
        retry: () => void list.refresh(),
      };
    const failed = drawn.failed();
    return failed ? { text: refused(failed) ? t().historyNotReadable : t().versionLoadFailed, retry: drawn.retry } : null;
  };

  const html = initial?.drawn?.html ?? "";
  return (
    <section ref={root} class="nb-history" aria-label={t().versionHistory} data-paper={paper() ? "" : undefined}>
      <div ref={note} class="nb-history-note" hidden={!paper()}>
        <div class="notebook-document-surface notebook-book-document nb-book">
          <div
            ref={scroller}
            class="notebook-book-main"
            tabIndex={0}
            role="document"
            aria-label={selected() ? t().versionOf({ when: when(selected()!.at) }) : undefined}
          >
            <div class="nb-book-col">
              <article ref={article} class="notebook-book-content" innerHTML={html} />
            </div>
          </div>
        </div>
      </div>
      <aside class="nb-history-side" aria-label={t().versions}>
        <header>
          <h2>{t().history}</h2>
          <Button
            variant="ghost"
            icon="chevron-up"
            label={t().newerVersion}
            disabled={!newer()}
            reason={newer() ? undefined : t().newestReached}
            onClick={() => turnTo(newer())}
          />
          <Button
            variant="ghost"
            icon="chevron-down"
            label={t().olderVersion}
            disabled={!older()}
            reason={older() ? undefined : t().oldestReached}
            onClick={() => turnTo(older())}
          />
          <Button variant="ghost" icon="x" label={t().closeHistory} onClick={() => props.onClose()} />
        </header>
        <div ref={rowList} class="nb-history-list" aria-busy={loading() || rows().length === 0}>
          <Show when={rows().length === 0 && !problem()}>
            <Loading rows={6} lines={2} />
          </Show>
          <For each={days().map(({ day }) => day)}>
            {(day) => {
              const group = createMemo(() => days().find((one) => one.day === day)?.rows ?? []);
              const keys = createMemo(() => group().map(({ key }) => key));
              return (
                <section>
                  <h3>{group()[0] ? dayName(group()[0]!.at) : ""}</h3>
                  <ul>
                    <For each={keys()}>
                      {(key) => {
                        const row = createMemo<HistoryRow>((before) => group().find((one) => one.key === key) ?? before!);
                        const isSelected = () => selectedKey() === key;
                        return (
                          <li>
                            <button
                              type="button"
                              data-key={key}
                              aria-current={isSelected() ? "true" : undefined}
                              tabIndex={isSelected() ? 0 : -1}
                              onClick={() => turnTo(row())}
                            >
                              <time dateTime={row().at}>{time(row().at)}</time>
                              <span>
                                <b>{names(row())}</b>
                                <small>{isSelected() && loading() ? t().versionLoading : places(row())}</small>
                              </span>
                            </button>
                          </li>
                        );
                      }}
                    </For>
                  </ul>
                </section>
              );
            }}
          </For>
          <Show when={list.loadingMore()}>
            <Loading rows={2} lines={2} />
          </Show>
          <Show when={list.error() && failedPart() === "more" && !list.loadingMore()}>
            <Failed quiet text={t().moreVersionsFailed} onRetry={() => void list.loadMore()} />
          </Show>
          <div ref={endMark} />
        </div>
        <div class="nb-history-notice" role="status">
          <Show
            when={problem()}
            fallback={<Show when={gone() && selected()}>{(row) => <p>{t().versionGone({ when: when(row().at) })}</p>}</Show>}
          >
            {(failed) => <Failed quiet text={failed().text} onRetry={() => failed().retry()} />}
          </Show>
          <Show when={loading()}>
            <span class="sr-only">{t().versionLoading}</span>
          </Show>
        </div>
        <Show when={newest()?.write}>
          <footer>
            <Button onClick={() => void copy()} busy={busy() === "copy"} disabled={!!noCopy() || busy() !== null} reason={noCopy()}>
              {t().restoreAsCopy}
            </Button>
            <Button
              variant="primary"
              onClick={() => void restore()}
              busy={busy() === "restore"}
              disabled={!!noRestore() || busy() !== null}
              reason={noRestore()}
            >
              {t().restore}
            </Button>
          </footer>
        </Show>
      </aside>
    </section>
  );
}
