import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { query } from "@k2b/stdlib/solid";
import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import { extractOutline } from "../../../../lib/note-insights";
import type { NoteActivitySnapshot, NoteHeadData } from "../../../../service/note-head";
import { notebookWorkspaceMessages } from "../../messages";
import { PRESENCE_EVENT, PRESENCE_LOCATIONS_EVENT, type PresenceLocationsEventDetail, TOC_SCROLL_EVENT } from "../detail/events";
import { earlyHeadingCounts, headingPressedNow, repeatHeading } from "../editor/early-input";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { NOTE_HEAD_EVENT, type NoteHeadEventDetail } from "./head-events";
import { headHeadings, headState, type LastChange, type NoteHeadState, noteHeadHtml, type Writer } from "./note-head";
import { steadyHeadings } from "./steady-headings";

export type ActivityItem = NoteActivitySnapshot["data"][number];
/** `noteId` is the note the page was read for: while another note loads, the old note's pages are still shown. */
type ActivityPage = NoteActivitySnapshot & { noteId: string };
/** The actions that change a note's text, as the server's last-editor query counts them. */
const EDIT_ACTIONS = new Set(["note.edited", "note.restored", "note.created"]);
const ACTIVITY_PAGE_SIZE = 10;
const VERSIONS_SHOWN = 3;
/** "Changed since yesterday" compares with the newest version older than this. */
const CHANGED_SINCE_MS = 24 * 60 * 60 * 1000;

type Options = {
  notebookId: string;
  /** What the server read for the open note; another note or a newer reading replaces it. */
  data: Accessor<NoteHeadData>;
  locale: Accessor<string>;
  timeZone: string;
  /** The server's time for the first picture, so the browser draws the same. */
  now: string;
  /** The reader, whose own caret is no one else's writing. */
  me: string;
  /** An editor or a view of the text follows the note here; Book reads the whole page anew instead. */
  live: boolean;
};

/** What stands under the open note's title and in its panel: the server's reading, then what the page learns while it is open. */
export const createNoteHead = (options: Options) => {
  const t = () => notebookWorkspaceMessages.resolve([options.locale()]).t;
  const data = options.data;
  const noteId = createMemo(() => data().noteId);
  const [text, setText] = createSignal<NoteHeadEventDetail | null>(null);
  /** The editor's reading of the open note, once it sent one. */
  const read = () => (text()?.noteId === noteId() ? text() : null);
  createEffect(on(data, () => setText((sent) => (sent?.noteId === noteId() && options.live ? sent : null)), { defer: true }));
  const [closed, setClosed] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);

  // ── The last change and the activity ──
  const [retries, setRetries] = createSignal(0);
  const source = createMemo(() => ({ data: data(), retry: retries() }));
  const firstPage = (from: NoteHeadData): ActivityPage | null => from.initialActivity && { ...from.initialActivity, noteId: from.noteId };
  /** What the activity read last asked for: a failed refresh says so above the rows, a failed older page at their end. */
  const [activityRead, setActivityRead] = createSignal<"fresh" | "older">("fresh");
  const activity = query.createInfinite<ReturnType<typeof source>, ActivityPage | null, string>({
    source,
    enabled: () => data().initialActivity !== null || retries() > 0,
    initial: { source: source(), pages: [firstPage(data())] },
    loadPage: async (from, { cursor, abortSignal, cause }) => {
      if (cause.type === "source" && cursor === undefined && from.data.initialActivity) return firstPage(from.data);
      const response = await apiClient.overview.activity.$get(
        {
          query: {
            notebook: options.notebookId,
            note: from.data.noteId,
            limit: String(ACTIVITY_PAGE_SIZE),
            ...(cursor ? { cursor } : {}),
          },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().loadActivityFailed);
      const page: NoteActivitySnapshot = await response.json();
      return { ...page, noteId: from.data.noteId };
    },
    getNextCursor: (page) => page?.nextCursor,
    subscribe: ({ invalidate }) => {
      if (!options.live) return () => {};
      // Refresh on changes to this note only.
      const onWorkspaceEvent = (raw: Event) => {
        const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        if (event.type !== "note.updated" || event.note.id !== noteId() || event.notebookId !== options.notebookId) return;
        setActivityRead("fresh");
        cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      return () => window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    },
  });
  const activityLoaded = () => activity.pages()[0]?.noteId === noteId();
  // Creation is always the last row and comes from the note itself, so it is not repeated from the log.
  const activityItems = createMemo(() =>
    activity
      .pages()
      .flatMap((page) => (page?.noteId === noteId() ? page.data : []))
      .filter((item) => item.action !== "note.created" && !item.action.startsWith("comment.")),
  );
  /**
   * The newest edit seen in the log for this note, which a refresh keeps current when someone else saves. It stays
   * when later comments push it off the first page; the server's reading covers the time before the log loads.
   */
  const seenEdit = createMemo<{ noteId: string; item: ActivityItem | undefined }>(
    (previous) => {
      const id = noteId();
      const kept = previous.noteId === id ? previous.item : undefined;
      const first = activity.pages()[0];
      const onPage = first?.noteId === id ? first.data.find((item) => EDIT_ACTIONS.has(item.action)) : undefined;
      const newer = onPage && (!kept || Date.parse(onPage.lastOccurredAt) >= Date.parse(kept.lastOccurredAt));
      return { noteId: id, item: newer ? onPage : kept };
    },
    { noteId: noteId(), item: undefined },
  );
  const change = createMemo<LastChange>(() => {
    const edit = seenEdit().item;
    const { noteAuthors, updatedAt } = data();
    return {
      by: edit?.actor ?? noteAuthors.lastEditedBy,
      at: edit && Date.parse(edit.lastOccurredAt) > Date.parse(updatedAt) ? edit.lastOccurredAt : updatedAt,
    };
  });

  // ── The newest versions ──
  /** Read again when the panel opens: a note saves one while it is edited. Until then the page's own stand. */
  const versions = query.create<NoteHeadData, { noteId: string; versions: NoteHeadData["versions"] }>({
    source: data,
    initial: { source: data(), data: { noteId: noteId(), versions: data().versions } },
    load: async (from, { abortSignal, cause }) => {
      if (cause.type === "source") return { noteId: from.noteId, versions: from.versions };
      const response = await apiClient[":id"].notes[":noteId"].versions.$get(
        { param: { id: options.notebookId, noteId: from.noteId }, query: { page: "1", per_page: String(VERSIONS_SHOWN) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().versionsNotLoaded);
      const { data: items, pagination } = await response.json();
      return { noteId: from.noteId, versions: { items, total: pagination.total } };
    },
  });

  // ── Contents ──
  const [people, setPeople] = createSignal<NotebookPresenceParticipant[]>([]);
  /** Where they write, in the note whose editor said so. */
  const [places, setPlaces] = createSignal<{ noteId: string; at: PresenceLocationsEventDetail }>();
  const writers = createMemo(() => {
    const byHeading = new Map<string, Writer[]>();
    const known = places();
    if (known?.noteId !== noteId()) return byHeading;
    for (const { userId, displayName, color } of people()) {
      const place = known.at[userId];
      if (!place?.writing || !place.headingId || userId === options.me) continue;
      byHeading.set(place.headingId, [...(byHeading.get(place.headingId) ?? []), { id: userId, name: displayName, color }]);
    }
    return byHeading;
  });
  /** The comparison with yesterday comes with the page; only one that failed is asked for again. */
  const [compared, setCompared] = createSignal<{ noteId: string; yesterday: NoteHeadData["yesterday"] }>();
  /** The note whose comparison is read again. */
  const [comparedNow, setComparedNow] = createSignal<string | null>(null);
  const comparing = () => comparedNow() === noteId();
  const yesterday = () => {
    const again = compared();
    return data().yesterday === "failed" && again?.noteId === noteId() ? again.yesterday : data().yesterday;
  };
  const compareAgain = async () => {
    if (comparing()) return;
    const id = noteId();
    setComparedNow(id);
    try {
      const response = await apiClient[":id"].notes[":noteId"]["version-before"].$get({
        param: { id: options.notebookId, noteId: id },
        query: { before: new Date(Date.now() - CHANGED_SINCE_MS).toISOString() },
      });
      if (!response.ok) return;
      const { version } = await response.json();
      if (id !== noteId()) return;
      setCompared({
        noteId: id,
        yesterday: version && extractOutline(version.contentMd).map(({ id: heading, digest }) => ({ id: heading, digest })),
      });
    } catch {
      // The place that says so stands with its button.
    } finally {
      setComparedNow((now) => (now === id ? null : now));
    }
  };
  const headings = steadyHeadings(noteId, () => headHeadings(read()?.outline ?? data().tocItems, yesterday(), writers()));

  // ── The way into the text ──
  /** The last heading asked for while the editor was still on its way; it goes there once it can. */
  let ahead: { noteId: string; id: string } | null = null;
  const openHeading = (id: string) => {
    const taken = !window.dispatchEvent(new CustomEvent(TOC_SCROLL_EVENT, { detail: { id }, cancelable: true }));
    ahead = taken || !options.live ? null : { noteId: noteId(), id };
    if (ahead && headingPressedNow()) window.notebookEarlyInput?.toHeading(id);
  };
  /** The editor speaks before it stands on the page, and takes its place there in the same turn. */
  const leadOn = () =>
    queueMicrotask(() => {
      if (ahead?.noteId !== noteId()) return;
      const { id } = ahead;
      if (earlyHeadingCounts(ahead.noteId)) repeatHeading(() => openHeading(id));
      else ahead = null;
    });

  const state = createMemo<NoteHeadState>(() => ({
    ...headState(data()),
    change: change(),
    headings: headings(),
    ownContents: read()?.ownContents ?? data().ownContents,
    compare: comparing() ? "comparing" : yesterday() === "failed" ? "failed" : "ready",
    closed: closed(),
    expanded: expanded(),
  }));
  const html = createMemo(() => noteHeadHtml(state(), { now: options.now, timeZone: options.timeZone, locale: options.locale() }));

  onMount(() => {
    if (!options.live) return;
    const onText = (event: Event) => {
      const detail = (event as CustomEvent<NoteHeadEventDetail>).detail;
      if (ahead) leadOn();
      setText(detail);
    };
    const onPeople = (event: Event) => {
      const detail = (event as CustomEvent<NotebookPresenceParticipant[]>).detail;
      if (Array.isArray(detail)) setPeople(detail);
    };
    const onPlaces = (event: Event) => {
      const detail = (event as CustomEvent<PresenceLocationsEventDetail>).detail;
      if (detail && typeof detail === "object") setPlaces({ noteId: noteId(), at: detail });
    };
    window.addEventListener(NOTE_HEAD_EVENT, onText);
    window.addEventListener(PRESENCE_EVENT, onPeople);
    window.addEventListener(PRESENCE_LOCATIONS_EVENT, onPlaces);
    onCleanup(() => {
      window.removeEventListener(NOTE_HEAD_EVENT, onText);
      window.removeEventListener(PRESENCE_EVENT, onPeople);
      window.removeEventListener(PRESENCE_LOCATIONS_EVENT, onPlaces);
    });
  });

  return {
    notebookId: options.notebookId,
    noteId,
    data,
    html,
    headings,
    /** The text draws its own contents. */
    ownContents: () => state().ownContents,
    words: () => read()?.words ?? data().words,
    activity: {
      items: activityItems,
      loaded: activityLoaded,
      loading: () => activity.loading() || (activity.refreshing() && !activityLoaded()),
      failed: () => !!activity.error() || !activityLoaded(),
      read: activityRead,
      hasMore: () => activityLoaded() && activity.hasMore(),
      loadingMore: activity.loadingMore,
      /** Only what older pages failed with: they say so at the end of the list. */
      error: () => (activityRead() === "older" ? activity.error() : null),
      loadMore: () => {
        setActivityRead("older");
        return activity.loadMore();
      },
      retry: () => {
        if (activityLoaded()) void activity.refresh();
        else setRetries((count) => count + 1);
      },
    },
    versions: {
      shown: () => (versions.data()?.noteId === noteId() ? (versions.data()?.versions ?? null) : null),
      refresh: () => void (data().versions && versions.refresh()),
    },
    /** The heading of the contents a place in the text belongs to: one too deep for them counts for the one above it. */
    headingOf: (id: string | null) => {
      const shown = new Set(headings().map((heading) => heading.id));
      let above: string | null = null;
      for (const item of read()?.outline ?? data().tocItems) {
        if (shown.has(item.id)) above = item.id;
        if (item.id === id) return above;
      }
      return null;
    },
    openHeading,
    toggleContents: () => setClosed((before) => !before),
    toggleMore: () => setExpanded((before) => !before),
    compareAgain: () => void compareAgain(),
  };
};
export type NoteHeadStore = ReturnType<typeof createNoteHead>;
