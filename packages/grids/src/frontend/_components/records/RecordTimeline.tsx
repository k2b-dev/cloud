import { Button, Dialog, Field, Input, type MenuEntry, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, type JSX, onCleanup } from "solid-js";
import type { PublicRecordHistoryEntry as RecordHistoryEntry } from "../../../api/public-audit";
import type { PublicField as GridField, PublicRecordComment as RecordComment } from "../../../api/public-dto";
import { formatRecordHistoryAction } from "./RecordHistorySection";
import { recordCommentUrl } from "./record-comment-url";
import { recordPageMessages } from "./record-page-messages";
import { historySentence, type TimelineItem, timeline } from "./record-page-model";

type Permissions = { actorUserId: string | null; canWrite: boolean; canModerate: boolean };
type NotesPage = { items: RecordComment[]; nextCursor: string | null; permissions: Permissions };

/** How many entries the history shows before "All n" opens the rest. */
export const TIMELINE_FOLD = 4;
/** Notes the history reads at once; older ones stay with the record (the first page is what a person reads here). */
const NOTES_PAGE = 50;

export const avatarImage = (userId: string | null | undefined, hash: string | null | undefined) =>
  userId && hash ? `/api/accounts/users/${encodeURIComponent(userId)}/avatar?rev=${encodeURIComponent(hash)}` : undefined;

const readError = async (response: Response, fallback: string) => {
  const body = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};

/** "heute, 08:40", "gestern, 16:40", "Mi., 25.11., 09:38": the day in words while it is near, then weekday and date. */
export const timelineWhen = (
  at: string,
  now: Date,
  locale: string,
  timeZone: string | undefined,
  words: { today: string; yesterday: string },
) => {
  const date = new Date(at);
  const day = (value: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(date);
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (day(date) === day(now)) return `${words.today}, ${time}`;
  if (day(date) === day(yesterday)) return `${words.yesterday}, ${time}`;
  const sameYear = day(date).slice(0, 4) === day(now).slice(0, 4);
  const dated = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone,
  }).format(date);
  return `${dated}, ${time}`;
};

/**
 * The record's history beside what it is (mockup section 4, "Verlauf"): a note field, then notes and changes as
 * sentences with the person's face, newest first. Notes are the record's comments; the changes are its audit entries.
 * The state and its deeds: the record's page draws them in its drawing (styles/record.port.css).
 */
export function createRecordTimeline(props: {
  /** The record's comments endpoint. */
  endpoint: string;
  entries: readonly RecordHistoryEntry[];
  fields: readonly GridField[];
  /** The server's time, so the server and the first browser render say the same "heute". */
  now: Date;
  timeZone?: string;
  /** Whether the record takes notes (a live record of its own table); without, the history shows its changes only. */
  notes: boolean;
}) {
  const locale = useLocale();
  const t = () => recordPageMessages.resolve([locale()]).t;
  const toast = useToast();
  const [notes, setNotes] = createSignal<RecordComment[]>([]);
  const [permissions, setPermissions] = createSignal<Permissions>({ actorUserId: null, canWrite: false, canModerate: false });
  const [state, setState] = createSignal<"loading" | "ready" | "failed">(props.notes ? "loading" : "ready");
  const [all, setAll] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const [editing, setEditing] = createSignal<RecordComment | null>(null);
  const [editText, setEditText] = createSignal("");
  const [saving, setSaving] = createSignal(false);

  const load = async (signal?: AbortSignal) => {
    setState("loading");
    try {
      const url = new URL(props.endpoint, "http://grids.local");
      url.searchParams.set("limit", String(NOTES_PAGE));
      const response = await fetch(`${url.pathname}${url.search}`, { headers: { Accept: "application/json" }, signal });
      if (!response.ok) throw new Error(await readError(response, t().notesFailed));
      const page = (await response.json()) as NotesPage;
      setNotes(page.items);
      setPermissions(page.permissions);
      setState("ready");
    } catch {
      if (!signal?.aborted) setState("failed");
    }
  };
  createEffect(() => {
    const endpoint = props.endpoint;
    setAll(false);
    if (!props.notes || !endpoint) {
      setNotes([]);
      setPermissions({ actorUserId: null, canWrite: false, canModerate: false });
      setState("ready");
      return;
    }
    const abort = new AbortController();
    onCleanup(() => abort.abort());
    void load(abort.signal);
  });

  const items = () => timeline(notes(), props.entries);
  const shown = () => (all() ? items() : items().slice(0, TIMELINE_FOLD));
  const when = (at: string) => timelineWhen(at, props.now, locale(), props.timeZone, { today: t().today, yesterday: t().yesterday });
  const canManage = (note: RecordComment) =>
    !note.deletedAt && Boolean(permissions().canModerate || (note.authorUserId && note.authorUserId === permissions().actorUserId));

  const send = async () => {
    const body = draft().trim();
    if (!body || sending()) return;
    setSending(true);
    try {
      const response = await fetch(props.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ body }),
      });
      if (!response.ok) throw new Error(await readError(response, t().noteFailed));
      const created = (await response.json()) as RecordComment;
      setNotes((current) => [created, ...current]);
      setDraft("");
      toast(t().noteSaved, { status: "ok" });
    } catch (error) {
      // the draft stays in the field, so nothing written is lost
      toast(error instanceof Error ? error.message : t().noteFailed, { status: "bad", retry: () => void send() });
    } finally {
      setSending(false);
    }
  };

  const saveEdit = async () => {
    const note = editing();
    const body = editText().trim();
    if (!note || !body || saving()) return;
    setSaving(true);
    try {
      const response = await fetch(recordCommentUrl(props.endpoint, note.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ body }),
      });
      if (!response.ok) throw new Error(await readError(response, t().noteFailed));
      const updated = (await response.json()) as RecordComment;
      setNotes((current) => current.map((item) => (item.id === note.id ? updated : item)));
      setEditing(null);
      toast(t().noteSaved, { status: "ok" });
    } catch (error) {
      toast(error instanceof Error ? error.message : t().noteFailed, { status: "bad" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (note: RecordComment) => {
    const sure = await Dialog.confirm({ title: t().deleteNoteTitle, description: t().deleteNoteDetail, confirm: t().deleteNote });
    if (!sure) return;
    try {
      const response = await fetch(recordCommentUrl(props.endpoint, note.id), { method: "DELETE" });
      if (!response.ok) throw new Error(await readError(response, t().noteFailed));
      setNotes((current) => current.filter((item) => item.id !== note.id));
      toast(t().noteDeleted, { status: "ok" });
    } catch (error) {
      toast(error instanceof Error ? error.message : t().noteFailed, { status: "bad" });
    }
  };

  const noteMenu = (note: RecordComment): MenuEntry[] => [
    {
      label: t().editNote,
      icon: "pencil",
      onClick: () => {
        setEditText(note.body ?? "");
        setEditing(note);
      },
    },
    { label: t().deleteNote, icon: "trash", danger: true, onClick: () => void remove(note) },
  ];

  const sentence = (item: Extract<TimelineItem<RecordComment>, { kind: "history" }>): JSX.Element => {
    const said = historySentence(item.entry, props.fields);
    if (said.kind === "created") return <> {t().createdRecord}</>;
    if (said.kind === "set")
      return (
        <>
          {` ${t().setField} `}
          <b>{said.field}</b>
          {` ${t().to} `}
          <b>{said.value}</b>
          {t().setDone ? ` ${t().setDone}` : ""}
        </>
      );
    if (said.kind === "changed")
      return (
        <>
          {` ${t().changed} `}
          <b>{said.fields.join(", ")}</b>
          {t().changedDone ? ` ${t().changedDone}` : ""}
        </>
      );
    return <>: {formatRecordHistoryAction(said.action, locale())}</>;
  };

  /** The dialog that edits a note; the page places it beside its drawing. */
  const editDialog = (
    <Dialog
      title={t().editNote}
      open={editing() !== null}
      onOpenChange={(open) => {
        if (!open) setEditing(null);
      }}
      foot={
        <>
          <Button onClick={() => setEditing(null)}>{t().close}</Button>
          <Button variant="primary" busy={saving()} disabled={!editText().trim()} onClick={() => void saveEdit()}>
            {t().editNote}
          </Button>
        </>
      }
    >
      <Field label={t().note}>
        <Input label={t().note} multiline rows={4} value={editText()} onInput={setEditText} maxLength={10_000} />
      </Field>
    </Dialog>
  );

  return {
    state,
    load,
    items,
    shown,
    all,
    setAll,
    draft,
    setDraft,
    sending,
    send,
    permissions,
    canManage,
    noteMenu,
    when,
    sentence,
    editDialog,
  };
}

export type RecordTimelineModel = ReturnType<typeof createRecordTimeline>;
