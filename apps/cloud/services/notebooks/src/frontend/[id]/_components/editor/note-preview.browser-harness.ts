import { installPageSwap } from "@k2b/ssr/nav";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import NoteEditor from "./NoteEditor";

if (document.querySelector("[data-nav-shell]")) installPageSwap();
mount(NoteEditor, 'solid-client[data-id="note-editor"]');
