import { installPageSwap } from "@k2b/ssr/nav";
import { createRoot } from "solid-js";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import { followSlowPresses } from "../pressed-sign";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";
import NotePreview from "./NotePreview";

if (document.querySelector("[data-nav-shell]")) {
  installPageSwap();
  createRoot(followSlowPresses);
}
// As NoteWorkspace does: a press that began in the early view ends there.
const anew = new URLSearchParams(location.search).get("anew");
const editor = () => afterEarlyPress(() => mount(NoteEditor, 'solid-client[data-id="note-editor"]'));
if (anew === "held") {
  // The shell's code runs, and the note's own is still on its way.
  Reflect.set(window, "shellRuns", true);
} else if (document.querySelector('solid-island[data-id="note-preview"]')) {
  // The page draws the early view anew, and the editor's code comes some frames later.
  mount(NotePreview, 'solid-island[data-id="note-preview"]');
  if (anew === "wait") window.addEventListener("start-editor", editor, { once: true });
  else if (anew !== "alone") setTimeout(editor, 200);
} else editor();
