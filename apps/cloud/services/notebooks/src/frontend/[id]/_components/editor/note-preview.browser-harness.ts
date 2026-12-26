import { installPageSwap } from "@k2b/ssr/nav";
import { type ComponentProps, createComponent, mergeProps } from "solid-js";
import { mount } from "../../../../../../../../../packages/ssr/src/mount";
import { afterEarlyPress } from "./early-input";
import NoteEditor from "./NoteEditor";

/** The note's editor with what stands under its title, which its workspace holds on a page. */
const Editor = (props: ComponentProps<typeof NoteEditor> & { headHtml: string | null }) =>
  createComponent(NoteEditor, mergeProps(props, { noteHead: () => props.headHtml }));

if (document.querySelector("[data-nav-shell]")) installPageSwap();
// As NoteWorkspace does: a press that began in the early view ends there.
afterEarlyPress(() => mount(Editor, 'solid-client[data-id="note-editor"]'));
