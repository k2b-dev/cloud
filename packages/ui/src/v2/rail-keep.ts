// Kept apart from `rail-base.ts`: the frame entry has it at once, so a change is kept also when the rail's module fails.

/**
 * Keeps whether the sidebar is narrowed: on the page's mark (`WorkspaceLayout`), for a Workspace an island renders later,
 * and in the cookie the mark names, for the next page, at once and also before the page's frame has loaded. The cookie
 * holds JSON; it is read as it is now and changes its `sidebarCollapsed` alone, so another tab's widths stay. Returns
 * whether the mark names a cookie, so nobody has to keep the change a second time.
 */
export const keepSidebar = (collapsed: boolean): boolean => {
  const mark = document.querySelector<HTMLElement>("[data-k2-workspace-layout]");
  mark?.toggleAttribute("data-sidebar-collapsed", collapsed);
  const name = mark?.dataset.cookie;
  if (!name) return false;
  let state: { sidebarCollapsed?: unknown } = {};
  try {
    const raw = document.cookie.split("; ").find((each) => each.startsWith(`${name}=`));
    if (raw) state = JSON.parse(decodeURIComponent(raw.slice(name.length + 1)));
  } catch {
    // a cookie that does not read starts anew
  }
  if (Boolean(state?.sidebarCollapsed) !== collapsed) {
    const next = encodeURIComponent(JSON.stringify({ version: 2, ...state, sidebarCollapsed: collapsed }));
    document.cookie = `${name}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  }
  return true;
};
