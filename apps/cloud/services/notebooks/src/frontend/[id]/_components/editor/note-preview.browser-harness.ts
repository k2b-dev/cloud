import { installPageSwap } from "@k2b/ssr/nav";
import { type ComponentProps, createComponent, createRoot, createSignal, mergeProps } from "solid-js";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import type { NoteHeadData } from "../../../../service/note-head";
import { NOTE_SOFT_NAVIGATED_EVENT } from "../detail/events";
import { headState, noteHeadHtml } from "../head/note-head";
import { followSlowPresses } from "../pressed-sign";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";
import NotePreview from "./NotePreview";

/** The note's editor with what stands under its title, which its workspace holds on a page and brings along with each note. */
const Editor = (props: ComponentProps<typeof NoteEditor> & { headHtml: string | null }) => {
  const [head, setHead] = createSignal({ noteId: props.noteId, html: props.headHtml });
  window.addEventListener(NOTE_SOFT_NAVIGATED_EVENT, (event) => {
    const { head } = (event as CustomEvent<{ head: NoteHeadData }>).detail;
    setHead({
      noteId: head.noteId,
      html:
        props.headHtml === null
          ? null
          : noteHeadHtml(headState(head), {
              now: "2026-10-16T17:30:00.000Z",
              timeZone: "Europe/Berlin",
              locale: "en",
              notebookId: "book01",
            }),
    });
  });
  return createComponent(NoteEditor, mergeProps(props, { noteHead: (noteId: string) => (head().noteId === noteId ? head().html : null) }));
};

/** The early view, whose line and contents the page can bring up to date while the editor is still on its way. */
const Preview = (props: ComponentProps<typeof NotePreview>) => {
  const [head, setHead] = createSignal(props.noteHead);
  window.addEventListener("new-head", (event) => setHead((event as CustomEvent<string>).detail));
  return createComponent(
    NotePreview,
    mergeProps(props, {
      get noteHead() {
        return head();
      },
    }),
  );
};

if (document.querySelector("[data-nav-shell]")) {
  installPageSwap();
  createRoot(followSlowPresses);
}
// As NoteWorkspace does: a press that began in the early view ends there.
const anew = new URLSearchParams(location.search).get("anew");
const editor = () => afterEarlyPress(() => mount(Editor, 'solid-client[data-id="note-editor"]'));
if (anew === "held") {
  // The shell's code runs, and the note's own is still on its way.
  Reflect.set(window, "shellRuns", true);
} else if (document.querySelector('solid-island[data-id="note-preview"]')) {
  // The page draws the early view anew, and the editor's code comes some frames later.
  mount(Preview, 'solid-island[data-id="note-preview"]');
  if (anew === "wait") window.addEventListener("start-editor", editor, { once: true });
  else if (anew !== "alone") setTimeout(editor, 200);
} else editor();
