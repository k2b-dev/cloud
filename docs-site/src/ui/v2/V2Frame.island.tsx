import { attachWorkspaces } from "@k2b/ui/v2";
import { onCleanup, onMount } from "solid-js";

/**
 * The frame entry of a demo screen, as the Cloud shell has one (`WorkspaceFrame`): a screen whose `Workspace` renders
 * on the server comes alive here (its grips, the sidebar's drawer, the folds of the `Nav`, and the watch of a head that
 * scrolls away, `Pane headScrolls`). A screen that is an island attaches itself. It renders nothing.
 */
export default function V2Frame() {
  onMount(() => onCleanup(attachWorkspaces()));
  return null;
}
