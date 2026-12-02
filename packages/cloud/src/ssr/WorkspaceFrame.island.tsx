import { attachWorkspaces } from "@k2b/ui/v2";
import { onCleanup, onMount } from "solid-js";

/**
 * The frame entry of a `Layout ui="v2"` page: its `Workspace` renders on the server, and this island brings what
 * needs the browser alive (the sidebar's drawer and rail, `Dialog.confirm`, `useToast`, the grips, the folds of
 * the `Nav`). It renders nothing. The layout's mark names the app's workspace cookie, where a narrowed sidebar is kept
 * for the next page, so the page comes with the right width.
 */
export default function WorkspaceFrame() {
  onMount(() => onCleanup(attachWorkspaces()));
  return null;
}
