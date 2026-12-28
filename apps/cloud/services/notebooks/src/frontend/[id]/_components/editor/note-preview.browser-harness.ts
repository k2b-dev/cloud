import { installPageSwap } from "@k2b/ssr/nav";
import { type ComponentProps, createComponent, createSignal, mergeProps } from "solid-js";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";
import NotePreview from "./NotePreview";

/** The note's editor with what stands under its title, which its workspace holds on a page. */
const Editor = (props: ComponentProps<typeof NoteEditor> & { headHtml: string | null }) =>
  createComponent(NoteEditor, mergeProps(props, { noteHead: () => props.headHtml }));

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

if (document.querySelector("[data-nav-shell]")) installPageSwap();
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
