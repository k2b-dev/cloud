import { RAIL_PX } from "./behavior/resize";

// What a sidebar that narrows to its rail (`Workspace collapsible`) must not lose: its state, its names, its focus and its
// menus. `navRail` brings this module along, so an island that has the rail has it at once; a server's page loads it as the
// page attaches.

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

export type RailParts = {
  /** The sidebar changed its state: closes its open menu and hands on the focus of `lost`, or of what it held itself. */
  settle: (lost?: Element | null) => void;
  stop: () => void;
};

/** `focus`: what had the focus as the frame attached. */
export const mountRail = (aside: HTMLElement, seam: HTMLElement, host: HTMLElement, focus: Element | null): RailParts => {
  const stops: (() => void)[] = [];
  const shown = (part: Element) => part.getClientRects().length > 0;
  let held: Element | null = null;
  const hold = (element: Element | null) => {
    if (element && (element === seam || aside.contains(element))) held = element;
  };
  hold(focus);
  hold(document.activeElement);
  const holds = () => hold(document.activeElement);
  // the browser lets go of what is hidden now: that focus is still to be handed on
  const lets = () => {
    if (held && shown(held)) held = null;
  };
  for (const part of [aside, seam]) {
    part.addEventListener("focusin", holds);
    part.addEventListener("focusout", lets);
    stops.push(() => {
      part.removeEventListener("focusin", holds);
      part.removeEventListener("focusout", lets);
    });
  }

  // An open menu of the sidebar closes as its place moves. A focus on what this state does not show (a fold, a symbol's
  // menu, on the phone the whole sidebar) goes to the seam, to a place that stands, or to the host's own way to them.
  const settle = (lost: Element | null = null) => {
    hold(lost);
    const menu = aside.querySelector<HTMLElement>('[data-slot$="-trigger"][aria-haspopup][aria-expanded="true"]');
    menu?.click();
    const from = menu ?? held;
    if (!from || shown(from)) return;
    held = null;
    const places = aside.querySelectorAll<HTMLElement>('[aria-current="page"], a[href], button:not([disabled])');
    const navigation = document.querySelector<HTMLElement>("[data-k2-workspace-layout]")?.dataset.navigation;
    const beyond = navigation ? document.querySelectorAll<HTMLElement>(navigation) : [];
    const target = [seam, ...places, ...beyond].find(shown);
    const hand = () => {
      const now = document.activeElement ?? document.body;
      if (now === document.body || now === from) target?.focus();
    };
    if (menu) target?.focus();
    else hand();
    // a menu gives its focus back once it has closed, to a button that is gone by now
    requestAnimationFrame(hand);
  };

  // The hints are a chunk of their own; without it each symbol shows its name as a title.
  let plain = false;
  let gone = false;
  const hints = import("./rail-hints").then(
    ({ mountHints }) => (gone ? undefined : mountHints(aside, host)),
    () => {
      plain = true;
      look();
      return undefined;
    },
  );

  // The room may take or give the open sidebar too, and a phone's width takes all of it. In the next frame, never in the
  // observer's own turn, which WebKit reports as a resize loop once something there watches sizes itself.
  let state: string | undefined;
  const look = () => {
    const now = !aside.clientWidth ? "away" : aside.clientWidth <= RAIL_PX ? "rail" : "open";
    if (plain)
      for (const place of aside.querySelectorAll<HTMLElement>(".k2-ni")) {
        const name = now === "rail" ? place.querySelector(".k2-ni-name")?.textContent : undefined;
        if (name) place.title = name;
        else place.removeAttribute("title");
      }
    if (now !== state) settle();
    state = now;
  };
  const sizes = new ResizeObserver(() => requestAnimationFrame(look));
  sizes.observe(aside);

  return {
    settle,
    stop: () => {
      gone = true;
      sizes.disconnect();
      // a sidebar that stays without its rail (its Nav holds something without a symbol now) lets go of the menu too
      if (aside.isConnected) settle();
      for (const stop of stops) stop();
      void hints.then((stop) => stop?.());
    },
  };
};
