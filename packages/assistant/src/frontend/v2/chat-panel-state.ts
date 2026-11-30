/**
 * How a person left the chat's side panel (approved mockup cloud-dev/v2-assistant-panel-tabs, variant B): its width
 * and whether it is folded away. Gustav keeps it in a cookie of its own, which the page reads on the server, so the
 * first frame already has the width the person dragged and no column jumps when the island starts.
 */

export const CHAT_PANEL_COOKIE = "assistant_chat_panel";
/** The mockup's widths: 384 px at first, dragged between 280 and 560. */
export const CHAT_PANEL_WIDTH = { min: 280, default: 384, max: 560 } as const;

export type ChatPanelLayout = { width: number; collapsed: boolean };

export const DEFAULT_CHAT_PANEL: ChatPanelLayout = { width: CHAT_PANEL_WIDTH.default, collapsed: false };

const clampWidth = (width: number) => Math.round(Math.min(CHAT_PANEL_WIDTH.max, Math.max(CHAT_PANEL_WIDTH.min, width)));

/** `384` or `384.c` (folded away); anything else is the default. */
export const parseChatPanelLayout = (value: string | null | undefined): ChatPanelLayout => {
  const match = value ? /^(\d{3})(\.c)?$/.exec(value) : null;
  if (!match) return DEFAULT_CHAT_PANEL;
  return { width: clampWidth(Number(match[1])), collapsed: match[2] === ".c" };
};

export const serializeChatPanelLayout = (layout: ChatPanelLayout): string => `${clampWidth(layout.width)}${layout.collapsed ? ".c" : ""}`;

/** The layout a request's cookies carry, for the page's first frame. */
export const readChatPanelCookie = (cookieHeader: string | null | undefined): ChatPanelLayout => {
  const entry = cookieHeader
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${CHAT_PANEL_COOKIE}=`));
  return parseChatPanelLayout(entry?.slice(CHAT_PANEL_COOKIE.length + 1));
};

/** Keeps the layout for a year below Gustav's path (browser only). */
export const writeChatPanelCookie = (layout: ChatPanelLayout, path: string): void => {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CHAT_PANEL_COOKIE}=${serializeChatPanelLayout(layout)}; Path=${path}; Max-Age=31536000; SameSite=Lax${secure}`;
};

export { clampWidth as clampChatPanelWidth };
