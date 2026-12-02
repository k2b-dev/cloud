import { type AppWorkspaceLayoutState, parseAppWorkspaceLayoutState, serializeAppWorkspaceLayoutState } from "@k2b/ui";

const safeAppId = (appId: string): string => appId.replace(/[^A-Za-z0-9_-]/g, "_");

export const appWorkspaceCookieName = (appId: string): string => `cloud_workspace_${safeAppId(appId)}`;

export const readAppWorkspaceLayoutCookie = (
  cookieHeader: string | null | undefined,
  appId: string | null | undefined,
): AppWorkspaceLayoutState | null => {
  if (!cookieHeader || !appId) return null;
  const name = appWorkspaceCookieName(appId);
  const encoded = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  return parseAppWorkspaceLayoutState(encoded);
};

export const resolveAppWorkspaceLayoutForSidebar = (
  state: AppWorkspaceLayoutState | null,
  collapsible: boolean | undefined,
): AppWorkspaceLayoutState | null => (collapsible === false && state?.sidebarCollapsed ? { ...state, sidebarCollapsed: false } : state);

/** The cookie that keeps an app's workspace layout for a year, as `document.cookie` takes it. */
export const appWorkspaceLayoutCookie = (appId: string, state: AppWorkspaceLayoutState, secure: boolean): string =>
  `${appWorkspaceCookieName(appId)}=${serializeAppWorkspaceLayoutState(state)}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? "; Secure" : ""}`;

/** Keeps an app's workspace layout for a year, so the next page renders it from the server (browser only). */
export const writeAppWorkspaceLayoutCookie = (appId: string, state: AppWorkspaceLayoutState): void => {
  document.cookie = appWorkspaceLayoutCookie(appId, state, window.location.protocol === "https:");
};

/** The width of the global search's result list the person dragged: `k2b-search-layout=list:<px>`. */
export const SEARCH_LAYOUT_COOKIE = "k2b-search-layout";
/** The narrowest result list; the dialog clamps it to 55 % of its width as well. */
export const SEARCH_LIST_MIN_PX = 280;
const SEARCH_LIST_MAX_PX = 2000;

/** The saved width of the search's result list, or nothing without a saved one (the layout's default then). */
export const readSearchListWidthCookie = (cookieHeader: string | null | undefined): number | undefined => {
  const match = cookieHeader ? /(?:^|;\s*)k2b-search-layout=list:(\d{3,4})(?:;|$)/.exec(cookieHeader) : null;
  const px = match ? Number(match[1]) : Number.NaN;
  return px >= SEARCH_LIST_MIN_PX && px <= SEARCH_LIST_MAX_PX ? px : undefined;
};

/** Keeps the dragged width for a year, so the server renders it next time; `undefined` removes it (browser only). */
export const writeSearchListWidthCookie = (px: number | undefined): void => {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie =
    px === undefined
      ? `${SEARCH_LAYOUT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
      : `${SEARCH_LAYOUT_COOKIE}=list:${Math.round(px)}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
};
