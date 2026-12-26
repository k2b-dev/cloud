import { installPageSwap } from "@k2b/ssr/nav";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";
import NotePreview from "./NotePreview";

if (document.querySelector("[data-nav-shell]")) installPageSwap();
// As NoteWorkspace does: a press that began in the early view ends there.
const editor = () => afterEarlyPress(() => mount(NoteEditor, 'solid-client[data-id="note-editor"]'));
if (document.querySelector('solid-island[data-id="note-preview"]')) {
  // The page draws the early view anew, and the editor's code comes some frames later.
  mount(NotePreview, 'solid-island[data-id="note-preview"]');
  if (new URLSearchParams(location.search).get("anew") !== "alone") setTimeout(editor, 200);
} else editor();
