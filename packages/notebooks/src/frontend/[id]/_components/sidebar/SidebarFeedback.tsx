import { Empty, Loading, Notice } from "@k2b/ui/v2";
import { Show } from "solid-js";
import type { useNotebookSidebar } from "./notebook-sidebar-state";

type Sidebar = ReturnType<typeof useNotebookSidebar>;

export function SidebarFailure(props: { sidebar: Sidebar }) {
  const { t, workspaceError, workspaceRefreshing, refreshWorkspace } = props.sidebar;
  return (
    <Show when={workspaceError()}>
      <Notice tone="bad" actions={[{ label: t().retry, disabled: workspaceRefreshing(), onClick: () => void refreshWorkspace() }]}>
        {t().updateLoadFailed}
      </Notice>
    </Show>
  );
}

export function SidebarListFeedback(props: { sidebar: Sidebar }) {
  const { t, list, filter } = props.sidebar;
  return (
    <Show when={!list.error()}>
      <Show when={list.loaded()} fallback={<Loading rows={2} lines={1} />}>
        <Empty
          icon={filter().view === "favorites" ? "star" : "file-text"}
          text={filter().view === "favorites" ? t().noFavorites : t().noNotesHere}
        />
      </Show>
    </Show>
  );
}
