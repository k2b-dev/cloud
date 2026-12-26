import { installPageSwap } from "@k2b/ssr/nav";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";

if (document.querySelector("[data-nav-shell]")) installPageSwap();
// As NoteWorkspace does: a press that began in the early view ends there.
afterEarlyPress(() => mount(NoteEditor, 'solid-client[data-id="note-editor"]'));
