/**
 * Keeps whether the sidebar is narrowed on the page's mark (`WorkspaceLayout`), for a Workspace an island renders later,
 * and in the cookie the mark names, for the next page: at once, also before the page's frame has loaded.
 */
export const keepSidebar = (collapsed: boolean) => {
  const mark = document.querySelector<HTMLElement>("[data-k2-workspace-layout]");
  mark?.toggleAttribute("data-sidebar-collapsed", collapsed);
  const cookie = mark?.dataset[collapsed ? "narrow" : "wide"];
  if (cookie) document.cookie = cookie;
};
