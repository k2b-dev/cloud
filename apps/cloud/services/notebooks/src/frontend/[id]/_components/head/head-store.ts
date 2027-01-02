import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import {
  applyTextChanges,
  changeMembers,
  changeProperty,
  type PropertyValue,
  readProperties,
  setProperty,
} from "@k2b/editor/markdown/lib/property-block";
import { query } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import { type Accessor, batch, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import { extractHeadingLines, LINKED_NOTES_MAX, type NoteTask, outlineSections } from "../../../../lib/note-insights";
import {
  type NoteProperty,
  type PropertyPeople,
  type PropertyPerson,
  propertyAccounts,
  propertyLinks,
} from "../../../../lib/note-properties";
import type { PresentationMode } from "../../../../lib/presentation-mode";
import type { Backlink } from "../../../../service/links";
import type { NoteActivitySnapshot, NoteHeadData } from "../../../../service/note-head";
import { attachmentPreviewKind } from "../../../lib/attachment-preview-kind";
import { reportUnsent } from "../../../lib/unsent-words";
import { notebookWorkspaceMessages } from "../../messages";
import {
  EDITOR_ADD_TAG_EVENT,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  type PresenceLocationsEventDetail,
  TOC_SCROLL_EVENT,
} from "../detail/events";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { findPeople } from "./find-people";
import {
  NOTE_HEAD_EVENT,
  type NoteHeadEventDetail,
  PROPERTY_WRITE_EVENT,
  type PropertyWriteEventDetail,
  SHOW_FILE_EVENT,
  TASK_TOGGLE_EVENT,
} from "./head-events";
import {
  headHeadings,
  headProperties,
  headState,
  type LastChange,
  type NoteHeadState,
  noteHeadHtml,
  printedValues,
  type Writer,
} from "./note-head";
import { notePropertyMessages } from "./property-messages";
import { steadyHeadings } from "./steady-headings";

export type ActivityItem = NoteActivitySnapshot["data"][number];
/** `noteId` is the note the page was read for: while another note loads, the old note's pages are still shown. */
type ActivityPage = NoteActivitySnapshot & { noteId: string };
/** The actions that change a note's text, as the server's last-editor query counts them. */
const EDIT_ACTIONS = new Set(["note.edited", "note.restored", "note.created"]);
const ACTIVITY_PAGE_SIZE = 10;
/** Backlinks per page: the server's first page (`NOTE_LINKS_PAGE`) and the API's `per_page` maximum. */
const BACKLINKS_PAGE = 100;
const VERSIONS_SHOWN = 3;
/** Accounts the directory is asked for at once: the most that it answers. */
const PEOPLE_ASKED = 100;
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
  /** The view the address names, which the links of the tags keep. */
  presentationMode?: PresentationMode;
  /** The person can write in this note, as soon as its editor is ready. */
  writes: Accessor<boolean>;
};

/** What stands under the open note's title and in its panels: the server's reading, then what the page learns while it is open. */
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

  // ── Properties ──
  /** What the notebook says its properties are, newer than the page: this person changed one, or somebody else did. */
  const [defined, setDefined] = createSignal<{ data: NoteHeadData; properties: NoteProperty[] }>();
  const properties = createMemo(() => (defined()?.data === data() ? defined()!.properties : data().properties));
  const defineProperties = (change: (before: readonly NoteProperty[]) => NoteProperty[]) =>
    setDefined({ data: data(), properties: change(properties()) });
  let reading = 0;
  const readDefinitions = async () => {
    const from = data();
    const own = ++reading;
    const response = await apiClient[":id"].properties.$get({ param: { id: options.notebookId } });
    if (!response.ok) throw new Error(t().loadNoteFailed);
    const found = await response.json();
    if (own === reading && from === data()) setDefined({ data: from, properties: found });
  };
  /** Values the editor could not take yet: they show at once and go into the text as soon as it can be written in. */
  const [unwritten, setUnwritten] = createSignal<readonly PropertyWriteEventDetail[]>([]);
  const values = createMemo<PropertyValue[]>(() => {
    const known = read()?.properties ?? data().propertyValues;
    return unwritten().reduce<PropertyValue[]>((before, write) => {
      const { key } = write;
      const at = before.findIndex((other) => other.key === key);
      const now = at < 0 ? "" : applyTextChanges("", setProperty("", key, before[at]!.value));
      const changes = "written" in write ? changeProperty(now, key, write.written) : changeMembers(now, key, write);
      const [value] = readProperties(applyTextChanges(now, changes));
      if (!value) return before.filter((other) => other.key !== key);
      return at < 0 ? [...before, value] : before.with(at, value);
    }, known);
  });

  // ── The people in them ──
  /** People this page learned to know after it was read: chosen in a list, or asked for because somebody else added them. */
  const [met, setMet] = createSignal<PropertyPeople>({});
  const people = createMemo<PropertyPeople>(() => ({ ...met(), ...data().people }));
  const meet = (person: PropertyPerson) => setMet((before) => ({ ...before, [person.id]: person }));
  const asked = new Set<string>();
  /** The directory tells only whom this person may find there; anybody else stays an unknown account until the page is read again. */
  const askFor = async (accounts: readonly string[]) => {
    for (const account of accounts) asked.add(account);
    try {
      for (const person of await findPeople({ user_ids: accounts.join() })) meet(person);
    } catch {
      for (const account of accounts) asked.delete(account);
    }
  };
  createEffect(() => {
    if (!options.live) return;
    const known = people();
    const missing = propertyAccounts(values(), properties()).filter((account) => known[account] === undefined && !asked.has(account));
    if (missing.length > 0) void askFor(missing.slice(0, PEOPLE_ASKED));
  });

  // ── Links ──
  const firstLinks = (from: NoteHeadData) => ({
    noteId: from.noteId,
    data: from.backlinks,
    total: from.backlinksTotal,
    next: from.backlinks.length < from.backlinksTotal ? 2 : null,
  });
  // The server sends page one with the note. Only later pages need another request.
  const linkPages = query.createInfinite<NoteHeadData, ReturnType<typeof firstLinks>, number>({
    source: data,
    initial: { source: data(), pages: [firstLinks(data())] },
    loadPage: async (from, { cursor, abortSignal }) => {
      if (cursor === undefined) return firstLinks(from);
      const response = await apiClient[":id"].notes[":noteId"].backlinks.$get(
        { param: { id: options.notebookId, noteId: from.noteId }, query: { page: String(cursor), per_page: String(BACKLINKS_PAGE) } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().backlinksLoadShort);
      const page = await response.json();
      return {
        noteId: from.noteId,
        data: page.data,
        total: page.pagination.total,
        next: page.pagination.has_next ? cursor + 1 : null,
      };
    },
    getNextCursor: (page) => page.next,
  });
  const linksHere = createMemo(() => {
    const seen = new Map<string, Backlink>();
    for (const page of linkPages.pages())
      if (page.noteId === noteId()) for (const link of page.data) if (!seen.has(link.noteId)) seen.set(link.noteId, link);
    return [...seen.values()];
  });
  const linksHereTotal = () =>
    linkPages
      .pages()
      .filter((page) => page.noteId === noteId())
      .at(-1)?.total ?? data().backlinksTotal;

  /**
   * The notes this text names. The server says which of them the reader may open; it did so for the page's own text,
   * and is asked again once the text names others. Until then, and when that fails, the ones known before stay.
   */
  const linkedIds = createMemo(
    () => {
      const sent = read();
      return sent || unwritten().length > 0
        ? [...new Set([...(sent?.links ?? data().linkedIds), ...propertyLinks(values(), properties())])]
        : data().linkedIds;
    },
    undefined,
    { equals: (a, b) => a.join() === b.join() },
  );
  const linksAsked = createMemo(() => ({ data: data(), ids: linkedIds() }));
  /** Whole answers for the page's text. One of them also answers for fewer notes, such as after a code block took some in. */
  let answered: { page: NoteHeadData; ids: readonly string[]; outgoing: Backlink[] }[] = [];
  const outgoing = query.create<ReturnType<typeof linksAsked>, Pick<NoteHeadData, "noteId" | "outgoing">>({
    source: linksAsked,
    initial: { source: linksAsked(), data: data() },
    load: async (from, { abortSignal }) => {
      const { noteId: id, linkedIds: here } = from.data;
      if (from.ids.join() === here.join()) return from.data;
      if (from.ids.length === 0) return { noteId: id, outgoing: [] };
      answered = answered.filter((answer) => answer.page === from.data);
      const known = [{ ids: here, outgoing: from.data.outgoing }, ...answered].find(
        ({ ids }) => ids.length <= LINKED_NOTES_MAX && from.ids.every((note) => ids.includes(note)),
      );
      if (known) return { noteId: id, outgoing: known.outgoing.filter((note) => from.ids.includes(note.noteId)) };
      const response = await apiClient[":id"].notes[":noteId"].links.$get(
        { param: { id: options.notebookId, noteId: id }, query: { ids: from.ids.slice(0, LINKED_NOTES_MAX).join() } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().backlinksLoadShort);
      const found = await response.json();
      answered.push({ page: from.data, ids: from.ids, outgoing: found });
      return { noteId: id, outgoing: found };
    },
  });
  /** Notes that were chosen in a list here: they show by their title at once, before the server lists them too. */
  const [metNotes, setMetNotes] = createSignal<readonly Backlink[]>([]);
  const meetNote = ({ noteId: id, title }: Pick<Backlink, "noteId" | "title">) =>
    setMetNotes((before) => [
      ...before.filter((note) => note.noteId !== id),
      { noteId: id, title, notebookId: options.notebookId, notebookName: "", updatedAt: options.now },
    ]);
  const linksOut = createMemo(() => {
    const loaded = outgoing.data();
    const known = loaded?.noteId === noteId() ? loaded.outgoing : data().outgoing;
    const more = metNotes().filter((note) => linkedIds().includes(note.noteId) && !known.some((other) => other.noteId === note.noteId));
    return more.length > 0 ? [...known, ...more] : known;
  });

  // ── Files ──
  /**
   * The files this text names. A name says nothing about whether the file exists here: the server knows, as for the page's
   * own text, and lists them again once the text names one it did not list yet. Until then the ones known before stay.
   */
  const fileIds = createMemo(() => read()?.files ?? data().fileIds, undefined, { equals: (a, b) => a.join() === b.join() });
  const filesAsked = createMemo(() => ({ data: data(), ids: fileIds() }));
  const known = new Map<string, NoteHeadData["attachments"][number]>();
  const fileQuery = query.create<ReturnType<typeof filesAsked>, Pick<NoteHeadData, "noteId" | "attachments">>({
    source: filesAsked,
    initial: { source: filesAsked(), data: data() },
    load: async (from, { abortSignal }) => {
      const { noteId: id, fileIds: here, attachments } = from.data;
      if (from.ids.join() === here.join()) return from.data;
      for (const file of attachments) known.set(file.id, file);
      if (from.ids.some((file) => !known.has(file) && !here.includes(file))) {
        const response = await apiClient[":id"].attachments.$get({ param: { id: options.notebookId } }, { init: { signal: abortSignal } });
        if (!response.ok) throw new Error(t().loadAttachmentsFailed({ status: response.status }));
        for (const file of await response.json()) known.set(file.id, file);
      }
      return { noteId: id, attachments: from.ids.flatMap((file) => known.get(file) ?? []) };
    },
  });
  // The list keeps one order: files first, then images. While new ones load, the ones known before stay.
  const files = createMemo(() => {
    const answer = fileQuery.data();
    const loaded = answer?.noteId === noteId() ? answer.attachments : data().attachments;
    const image = (file: (typeof loaded)[number]) => attachmentPreviewKind(file) === "image";
    return [...loaded.filter((file) => !image(file)), ...loaded.filter(image)];
  });

  // ── Tasks ──
  /** Presses the editor could not take yet: they show at once and are done as soon as it can write. */
  const [waiting, setWaiting] = createSignal<ReadonlySet<number>>(new Set());
  const textTasks = () => read()?.tasks ?? data().tasks;
  const tasks = createMemo<NoteTask[]>(() =>
    textTasks().map((task, index) => (waiting().has(index) ? { ...task, done: !task.done } : task)),
  );
  const sendToggle = (index: number) => !window.dispatchEvent(new CustomEvent(TASK_TOGGLE_EVENT, { detail: { index }, cancelable: true }));
  const toggleTask = (index: number) => {
    if (sendToggle(index)) return;
    setWaiting((before) => {
      const next = new Set(before);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };
  /** A press that cannot be carried out any more says so, as one in the text does. */
  const pressLost = () => toast(t().pressAgain, { title: t().pressAgainTitle });
  /**
   * Where the waiting presses belong in a newer reading: someone may have added a task above since the page was read.
   * Tasks with the same words keep their order. One that somebody else checked meanwhile needs no press any more.
   */
  const waitingIn = (next: readonly NoteTask[]) => {
    const before = textTasks();
    const pressed: number[] = [];
    let lost = false;
    for (const index of waiting()) {
      const task = before[index];
      const alike = (tasks: readonly NoteTask[]) => tasks.flatMap(({ text }, at) => (text === task?.text ? [at] : []));
      const [was, now] = [alike(before), alike(next)];
      const at = was.length === now.length ? now[was.indexOf(index)] : undefined;
      if (at === undefined) lost = true;
      else if (next[at]?.done === task?.done) pressed.push(at);
    }
    return { pressed, lost };
  };
  /** A press waits while the editor loads and prepares; without one that will write, tasks are only shown. */
  const writable = createMemo(() => options.live && options.writes() && (read()?.writable ?? true));
  const dropWaiting = () => {
    if (waiting().size === 0) return;
    setWaiting(new Set<number>());
    pressLost();
  };
  createEffect(on([noteId, writable], dropWaiting, { defer: true }));

  // ── What a property holds ──
  const [added, setAdded] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(on(noteId, () => setAdded(new Set<string>()), { defer: true }));
  const showProperty = (key: string) => setAdded((before) => new Set(before).add(key));
  const sendValue = (detail: PropertyWriteEventDetail) =>
    !window.dispatchEvent(new CustomEvent(PROPERTY_WRITE_EVENT, { detail, cancelable: true }));
  const send = (write: PropertyWriteEventDetail) => {
    // The row stays where it is while the note is open, also once it has no value any more.
    showProperty(write.key);
    if (sendValue(write)) return;
    // A whole value replaces what waited before it; people, tags and links come one after the other.
    setUnwritten((before) => [...("written" in write ? before.filter(({ key }) => key !== write.key) : before), write]);
  };
  const writeProperty = (key: string, written: string) => send({ key, written });
  const changePropertyMembers = (key: string, change: { add?: readonly string[]; remove?: readonly string[] }) =>
    send({ key, add: change.add ?? [], remove: change.remove ?? [] });
  const dropUnwritten = () => {
    if (unwritten().length === 0) return;
    const names = [...new Set(unwritten().map(({ key }) => key))].map(
      (key) => properties().find((property) => property.key === key)?.name ?? key,
    );
    setUnwritten([]);
    toast.error(notePropertyMessages.resolve([options.locale()]).t.notSaved({ names }), { title: t().pressAgainTitle });
  };
  /** Once the editor says that it can write, or that it never will. */
  const settleUnwritten = (writable: boolean | null) => {
    if (writable === null || unwritten().length === 0) return;
    if (!writable) return dropUnwritten();
    const waiting = unwritten();
    setUnwritten([]);
    for (const write of waiting) send(write);
  };
  createEffect(on([noteId, writable], dropUnwritten, { defer: true }));

  // ── Contents ──
  const [present, setPresent] = createSignal<NotebookPresenceParticipant[]>([]);
  /** Where they write, in the note whose editor said so. */
  const [places, setPlaces] = createSignal<{ noteId: string; at: PresenceLocationsEventDetail }>();
  const writers = createMemo(() => {
    const byHeading = new Map<string, Writer[]>();
    const known = places();
    if (known?.noteId !== noteId()) return byHeading;
    for (const { userId, displayName, color } of present()) {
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
        yesterday:
          version &&
          outlineSections(version.contentMd, extractHeadingLines(version.contentMd), []).map(({ id: heading, digest }) => ({
            id: heading,
            digest,
          })),
      });
    } catch {
      // The place that says so stands with its button.
    } finally {
      setComparedNow((now) => (now === id ? null : now));
    }
  };
  const headings = steadyHeadings(noteId, () => headHeadings(read()?.outline ?? data().tocItems, yesterday(), writers()));

  // ── Ways into the text ──
  /** The last place asked for while the editor was still on its way; it goes there once it can. */
  let ahead: { noteId: string; type: string; id: string } | null = null;
  const lead = (type: string, id: string) => {
    const taken = !window.dispatchEvent(new CustomEvent(type, { detail: { id }, cancelable: true }));
    ahead = taken || !options.live ? null : { noteId: noteId(), type, id };
  };
  /** The editor speaks before it stands on the page, and takes its place there in the same turn. */
  const leadOn = () =>
    queueMicrotask(() => {
      if (ahead?.noteId === noteId()) lead(ahead.type, ahead.id);
    });

  const state = createMemo<NoteHeadState>(() => ({
    ...headState(data()),
    change: change(),
    backlinks: linksHere(),
    backlinksTotal: linksHereTotal(),
    outgoing: linksOut(),
    // A list that could not be loaded keeps its part, because the panel offers to try again.
    files: files().length || (fileQuery.error() ? fileIds().length : 0),
    fileNames: files().map(({ filename }) => filename),
    people: people(),
    tasks: { done: tasks().filter((task) => task.done).length, total: tasks().length },
    tags: read()?.tags ?? data().tags,
    properties: properties(),
    values: values(),
    added: added(),
    headings: headings(),
    ownContents: read()?.ownContents ?? data().ownContents,
    compare: comparing() ? "comparing" : yesterday() === "failed" ? "failed" : "ready",
    closed: closed(),
    expanded: expanded(),
  }));
  const html = createMemo(() =>
    noteHeadHtml(state(), {
      now: options.now,
      timeZone: options.timeZone,
      locale: options.locale(),
      notebookId: options.notebookId,
      presentationMode: options.presentationMode,
      addsTags: options.writes() && read()?.writable !== false,
    }),
  );

  onMount(() => {
    if (!options.live) return;
    onCleanup(reportUnsent(() => unwritten().length > 0));
    const onDefinitions = (raw: Event) => {
      const { event, cover } = (raw as CustomEvent<WorkspaceEventDetail>).detail;
      if (event.type === "workspace.invalidated" && event.notebookId === options.notebookId && event.scopes.includes("properties"))
        cover(readDefinitions());
    };
    window.addEventListener(WORKSPACE_EVENT, onDefinitions);
    onCleanup(() => window.removeEventListener(WORKSPACE_EVENT, onDefinitions));
    const onText = (event: Event) => {
      const detail = (event as CustomEvent<NoteHeadEventDetail>).detail;
      // After this event, so that the editor is done with what it says here.
      if (detail.noteId === noteId() && unwritten().length > 0) queueMicrotask(() => settleUnwritten(detail.writable));
      if (ahead) leadOn();
      if (detail.noteId !== noteId() || waiting().size === 0) {
        setText(detail);
        return;
      }
      const { pressed, lost } = waitingIn(detail.tasks);
      batch(() => {
        setWaiting(new Set(detail.writable === null ? pressed : []));
        setText(detail);
      });
      if (lost || (detail.writable === false && pressed.length > 0)) pressLost();
      if (detail.writable) for (const index of pressed) toggleTask(index);
    };
    const onPeople = (event: Event) => {
      const detail = (event as CustomEvent<NotebookPresenceParticipant[]>).detail;
      if (Array.isArray(detail)) setPresent(detail);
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
    textBytes: () => read()?.textBytes ?? data().textBytes,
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
    links: {
      here: linksHere,
      out: linksOut,
      outError: outgoing.error,
      retryOut: () => void outgoing.refresh(),
      pages: linkPages,
    },
    files: { shown: files, error: fileQuery.error, retry: () => void fileQuery.refresh() },
    showFile: (id: string) => lead(SHOW_FILE_EVENT, id),
    addTag: () => lead(EDITOR_ADD_TAG_EVENT, ""),
    tasks,
    /** Tasks can be checked here: not in Book, in a note that is only read, or once its sync ended. */
    writable,
    toggleTask,
    properties: {
      all: properties,
      shown: createMemo(() => headProperties(state(), options.locale())),
      /** For a printed note: what its text does not say. */
      printed: createMemo(() => printedValues(state(), { now: options.now, timeZone: options.timeZone, locale: options.locale() })),
      people,
      /** A person who was chosen in a list, so that the row can name them at once. */
      meet,
      meetNote,
      changeMembers: changePropertyMembers,
      /** The rows are there, with their "+"; without them the note's own offer starts the first. */
      hasRows: () => html().includes('class="nb-props"'),
      define: defineProperties,
      show: showProperty,
      hide: (key: string) => setAdded((before) => new Set([...before].filter((other) => other !== key))),
      write: writeProperty,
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
    openHeading: (id: string) => lead(TOC_SCROLL_EVENT, id),
    toggleContents: () => setClosed((before) => !before),
    toggleMore: () => setExpanded((before) => !before),
    compareAgain: () => void compareAgain(),
  };
};
export type NoteHeadStore = ReturnType<typeof createNoteHead>;
