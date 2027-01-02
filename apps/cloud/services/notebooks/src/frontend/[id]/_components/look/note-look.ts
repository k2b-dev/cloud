import { toast } from "@k2b/ui";
import { createSignal, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import type { NoteCover, NoteLook } from "../../../../lib/note-appearance";
import { NOTE_SOFT_NAVIGATED_EVENT } from "../detail/events";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";
import { noteLookMessages } from "./messages";

/** The look of the open note changed here (`{ noteId, look }`): the details head follows it without a request. */
export const NOTE_LOOK_EVENT = "notebooks.note.look";
/** The phone's "⋯" asks the note to open a picker (`{ picker }`). */
export const NOTE_LOOK_OPEN_EVENT = "notebooks.note.look.open";

/** A blank note became a template's text, so it takes the template's symbol and cover too (`{ look }`). */
export const NOTE_LOOK_CHOSEN_EVENT = "notebooks.note.look.chosen";

export type LookPicker = "symbol" | "cover";
export type LookImage = { id: string; filename: string };
export const NO_LOOK: NoteLook = { icon: null, cover: null };

export type NoteLookStore = ReturnType<typeof createNoteLook>;

/**
 * The open note's look as the page shows it: what the server sent, a change made here (shown at once, taken back when
 * the server refuses it), a change made elsewhere (its workspace event names it, then the note is read again), and the
 * look of a note opened in place.
 */
export function createNoteLook(props: { notebookId: string; noteId: string; look: NoteLook; images: LookImage[]; locale: () => string }) {
  const [noteId, setNoteId] = createSignal(props.noteId);
  const [look, setLook] = createSignal<NoteLook>(props.look);
  const [images, setImages] = createSignal<LookImage[]>(props.images);
  const [picker, setPicker] = createSignal<LookPicker | null>(null);
  // The preview and the editor each draw the look; the one mounted last (the editor) holds the pickers.
  const [owner, setOwner] = createSignal<string | null>(null);
  const t = () => noteLookMessages.resolve([props.locale()]).t;

  const publish = (next: NoteLook) => {
    setLook(next);
    window.dispatchEvent(new CustomEvent(NOTE_LOOK_EVENT, { detail: { noteId: noteId(), look: next } }));
  };

  const readAgain = async (forNote: string) => {
    const response = await apiClient[":id"].notes[":noteId"].$get({ param: { id: props.notebookId, noteId: forNote } });
    if (!response.ok) throw new Error(`note ${response.status}`);
    const note = await response.json();
    if (noteId() === forNote) publish({ icon: note.icon, cover: note.cover });
  };

  /** Writes a change; the page shows it at once and takes it back when the server refuses it. */
  const save = async (change: { icon?: string | null; cover?: NoteCover | null }) => {
    const forNote = noteId();
    const before = look();
    publish({
      icon: change.icon === undefined ? before.icon : change.icon,
      cover: change.cover === undefined ? before.cover : change.cover,
    });
    try {
      const response = await apiClient[":id"].notes[":noteId"].appearance.$patch({
        param: { id: props.notebookId, noteId: forNote },
        json: change,
      });
      if (!response.ok) throw new Error(`appearance ${response.status}`);
      const note = await response.json();
      if (noteId() === forNote) publish({ icon: note.icon, cover: note.cover });
    } catch {
      if (noteId() === forNote) publish(before);
      toast.error(t().saveFailed, { title: t().saveFailedTitle });
    }
  };

  onMount(() => {
    const onSoftNavigated = (event: Event) => {
      const detail = (
        event as CustomEvent<{ noteId?: string; look?: NoteLook; attachments?: { id: string; kind: string; filename: string }[] }>
      ).detail;
      if (!detail?.noteId) return;
      setNoteId(detail.noteId);
      setPicker(null);
      setLook(detail.look ?? NO_LOOK);
      setImages((detail.attachments ?? []).filter((attachment) => attachment.kind === "image"));
    };
    const onWorkspaceEvent = (event: Event) => {
      const { event: change, cover } = (event as CustomEvent<WorkspaceEventDetail>).detail;
      if (change.type !== "note.updated" || !change.note.appearance || change.note.id !== noteId()) return;
      cover(readAgain(noteId()));
    };
    const onOpen = (event: Event) => {
      const wanted = (event as CustomEvent<{ picker?: LookPicker }>).detail?.picker;
      if (wanted) setPicker(wanted);
    };
    const onChosen = (event: Event) => {
      const chosen = (event as CustomEvent<{ look: NoteLook }>).detail.look;
      // What the note already has stays.
      void save({ icon: look().icon ?? chosen.icon, cover: look().cover ?? chosen.cover });
    };
    window.addEventListener(NOTE_LOOK_CHOSEN_EVENT, onChosen);
    window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
    window.addEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
    window.addEventListener(NOTE_LOOK_OPEN_EVENT, onOpen);
    onCleanup(() => {
      window.removeEventListener(NOTE_LOOK_CHOSEN_EVENT, onChosen);
      window.removeEventListener(NOTE_SOFT_NAVIGATED_EVENT, onSoftNavigated);
      window.removeEventListener(WORKSPACE_EVENT, onWorkspaceEvent);
      window.removeEventListener(NOTE_LOOK_OPEN_EVENT, onOpen);
    });
  });

  return {
    notebookId: props.notebookId,
    noteId,
    look,
    images,
    addImage: (image: LookImage) => setImages((current) => [image, ...current.filter((known) => known.id !== image.id)]),
    picker,
    owns: (id: string) => owner() === id,
    claim: (id: string) => {
      setOwner(id);
      return () => setOwner((current) => (current === id ? null : current));
    },
    setPicker,
    save,
  };
}

const RECENT = 18;

/** Recently chosen symbols of one kind, per person, kept in this browser only. */
export const recentSymbols = (me: string, kind: "emoji" | "sign") => {
  const key = `notebooks.look.recent.${kind}.${me}`;
  const read = (): string[] => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, RECENT) : [];
    } catch {
      return [];
    }
  };
  const remember = (value: string) => {
    try {
      localStorage.setItem(key, JSON.stringify([value, ...read().filter((item) => item !== value)].slice(0, RECENT)));
    } catch {
      // Without storage the list stays as it was; choosing still works.
    }
  };
  return { read, remember };
};
